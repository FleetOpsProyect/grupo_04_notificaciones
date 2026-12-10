const { randomUUID } = require('node:crypto');
const {
  SendMessageCommand,
  ReceiveMessageCommand,
  DeleteMessageCommand,
} = require('@aws-sdk/client-sqs');
const {
  SNSClient,
  CreateTopicCommand,
  SubscribeCommand,
  PublishCommand,
} = require('@aws-sdk/client-sns');
const { GetQueueAttributesCommand } = require('@aws-sdk/client-sqs');
const { createFakeReferenceGateway } = require('./fake-reference-gateway');
const { backfillDrivers } = require('./backfill-drivers');
const { createM2mTokenProvider } = require('../../src/adapters/out/http/m2m-token.provider');
const { createReferenceDataClient } = require('../../src/adapters/out/http/reference-data.client');
const {
  createDriverCatalogFirestoreRepository,
} = require('../../src/adapters/out/firestore/driver-catalog.firestore.repository');
const {
  createDriverContactFirestoreRepository,
} = require('../../src/adapters/out/firestore/driver-contact.firestore.repository');

/**
 * Fase de referencia de la simulación local (`npm run simulate:reference`): verifica con el
 * servicio real, LocalStack y el emulador el enriquecimiento HTTP (Fase 1), los eventos de
 * conductores de G9 (Fase 2) y el backfill. Todos los datos son ficticios (@example.invalid).
 */
const SIM = Object.freeze({
  vehiclePlate: 'veh-sim-plate',
  vehicleNew: 'veh-sim-new',
  vehicleFail: 'veh-sim-fail',
  assignmentNew: 'asg-sim-new',
  // UUID real para comprobar que los correos no lo muestran cuando G9 da el nombre.
  driverHttp: '3f6c2a9e-8b1d-4c7a-9e2f-5d4b3a2c1e0f',
  driverHttpName: 'Ana Prueba',
  driverG9: 'drv-sim-g9',
  driverAdmin: 'drv-sim-admin',
  driverBackfill: 'drv-sim-backfill',
  driverNoEmail: 'drv-sim-noemail',
});

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const parseLogLine = (line) => {
  if (!line) {
    return null;
  }
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

const DRIVER_FIXTURE = (id, email, status = 'ACTIVE', fullName = `Conductor ${id}`) => ({
  id,
  full_name: fullName,
  document_number: '0000000000',
  phone: '0000000000',
  email,
  status,
});

const createSimulationGateway = () =>
  createFakeReferenceGateway({
    vehicles: {
      [SIM.vehiclePlate]: {
        vehicle_id: SIM.vehiclePlate,
        plate: 'SIM123',
        brand: 'Renault',
        model: 'Logan',
        status: 'ACTIVE',
        deleted: false,
      },
      [SIM.vehicleNew]: {
        vehicle_id: SIM.vehicleNew,
        plate: 'NEW456',
        brand: 'Chevrolet',
        model: 'Spark',
        status: 'ACTIVE',
        deleted: false,
      },
    },
    drivers: {
      [SIM.driverHttp]: DRIVER_FIXTURE(
        SIM.driverHttp,
        'drv-sim-http@example.invalid',
        'ACTIVE',
        SIM.driverHttpName,
      ),
      [SIM.driverBackfill]: DRIVER_FIXTURE(SIM.driverBackfill, 'drv-sim-backfill@example.invalid'),
      [SIM.driverAdmin]: DRIVER_FIXTURE(SIM.driverAdmin, 'drv-sim-admin-g9@example.invalid'),
      [SIM.driverNoEmail]: DRIVER_FIXTURE(SIM.driverNoEmail, null, 'BLOCKED'),
    },
    assignments: {
      [SIM.assignmentNew]: { id: SIM.assignmentNew, vehicle_id: SIM.vehicleNew, status: 'ACTIVE' },
    },
    failingPaths: [`/vehicles/${SIM.vehicleFail}`],
  });

const referenceServiceEnv = (gateway) => ({
  REFERENCE_ENRICHMENT_ENABLED: 'true',
  REFERENCE_EVENTS_ENABLED: 'true',
  API_GATEWAY_URL: gateway.baseUrl,
  M2M_TOKEN_URL: `${gateway.baseUrl}/oauth2/token`,
  M2M_CLIENT_ID: gateway.clientId,
  M2M_CLIENT_SECRET: gateway.clientSecret,
  REFERENCE_HTTP_TIMEOUT_MS: '2000',
  REFERENCE_ENRICHMENT_BUDGET_MS: '5000',
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (predicate, { label, timeoutMs = 60000, intervalMs = 500 }) => {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const result = await predicate();
      if (result) {
        return result;
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(`Timeout esperando ${label}${lastError ? `: ${lastError.message}` : ''}`);
};

const envelope = (eventType, data, { occurredAt = new Date().toISOString(), source } = {}) => ({
  event_id: randomUUID(),
  event_type: eventType,
  version: 1,
  occurred_at: occurredAt,
  source,
  correlation_id: randomUUID(),
  data,
});

const runReferenceSimulation = async ({
  db,
  sqsClient,
  queueUrl,
  dlqUrl,
  awsConfig,
  serviceBaseUrl,
  gateway,
  serviceLogLines = [],
  log = () => {},
}) => {
  const failures = [];
  const summary = {};
  const check = (condition, message) => {
    if (!condition) {
      failures.push(message);
    }
  };
  const fetchJson = async (path) => {
    const response = await fetch(`${serviceBaseUrl}${path}`);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} en ${path}`);
    }
    return response.json();
  };
  const publishSqs = async (event) => {
    await sqsClient.send(
      new SendMessageCommand({
        QueueUrl: queueUrl,
        MessageBody: JSON.stringify(event),
        MessageAttributes: {
          event_type: { DataType: 'String', StringValue: event.event_type },
        },
      }),
    );
  };
  const byReference = (referenceId) =>
    fetchJson(`/notifications?reference_id=${encodeURIComponent(referenceId)}&size=100`).then(
      (listing) => listing.content ?? [],
    );
  const readDoc = async (collection, id) => {
    const snapshot = await db.collection(collection).doc(id).get();
    return snapshot.exists ? snapshot.data() : null;
  };
  const isProcessed = async (eventId) => (await readDoc('processed_events', eventId)) !== null;

  // ---------- Fase 1: enriquecimiento HTTP ----------
  const source = 'local-simulation';
  const documentEvent = envelope(
    'document_expired_event',
    {
      document_id: `doc-sim-${randomUUID()}`,
      document_type: 'SOAT',
      owner_type: 'VEHICLE',
      owner_id: SIM.vehiclePlate,
      expiration_date: new Date(Date.now() - 86400000).toISOString(),
    },
    { source },
  );
  const fuelEvent = envelope(
    'fuel_anomaly_detected_event',
    {
      fuel_record_id: `fuel-sim-${randomUUID()}`,
      assignment_id: `asg-fuel-${randomUUID()}`,
      vehicle_id: SIM.vehiclePlate,
      driver_id: SIM.driverHttp,
      route_id: 'route-sim',
      efficiency_km_per_gallon: 28.5,
      average_efficiency_km_per_gallon: 42.1,
      gallons_purchased: 10,
      total_cost: 165000,
      recorded_at: new Date().toISOString(),
    },
    { source },
  );
  const assignmentEvent = envelope(
    'interrupted_assignment_event',
    {
      assignment_id: `asg-sim-${randomUUID()}`,
      vehicle_id: SIM.vehiclePlate,
      driver_id: SIM.driverHttp,
      employee_id: SIM.driverHttp,
      employee_email: 'drv-sim-http@example.invalid',
      incident_id: `inc-sim-${randomUUID()}`,
      new_assignment_id: SIM.assignmentNew,
      reassignment_result: 'AUTOMATIC_SUCCESSFUL',
    },
    { source },
  );
  const driverDocumentEvent = envelope(
    'document_expiring_soon_event',
    {
      document_id: `doc-drv-sim-${randomUUID()}`,
      document_type: 'DRIVER_LICENSE',
      owner_type: 'DRIVER',
      owner_id: SIM.driverHttp,
      expiration_date: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
      threshold_days: 30,
      days_remaining: 7,
    },
    { source },
  );
  const incidentEvent = envelope(
    'severe_incident_reported_event',
    {
      incident_id: `inc-sim-${randomUUID()}`,
      assignment_id: `asg-inc-${randomUUID()}`,
      vehicle_id: SIM.vehiclePlate,
      driver_id: SIM.driverHttp,
      severity: 'severe',
      description: 'Simulación de incidente',
      reported_at: new Date().toISOString(),
    },
    { source },
  );
  const failingEvent = envelope(
    'preventive_maintenance_required_event',
    {
      maintenance_order_id: `maint-sim-${randomUUID()}`,
      vehicle_id: SIM.vehicleFail,
      current_mileage: 150000,
      threshold_km: 150000,
      trigger_reason: 'MILEAGE_EXCEEDED',
    },
    { source },
  );

  for (const event of [
    documentEvent,
    fuelEvent,
    assignmentEvent,
    driverDocumentEvent,
    incidentEvent,
    failingEvent,
  ]) {
    await publishSqs(event);
  }
  log(
    'Fase 1: publicados documento, combustible, asignación, licencia, incidente y mantenimiento con G7 caído.',
  );

  const sentAll = (items, count) =>
    items.length === count && items.every((item) => item.delivery_status === 'SENT') ? items : null;

  const documentNotifications = await waitFor(
    async () => sentAll(await byReference(documentEvent.data.document_id), 1),
    { label: 'documento enriquecido' },
  );
  check(
    documentNotifications[0].subject.includes('SIM123'),
    `Fase 1: el asunto del documento no muestra la placa: "${documentNotifications[0].subject}".`,
  );

  const fuelNotifications = await waitFor(
    async () => sentAll(await byReference(fuelEvent.data.fuel_record_id), 2),
    { label: 'combustible con correo de G9' },
  );
  const fuelDriver = fuelNotifications.find((item) => item.recipient_role === 'DRIVER');
  check(Boolean(fuelDriver), 'Fase 1: falta la notificación DRIVER de combustible.');
  check(
    fuelNotifications.every((item) => item.subject.includes('SIM123')),
    'Fase 1: el combustible no muestra la placa.',
  );
  const httpContact = await waitFor(
    async () => {
      const contact = await readDoc('driver_contacts', SIM.driverHttp);
      return contact?.source === 'API' ? contact : null;
    },
    { label: 'driver_contacts con source=API', timeoutMs: 15000 },
  ).catch(() => null);
  check(
    httpContact?.email === 'drv-sim-http@example.invalid',
    'Fase 1: driver_contacts no guardó el correo de G9 con source=API.',
  );

  const assignmentNotifications = await waitFor(
    async () => sentAll(await byReference(assignmentEvent.data.assignment_id), 1),
    { label: 'asignación con placa nueva' },
  );
  check(
    assignmentNotifications[0].message.includes('NEW456'),
    'Fase 1: el mensaje de la asignación no muestra la placa de new_assignment_id.',
  );

  const driverName = SIM.driverHttpName;
  const driverDocumentNotifications = await waitFor(
    async () => sentAll(await byReference(driverDocumentEvent.data.document_id), 2),
    { label: 'licencia con nombre del conductor' },
  );
  const incidentNotifications = await waitFor(
    async () => sentAll(await byReference(incidentEvent.data.incident_id), 2),
    { label: 'incidente con nombre del conductor' },
  );

  // Correos enviados (EMAIL_PROVIDER=console): se buscan en el log del servicio por notification_id.
  const sentEmails = (notifications) =>
    notifications.map((item) => {
      const line = serviceLogLines.find(
        (entry) =>
          entry.includes('Correo simulado en consola') && entry.includes(item.notification_id),
      );
      const logged = parseLogLine(line);
      return {
        role: item.recipient_role,
        sent: Boolean(logged),
        subject: logged?.subject ?? null,
        message: item.message,
      };
    });
  const driverDocumentEmails = sentEmails(driverDocumentNotifications);
  const incidentEmails = sentEmails(incidentNotifications);

  check(
    [...driverDocumentEmails, ...incidentEmails].every((email) => email.sent),
    'Fase 1: no se encontró el envío del correo de la licencia o del incidente en el log.',
  );
  check(
    driverDocumentEmails.every(
      (email) =>
        email.subject?.includes(driverName) &&
        !UUID_PATTERN.test(email.subject) &&
        email.message.includes(`del conductor ${driverName}`) &&
        !email.message.includes(SIM.driverHttp),
    ),
    `Fase 1: el correo de la licencia muestra el UUID o no muestra el nombre: "${driverDocumentEmails[0]?.subject}".`,
  );
  check(
    incidentEmails.every(
      (email) =>
        !UUID_PATTERN.test(email.subject ?? '') &&
        email.message.includes(`(conductor ${driverName})`) &&
        !email.message.includes(SIM.driverHttp) &&
        !email.message.includes(incidentEvent.data.assignment_id),
    ),
    'Fase 1: el correo del incidente muestra el UUID del conductor o el id de asignación.',
  );

  const failingNotifications = await waitFor(
    async () => {
      const items = await byReference(failingEvent.data.maintenance_order_id);
      return items.length > 0 && items.every((item) => item.delivery_status === 'SENT')
        ? items
        : null;
    },
    { label: 'mantenimiento con G7 caído' },
  );
  check(
    failingNotifications.every((item) => item.subject.includes(SIM.vehicleFail)),
    'Fase 1: con G7 caído el texto debería conservar el vehicle_id.',
  );

  summary.phase1 = {
    document_subject: documentNotifications[0].subject,
    fuel_roles: fuelNotifications.map((item) => item.recipient_role).sort(),
    fuel_driver_email_masked: fuelDriver?.recipient_email ?? null,
    driver_contact_source: httpContact?.source ?? null,
    assignment_mentions_new_plate: assignmentNotifications[0].message.includes('NEW456'),
    g7_failure_fallback_subject: failingNotifications[0].subject,
    emails_sent_without_driver_uuid: [...driverDocumentEmails, ...incidentEmails],
  };

  // ---------- Fase 2: eventos de G9 ----------
  const sns = new SNSClient(awsConfig);
  const { TopicArn: driverTopicArn } = await sns.send(
    new CreateTopicCommand({ Name: 'fleetops_driver_events' }),
  );
  const { Attributes: queueAttributes } = await sqsClient.send(
    new GetQueueAttributesCommand({ QueueUrl: queueUrl, AttributeNames: ['QueueArn'] }),
  );
  await sns.send(
    new SubscribeCommand({
      TopicArn: driverTopicArn,
      Protocol: 'sqs',
      Endpoint: queueAttributes.QueueArn,
    }),
  );
  const publishSns = async (event) => {
    await sns.send(
      new PublishCommand({
        TopicArn: driverTopicArn,
        Message: JSON.stringify(event),
        MessageAttributes: {
          event_type: { DataType: 'String', StringValue: event.event_type },
        },
      }),
    );
  };

  await db.collection('driver_contacts').doc(SIM.driverAdmin).set({
    driver_id: SIM.driverAdmin,
    email: 'drv-sim-admin@example.invalid',
    active: true,
    source: 'ADMIN',
    updated_at: new Date(),
    updated_by: 'simulation',
  });

  const t = (minutes) => new Date(Date.UTC(2026, 11, 9, 12, minutes)).toISOString();
  const g9 = (eventType, data, occurredAt) =>
    envelope(
      eventType,
      { driver_id: SIM.driverG9, full_name: 'Conductor Sim G9', ...data },
      { occurredAt, source: 'driver' },
    );

  const activated = g9('driver_activated_event', { email: 'drv-sim-g9@example.invalid' }, t(10));
  await publishSqs(activated);
  const afterActivated = await waitFor(
    async () => {
      const catalog = await readDoc('driver_catalog', SIM.driverG9);
      return catalog?.last_event_id === activated.event_id ? catalog : null;
    },
    { label: 'driver_activated_event aplicado' },
  );
  const contactActivated = await readDoc('driver_contacts', SIM.driverG9);
  check(afterActivated.active === true, 'Fase 2: activated no dejó active=true.');
  check(
    contactActivated?.email === 'drv-sim-g9@example.invalid' &&
      contactActivated?.source === 'EVENT',
    'Fase 2: activated no creó driver_contacts con source=EVENT.',
  );

  // blocked por el topic SNS (sobre SNS sin raw delivery, como en AWS), sin email.
  const blocked = g9('driver_blocked_event', {}, t(20));
  await publishSns(blocked);
  const afterBlocked = await waitFor(
    async () => {
      const catalog = await readDoc('driver_catalog', SIM.driverG9);
      return catalog?.last_event_id === blocked.event_id ? catalog : null;
    },
    { label: 'driver_blocked_event aplicado vía SNS' },
  );
  const contactBlocked = await readDoc('driver_contacts', SIM.driverG9);
  check(afterBlocked.active === false, 'Fase 2: blocked no dejó active=false.');
  check(
    contactBlocked?.email === 'drv-sim-g9@example.invalid' && contactBlocked?.active === true,
    'Fase 2: blocked sin email borró el correo o cambió active del contacto.',
  );

  const stale = g9('driver_updated_event', { email: 'drv-sim-viejo@example.invalid' }, t(5));
  await publishSqs(stale);
  await waitFor(() => isProcessed(stale.event_id), { label: 'evento viejo procesado' });
  const afterStale = await readDoc('driver_catalog', SIM.driverG9);
  const contactStale = await readDoc('driver_contacts', SIM.driverG9);
  check(
    afterStale.last_event_id === blocked.event_id &&
      contactStale.email === 'drv-sim-g9@example.invalid',
    'Fase 2: un evento viejo pisó datos más nuevos.',
  );

  await publishSqs(activated);

  const adminEvent = envelope(
    'driver_updated_event',
    {
      driver_id: SIM.driverAdmin,
      full_name: 'Conductor Admin',
      email: 'drv-sim-admin-g9@example.invalid',
    },
    { source: 'driver' },
  );
  await publishSqs(adminEvent);
  await waitFor(() => isProcessed(adminEvent.event_id), { label: 'evento sobre contacto ADMIN' });
  const adminContact = await readDoc('driver_contacts', SIM.driverAdmin);
  check(
    adminContact?.email === 'drv-sim-admin@example.invalid' && adminContact?.source === 'ADMIN',
    'Fase 2: se sobrescribió un contacto ADMIN.',
  );

  const invalid = envelope(
    'driver_activated_event',
    { driver_id: 'drv-sim-invalid', email: 'x@example.invalid' },
    { source: 'driver' },
  );
  await publishSqs(invalid);
  const invalidDlq = await waitFor(
    async () => {
      const response = await sqsClient.send(
        new ReceiveMessageCommand({
          QueueUrl: dlqUrl,
          MaxNumberOfMessages: 10,
          WaitTimeSeconds: 1,
          MessageAttributeNames: ['All'],
        }),
      );
      for (const message of response.Messages ?? []) {
        if (message.Body?.includes(invalid.event_id)) {
          await sqsClient.send(
            new DeleteMessageCommand({ QueueUrl: dlqUrl, ReceiptHandle: message.ReceiptHandle }),
          );
          return message;
        }
      }
      return null;
    },
    { label: 'evento de G9 inválido en la DLQ', timeoutMs: 45000 },
  ).catch(() => null);
  check(
    invalidDlq?.MessageAttributes?.error_reason?.StringValue === 'INVALID_EVENT_DATA',
    'Fase 2: el evento de G9 sin full_name no llegó a la DLQ con INVALID_EVENT_DATA.',
  );

  const metricsText = await waitFor(
    async () => {
      const response = await fetch(`${serviceBaseUrl}/metrics`);
      const text = await response.text();
      return /reference_events_processed_total\{event_type="driver_activated_event",result="DUPLICATE"\} 1/.test(
        text,
      )
        ? text
        : null;
    },
    { label: 'métrica de duplicado', timeoutMs: 30000 },
  ).catch(() => '');
  check(Boolean(metricsText), 'Fase 2: no se registró el duplicado en la métrica.');
  check(
    /reference_events_processed_total\{event_type="driver_updated_event",result="STALE"\} 1/.test(
      metricsText,
    ),
    'Fase 2: no se registró el evento viejo (STALE) en la métrica.',
  );
  check(
    /reference_http_requests_total\{service="vehicles",result="success"\}/.test(metricsText),
    'Fase 1: no hay consultas exitosas a G7 en reference_http_requests_total.',
  );

  const g9EventIds = [activated, blocked, stale, adminEvent].map((event) => event.event_id);
  const alertsFromG9 = await db
    .collection('alerts')
    .where('source_event_id', 'in', g9EventIds)
    .get();
  const notificationsFromG9 = await db
    .collection('notifications')
    .where('source_event_id', 'in', g9EventIds)
    .get();
  check(
    alertsFromG9.size === 0 && notificationsFromG9.size === 0,
    `Fase 2: los eventos de G9 crearon ${alertsFromG9.size} alertas y ${notificationsFromG9.size} notificaciones.`,
  );

  summary.phase2 = {
    catalog_after_blocked: {
      active: afterBlocked.active,
      last_event_type: afterBlocked.last_event_type,
    },
    contact_after_blocked: { source: contactBlocked?.source, active: contactBlocked?.active },
    stale_ignored: afterStale.last_event_id === blocked.event_id,
    admin_preserved: adminContact?.source === 'ADMIN',
    invalid_dlq_reason: invalidDlq?.MessageAttributes?.error_reason?.StringValue ?? null,
    alerts_from_g9: alertsFromG9.size,
  };

  // ---------- Backfill ----------
  const referenceClient = createReferenceDataClient({
    apiGatewayUrl: gateway.baseUrl,
    tokenProvider: createM2mTokenProvider({
      tokenUrl: `${gateway.baseUrl}/oauth2/token`,
      clientId: gateway.clientId,
      clientSecret: gateway.clientSecret,
      timeoutMs: 5000,
    }),
    timeoutMs: 5000,
  });
  try {
    const backfill = await backfillDrivers({
      referenceClient,
      driverCatalogRepository: createDriverCatalogFirestoreRepository(db),
      driverContactRepository: createDriverContactFirestoreRepository(db),
      pageSize: 2,
    });
    summary.backfill = backfill;
    check(
      backfill.drivers === 4 && backfill.catalog_written === 4,
      `Backfill: se esperaban 4 conductores en el catálogo y se escribieron ${backfill.catalog_written}.`,
    );
    check(backfill.without_email === 1, 'Backfill: se esperaba 1 conductor sin correo.');
    check(
      backfill.contacts_kept === 1,
      'Backfill: el contacto ADMIN debía conservarse (contacts_kept=1).',
    );
    const backfillContact = await readDoc('driver_contacts', SIM.driverBackfill);
    check(
      backfillContact?.source === 'API' &&
        backfillContact?.email === 'drv-sim-backfill@example.invalid',
      'Backfill: no creó el contacto API del conductor nuevo.',
    );
    const adminAfterBackfill = await readDoc('driver_contacts', SIM.driverAdmin);
    check(adminAfterBackfill?.source === 'ADMIN', 'Backfill: sobrescribió el contacto ADMIN.');
    const noEmailCatalog = await readDoc('driver_catalog', SIM.driverNoEmail);
    check(noEmailCatalog?.active === false, 'Backfill: status BLOCKED debía dar active=false.');
  } finally {
    for (const breaker of referenceClient.breakers.values()) {
      breaker.shutdown();
    }
    sns.destroy();
  }

  // ---------- Peticiones al gateway ----------
  const apiRequests = gateway.requests.filter((request) => request.method === 'GET');
  check(apiRequests.length > 0, 'No se registraron consultas al API Gateway falso.');
  check(
    apiRequests.every((request) => request.authorization === `Bearer ${gateway.token}`),
    'Hay consultas sin el Bearer M2M.',
  );
  check(
    gateway.requests.every((request) => request.gatewaySecret === null),
    'Se envió X-Gateway-Secret a otro servicio.',
  );
  summary.gateway = {
    token_requests: gateway.requests.filter((request) => request.path === '/oauth2/token').length,
    api_requests: apiRequests.length,
    paths: [...new Set(apiRequests.map((request) => request.path))].sort(),
  };

  return { failures, summary };
};

module.exports = {
  SIM,
  createSimulationGateway,
  referenceServiceEnv,
  runReferenceSimulation,
};
