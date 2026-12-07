const { Notification } = require('../../src/domain/entities/notification');
const {
  AcknowledgementStatus,
  DeliveryStatus,
  Origin,
  RecipientRole,
  Severity,
  Type,
} = require('../../src/domain/enums');
const { InvalidDataError, NotificationNotFoundError } = require('../../src/domain/errors');
const { createTestContext, eventEnvelope, FIXED_NOW } = require('../helpers/test-context');

const manualInput = (overrides = {}) => ({
  type: Type.GENERAL,
  severity: Severity.INFO,
  recipient_role: RecipientRole.MANAGEMENT,
  message: 'Mensaje manual',
  correlation_id: 'corr-manual',
  ...overrides,
});

describe('ProcessDomainEvent', () => {
  test('procesa un evento y persiste alerta, notificaciones e idempotencia', async () => {
    const context = createTestContext();
    const result = await context.useCases.processDomainEvent(eventEnvelope(), {
      queue_url: 'http://localhost/queue',
      message_id: 'msg-1',
    });
    expect(result.status).toBe('processed');
    expect(result.notification_ids).toHaveLength(2);
    expect(context.state.alerts.size).toBe(1);
    expect(context.state.notifications.size).toBe(2);
    expect(context.state.processedEvents.size).toBe(1);
    expect(context.state.alerts.get(result.alert_id).severity).toBe(Severity.CRITICAL);
    expect(context.state.alerts.get(result.alert_id).source_event_id).toBe(
      eventEnvelope().event_id,
    );
    expect([...context.state.notifications.values()][0].source_event_id).toBe(
      eventEnvelope().event_id,
    );
  });

  test('descarta un evento duplicado sin reescribir', async () => {
    const context = createTestContext();
    const first = await context.useCases.processDomainEvent(eventEnvelope());
    const second = await context.useCases.processDomainEvent(eventEnvelope());
    expect(first.status).toBe('processed');
    expect(second).toEqual({
      status: 'duplicate',
      event_id: eventEnvelope().event_id,
    });
    expect(context.state.notifications.size).toBe(2);
  });

  test('ignora eventos sin aviso y tipos desconocidos', async () => {
    const context = createTestContext();
    const ignoredResult = await context.useCases.processDomainEvent(
      eventEnvelope({ event_type: 'assignment_created_event' }),
    );
    const unknownResult = await context.useCases.processDomainEvent(
      eventEnvelope({ event_type: 'EventoNoRegistrado' }),
    );
    expect(ignoredResult).toEqual({ status: 'ignored', reason: 'unsupported_event_type' });
    expect(unknownResult).toEqual({ status: 'ignored', reason: 'unsupported_event_type' });
    expect(context.state.notifications.size).toBe(0);
  });

  test('usa una etiqueta fija para tipos de evento no soportados', async () => {
    const context = createTestContext();
    await context.useCases.processDomainEvent(eventEnvelope({ event_type: 'EventoNoRegistrado' }));
    expect(context.metrics.eventsProcessed.inc).toHaveBeenCalledWith({
      event_type: 'unsupported',
      result: 'IGNORED',
    });
  });

  test('cuenta una notificación creada por evento y no suma en duplicados ni ignorados', async () => {
    const context = createTestContext();
    await context.useCases.processDomainEvent(eventEnvelope());
    expect(context.metrics.notificationsCreatedByEvent.inc).toHaveBeenCalledTimes(2);
    expect(context.metrics.notificationsCreatedByEvent.inc).toHaveBeenNthCalledWith(1, {
      event_type: 'severe_incident_reported_event',
    });

    await context.useCases.processDomainEvent(eventEnvelope());
    expect(context.metrics.notificationsCreatedByEvent.inc).toHaveBeenCalledTimes(2);

    await context.useCases.processDomainEvent(
      eventEnvelope({
        event_id: '44444444-4444-4444-8444-444444444444',
        event_type: 'assignment_created_event',
      }),
    );
    expect(context.metrics.notificationsCreatedByEvent.inc).toHaveBeenCalledTimes(2);
  });

  test('revierte la transacción si los datos del evento son inválidos', async () => {
    const context = createTestContext();
    const envelope = eventEnvelope({ data: { vehicle_id: 'VEH-1' } });
    await expect(context.useCases.processDomainEvent(envelope)).rejects.toBeInstanceOf(
      InvalidDataError,
    );
    expect(context.state.alerts.size).toBe(0);
    expect(context.state.processedEvents.size).toBe(0);
  });
});

describe('CreateManualNotification', () => {
  test('crea alerta y notificación manual pendiente', async () => {
    const context = createTestContext();
    const result = await context.useCases.createManualNotification(manualInput());
    expect(result.delivery_status).toBe(DeliveryStatus.PENDING);
    expect(context.state.alerts.size).toBe(1);
    expect(context.state.notifications.size).toBe(1);
    const notification = [...context.state.notifications.values()][0];
    expect(notification.origin).toBe(Origin.MANUAL);
    expect(notification.recipient_email).toBe('gerencia@example.com');
    expect(notification.recipient_email_source).toBe('ENV_FALLBACK');
    expect(notification.acknowledgement_status).toBe(AcknowledgementStatus.PENDING);
  });

  test('rechaza el rol EMPLOYEE', async () => {
    const context = createTestContext();
    await expect(
      context.useCases.createManualNotification(
        manualInput({ recipient_role: RecipientRole.EMPLOYEE }),
      ),
    ).rejects.toBeInstanceOf(InvalidDataError);
  });

  test('incluye referencia cuando se informa', async () => {
    const context = createTestContext();
    const result = await context.useCases.createManualNotification(
      manualInput({ reference_id: 'REF-1', message: 'Texto' }),
    );
    expect(context.state.notifications.get(result.notification_id).reference_id).toBe('REF-1');
  });
});

describe('consultas', () => {
  test('entrega el estado agregado', async () => {
    const context = createTestContext();
    await context.useCases.processDomainEvent(eventEnvelope());
    await context.useCases.createManualNotification(manualInput());
    const status = await context.useCases.getNotificationStatus();
    expect(status.critical_alerts_pending).toBe(1);
    expect(status.total_notifications).toBe(3);
    expect(status.by_severity.CRITICAL).toBe(2);
    expect(status.deliveries).toEqual({ pending: 3, sent: 0, failed: 0 });
    expect(status.generated_at).toBe('2026-10-22T10:00:00-05:00');
  });

  test('lista con filtros, paginación y resumen', async () => {
    const context = createTestContext();
    await context.useCases.processDomainEvent(eventEnvelope());
    await context.useCases.createManualNotification(manualInput());
    const all = await context.useCases.listNotifications({
      page: 0,
      size: 2,
      severity: undefined,
      type: undefined,
    });
    expect(all.total).toBe(3);
    expect(all.content).toHaveLength(2);
    expect(all.summary.by_severity.CRITICAL).toBe(2);
    expect(all.summary.by_delivery_status.PENDING).toBe(3);
    const filtered = await context.useCases.listNotifications({
      page: 0,
      size: 20,
      severity: Severity.INFO,
      type: Type.GENERAL,
    });
    expect(filtered.total).toBe(1);
    expect(filtered.content[0].severity).toBe(Severity.INFO);
    const secondPage = await context.useCases.listNotifications({
      page: 1,
      size: 2,
    });
    expect(secondPage.content).toHaveLength(1);
    expect(secondPage.next_cursor).toBeNull();
  });

  test('pagina con cursor sin repetir ni saltar notificaciones de la misma fecha', async () => {
    const context = createTestContext();
    // Un evento crea dos notificaciones con el mismo created_at; la manual comparte FIXED_NOW.
    await context.useCases.processDomainEvent(eventEnvelope());
    await context.useCases.createManualNotification(manualInput());

    const first = await context.useCases.listNotifications({ size: 2 });
    expect(first.content).toHaveLength(2);
    expect(first.next_cursor).toEqual(expect.any(String));

    const second = await context.useCases.listNotifications({ size: 2, cursor: first.next_cursor });
    expect(second.page).toBe(0);
    expect(second.content).toHaveLength(1);
    expect(second.next_cursor).toBeNull();
    expect(second.total).toBe(3);

    const ids = [...first.content, ...second.content].map((item) => item.notification_id);
    expect(new Set(ids).size).toBe(3);
  });

  test('rechaza un cursor que no emitió el servicio', async () => {
    const context = createTestContext();
    await expect(
      context.useCases.listNotifications({ cursor: 'no-es-un-cursor' }),
    ).rejects.toMatchObject({ errors: [{ campo: 'cursor', codigo: 'INVALID_CURSOR' }] });
  });

  test('rechaza fechas de filtro inválidas', async () => {
    const context = createTestContext();
    await expect(
      context.useCases.listNotifications({ date_from: 'no-date' }),
    ).rejects.toBeInstanceOf(InvalidDataError);
  });

  test('obtiene una notificación y enmascara el correo', async () => {
    const context = createTestContext();
    const processed = await context.useCases.processDomainEvent(
      eventEnvelope({
        event_type: 'interrupted_assignment_event',
        data: {
          assignment_id: 'ASG-1',
          vehicle_id: 'VEH-1',
          driver_id: 'DRV-1',
          employee_id: 'EMP-1',
          employee_email: 'empleado@example.com',
          incident_id: 'INC-1',
          reassignment_result: 'MANUAL_REQUIRED',
        },
      }),
    );
    const result = await context.useCases.getNotification(processed.notification_ids[0]);
    expect(result.recipient_email).toBe('e***@example.com');
    expect(result.message).toContain('nueva solicitud de vehículo');
  });

  test('falla cuando la notificación no existe', async () => {
    const context = createTestContext();
    await expect(
      context.useCases.getNotification('00000000-0000-4000-8000-000000000099'),
    ).rejects.toBeInstanceOf(NotificationNotFoundError);
  });
});

const driverContact = (overrides = {}) => ({
  driver_id: 'DRV-1',
  email: 'conductor@example.com',
  active: true,
  source: 'ADMIN',
  updated_at: FIXED_NOW,
  updated_by: 'admin@example.com',
  ...overrides,
});

const documentEvent = (overrides = {}) =>
  eventEnvelope({
    event_type: 'document_expired_event',
    data: {
      document_id: 'DOC-1',
      document_type: 'LICENCIA',
      owner_type: 'DRIVER',
      owner_id: 'DRV-1',
      expiration_date: '2026-10-20',
      ...overrides,
    },
  });

describe('destinatarios dinámicos', () => {
  test('documento de conductor con driver_email genera dos notificaciones con snapshot', async () => {
    const context = createTestContext();
    const processed = await context.useCases.processDomainEvent(
      documentEvent({ driver_email: 'Conductor@Example.com' }),
    );

    expect(processed.notification_ids).toHaveLength(2);
    const notifications = [...context.state.notifications.values()];
    const admin = notifications.find((item) => item.recipient_role === 'FLEET_ADMINISTRATOR');
    const driver = notifications.find((item) => item.recipient_role === 'DRIVER');
    expect(admin.recipient_email).toBe('admin@example.com');
    expect(admin.recipient_email_source).toBe('ENV_FALLBACK');
    expect(driver).toMatchObject({
      recipient_user_id: 'DRV-1',
      recipient_email: 'conductor@example.com',
      recipient_email_source: 'EVENT',
    });
  });

  test('documento de conductor sin correo usa driver_contacts para el snapshot', async () => {
    const context = createTestContext();
    context.state.driverContacts.set('DRV-1', driverContact());

    await context.useCases.processDomainEvent(documentEvent());

    const driver = [...context.state.notifications.values()].find(
      (item) => item.recipient_role === 'DRIVER',
    );
    expect(driver).toMatchObject({
      recipient_user_id: 'DRV-1',
      recipient_email: 'conductor@example.com',
      recipient_email_source: 'FIRESTORE_DRIVER',
    });
  });

  test('el snapshot no cambia si después se actualiza driver_contacts', async () => {
    const context = createTestContext();
    context.state.driverContacts.set('DRV-1', driverContact());

    await context.useCases.processDomainEvent(documentEvent());
    const original = [...context.state.notifications.values()].find(
      (item) => item.recipient_role === 'DRIVER',
    );

    context.state.driverContacts.set(
      'DRV-1',
      driverContact({ email: 'nuevo@example.com', source: 'EVENT' }),
    );
    await context.useCases.processDomainEvent(
      eventEnvelope({
        event_id: '33333333-3333-4333-8333-333333333333',
        event_type: 'document_expired_event',
        data: {
          document_id: 'DOC-2',
          document_type: 'LICENCIA',
          owner_type: 'DRIVER',
          owner_id: 'DRV-1',
          expiration_date: '2026-10-21',
        },
      }),
    );

    const updated = [...context.state.notifications.values()].find(
      (item) => item.recipient_role === 'DRIVER' && item.reference_id === 'DOC-2',
    );
    expect(original.recipient_email).toBe('conductor@example.com');
    expect(updated.recipient_email).toBe('nuevo@example.com');
  });

  test('una notificación antigua sin snapshot resuelve con el directorio al despachar', async () => {
    const context = createTestContext();
    context.state.driverContacts.set('DRV-1', driverContact());
    const notification = new Notification({
      notification_id: '00000000-0000-4000-8000-000000000077',
      alert_id: 'alert-legacy',
      type: Type.DOCUMENT,
      severity: Severity.WARNING,
      recipient_role: RecipientRole.DRIVER,
      recipient_user_id: 'DRV-1',
      recipient_email: null,
      subject: 'Asunto',
      message: 'Mensaje',
      origin: Origin.EVENT,
      correlation_id: 'corr',
      next_attempt_at: FIXED_NOW,
      created_at: FIXED_NOW,
    });
    context.state.notifications.set(notification.notification_id, notification);

    const result = await context.useCases.dispatchPendingNotifications({ limit: 10 });

    expect(result.sent).toBe(1);
    expect(context.emailSender.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'conductor@example.com' }),
    );
  });

  test('documento de conductor sin correo deja al conductor FAILED y envía al administrador', async () => {
    const context = createTestContext();

    await context.useCases.processDomainEvent(documentEvent());
    const result = await context.useCases.dispatchPendingNotifications({ limit: 10 });

    expect(result).toMatchObject({ claimed: 2, sent: 1, failed: 1 });
    const notifications = [...context.state.notifications.values()];
    const admin = notifications.find((item) => item.recipient_role === 'FLEET_ADMINISTRATOR');
    const driver = notifications.find((item) => item.recipient_role === 'DRIVER');
    expect(admin.delivery_status).toBe(DeliveryStatus.SENT);
    expect(driver).toMatchObject({
      delivery_status: DeliveryStatus.FAILED,
      failure_reason: 'RECIPIENT_NOT_CONFIGURED',
      recipient_email: null,
    });
  });

  test('documento de vehículo genera solo la notificación del administrador', async () => {
    const context = createTestContext();
    const processed = await context.useCases.processDomainEvent(
      documentEvent({ owner_type: 'VEHICLE', owner_id: 'VEH-1' }),
    );

    expect(processed.notification_ids).toHaveLength(1);
    const [notification] = context.state.notifications.values();
    expect(notification.recipient_role).toBe('FLEET_ADMINISTRATOR');
  });

  test('combustible genera administrador y conductor, con conductor FAILED si no hay correo', async () => {
    const context = createTestContext();
    const processed = await context.useCases.processDomainEvent(
      eventEnvelope({
        event_type: 'fuel_anomaly_detected_event',
        data: {
          fuel_record_id: 'FUEL-1',
          assignment_id: 'ASG-1',
          vehicle_id: 'VEH-1',
          route_id: 'RUT-1',
          driver_id: 'DRV-1',
          efficiency_km_per_gallon: 28.5,
          average_efficiency_km_per_gallon: 42.1,
          gallons_purchased: 10,
          total_cost: 165000,
          recorded_at: '2026-10-28T10:15:00-05:00',
        },
      }),
    );
    expect(processed.notification_ids).toHaveLength(2);

    const result = await context.useCases.dispatchPendingNotifications({ limit: 10 });
    expect(result).toMatchObject({ claimed: 2, sent: 1, failed: 1 });
    const driver = [...context.state.notifications.values()].find(
      (item) => item.recipient_role === 'DRIVER',
    );
    expect(driver.delivery_status).toBe(DeliveryStatus.FAILED);
  });

  test('actualiza driver_contacts desde el evento sin sobrescribir ADMIN', async () => {
    const context = createTestContext();
    context.state.driverContacts.set('DRV-1', driverContact());

    await context.useCases.processDomainEvent(
      documentEvent({ driver_email: 'evento@example.com' }),
    );

    expect(context.state.driverContacts.get('DRV-1')).toMatchObject({
      email: 'conductor@example.com',
      source: 'ADMIN',
    });
  });

  test('crea driver_contacts desde el evento cuando no existe', async () => {
    const context = createTestContext();

    await context.useCases.processDomainEvent(
      documentEvent({ driver_email: 'evento@example.com' }),
    );

    expect(context.state.driverContacts.get('DRV-1')).toMatchObject({
      driver_id: 'DRV-1',
      email: 'evento@example.com',
      source: 'EVENT',
    });
  });

  test('un fallo del upsert de contactos no revierte la notificación', async () => {
    const context = createTestContext();
    jest
      .spyOn(context.repositories.driverContacts, 'upsertFromEvent')
      .mockRejectedValueOnce(new Error('firestore caído'));

    const processed = await context.useCases.processDomainEvent(
      documentEvent({ driver_email: 'evento@example.com' }),
    );

    expect(processed.status).toBe('processed');
    expect(context.state.notifications.size).toBe(2);
    expect(context.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ driver_id: 'DRV-1' }),
      expect.stringContaining('driver_contacts'),
    );
  });

  test('manual DRIVER rechaza recipient_email del llamante sin crear registros', async () => {
    const context = createTestContext();
    context.state.driverContacts.set('DRV-1', driverContact());

    await expect(
      context.useCases.createManualNotification(
        manualInput({
          recipient_role: RecipientRole.DRIVER,
          recipient_user_id: 'DRV-1',
          recipient_email: 'destino-elegido@example.invalid',
        }),
      ),
    ).rejects.toMatchObject({
      code: 'INVALID_DATA',
      errors: [{ campo: 'recipient_email', codigo: 'RECIPIENT_EMAIL_NOT_ALLOWED' }],
    });
    expect(context.state.alerts.size).toBe(0);
    expect(context.state.notifications.size).toBe(0);
    expect(context.state.outboxEvents.size).toBe(0);
  });

  test('manual DRIVER resuelve el correo desde driver_contacts', async () => {
    const context = createTestContext();
    context.state.driverContacts.set('DRV-1', driverContact());

    const result = await context.useCases.createManualNotification(
      manualInput({
        recipient_role: RecipientRole.DRIVER,
        recipient_user_id: 'DRV-1',
      }),
    );
    const notification = context.state.notifications.get(result.notification_id);
    expect(notification).toMatchObject({
      recipient_email: 'conductor@example.com',
      recipient_email_source: 'FIRESTORE_DRIVER',
    });
    expect(context.state.driverContacts.get('DRV-1').source).toBe('ADMIN');
  });

  test('manual DRIVER sin correo responde RECIPIENT_NOT_CONFIGURED', async () => {
    const context = createTestContext();
    await expect(
      context.useCases.createManualNotification(
        manualInput({ recipient_role: RecipientRole.DRIVER, recipient_user_id: 'DRV-1' }),
      ),
    ).rejects.toMatchObject({
      code: 'INVALID_DATA',
      message: 'No fue posible resolver el destinatario',
      errors: [{ campo: 'recipient_user_id', codigo: 'RECIPIENT_NOT_CONFIGURED' }],
    });
  });

  test.each([
    [
      'RECIPIENT_NOT_CONFIGURED',
      { recipient_role: RecipientRole.DRIVER, recipient_user_id: 'DRV-SIN-CONTACTO' },
    ],
    [
      'RECIPIENT_EMAIL_NOT_ALLOWED',
      { recipient_role: RecipientRole.DRIVER, recipient_email: 'x@example.invalid' },
    ],
  ])('manual rechazado por %s cuenta la métrica y registra sin PII', async (reason, input) => {
    const context = createTestContext();

    await expect(
      context.useCases.createManualNotification(manualInput(input)),
    ).rejects.toBeInstanceOf(InvalidDataError);

    expect(context.metrics.manualNotificationsRejected.inc).toHaveBeenCalledWith({ reason });
    expect(context.logger.warn).toHaveBeenCalledWith(
      { reason, correlation_id: 'corr-manual' },
      'Notificación manual rechazada',
    );
    const logged = JSON.stringify(context.logger.warn.mock.calls);
    expect(logged).not.toContain('DRV-SIN-CONTACTO');
    expect(logged).not.toContain('x@example.invalid');
  });

  test('manual DRIVER exige recipient_user_id', async () => {
    const context = createTestContext();
    await expect(
      context.useCases.createManualNotification(
        manualInput({ recipient_role: RecipientRole.DRIVER }),
      ),
    ).rejects.toMatchObject({
      code: 'INVALID_DATA',
      errors: [{ campo: 'recipient_user_id', codigo: 'REQUIRED' }],
    });
  });

  test('manual con rol distinto de DRIVER rechaza recipient_email y recipient_user_id', async () => {
    const context = createTestContext();
    await expect(
      context.useCases.createManualNotification(
        manualInput({ recipient_role: RecipientRole.MANAGEMENT, recipient_email: 'x@example.com' }),
      ),
    ).rejects.toMatchObject({
      code: 'INVALID_DATA',
      errors: [{ campo: 'recipient_email', codigo: 'RECIPIENT_EMAIL_NOT_ALLOWED' }],
    });
    await expect(
      context.useCases.createManualNotification(
        manualInput({
          recipient_role: RecipientRole.MANAGEMENT,
          recipient_user_id: 'usr-1',
        }),
      ),
    ).rejects.toMatchObject({
      code: 'INVALID_DATA',
      errors: [{ campo: 'recipient_user_id', codigo: 'VALUE_NOT_ALLOWED' }],
    });
  });
});

describe('AcknowledgeAlert', () => {
  test('reconoce la alerta y todas sus notificaciones de forma idempotente', async () => {
    const context = createTestContext();
    const processed = await context.useCases.processDomainEvent(eventEnvelope());
    const first = await context.useCases.acknowledgeAlert(processed.notification_ids[0]);
    expect(first.acknowledgement_status).toBe(AcknowledgementStatus.ACKNOWLEDGED);
    for (const notification of context.state.notifications.values()) {
      expect(notification.acknowledgement_status).toBe(AcknowledgementStatus.ACKNOWLEDGED);
    }
    const second = await context.useCases.acknowledgeAlert(processed.notification_ids[1]);
    expect(second.acknowledged_at).toBe(first.acknowledged_at);
  });

  test('falla si la notificación o su alerta no existen', async () => {
    const context = createTestContext();
    await expect(
      context.useCases.acknowledgeAlert('00000000-0000-4000-8000-000000000099'),
    ).rejects.toBeInstanceOf(NotificationNotFoundError);

    const orphan = new Notification({
      notification_id: '00000000-0000-4000-8000-000000000098',
      alert_id: 'missing-alert',
      type: Type.GENERAL,
      severity: Severity.INFO,
      recipient_role: RecipientRole.MANAGEMENT,
      subject: 'Asunto',
      message: 'Mensaje',
      origin: Origin.MANUAL,
      correlation_id: 'corr',
      next_attempt_at: FIXED_NOW,
      created_at: FIXED_NOW,
    });
    context.state.notifications.set(orphan.notification_id, orphan);
    await expect(context.useCases.acknowledgeAlert(orphan.notification_id)).rejects.toBeInstanceOf(
      NotificationNotFoundError,
    );
  });
});
