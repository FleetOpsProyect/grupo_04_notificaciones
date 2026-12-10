const {
  createTestContext,
  createFakeReferenceClient,
  eventEnvelope,
} = require('../helpers/test-context');
const {
  createProcessDomainEventUseCase,
} = require('../../src/application/use-cases/process-domain-event.use-case');
const {
  createEventHandlerRegistry,
} = require('../../src/application/handlers/event-handler.registry');
const { InvalidDataError } = require('../../src/domain/errors');

const VEHICLES = {
  'VEH-001': { vehicle_id: 'VEH-001', plate: 'ABC123', brand: 'Renault', model: 'Logan' },
  'VEH-002': { vehicle_id: 'VEH-002', plate: 'XYZ987', brand: 'Chevrolet', model: 'Spark' },
};

const ENVELOPES = {
  incident: () => eventEnvelope(),
  fuel: (data = {}) =>
    eventEnvelope({
      event_type: 'fuel_anomaly_detected_event',
      data: {
        fuel_record_id: 'FUEL-001',
        assignment_id: 'ASG-001',
        vehicle_id: 'VEH-001',
        route_id: 'RUT-001',
        efficiency_km_per_gallon: 28.5,
        average_efficiency_km_per_gallon: 42.1,
        gallons_purchased: 10,
        total_cost: 165000,
        recorded_at: '2026-11-30T14:45:00-05:00',
        ...data,
      },
    }),
  maintenance: () =>
    eventEnvelope({
      event_type: 'preventive_maintenance_required_event',
      data: {
        maintenance_order_id: 'MAN-001',
        vehicle_id: 'VEH-001',
        current_mileage: 150000,
        threshold_km: 150000,
        trigger_reason: 'MILEAGE_EXCEEDED',
      },
    }),
  maintenanceCloudEvent: () =>
    eventEnvelope({
      event_id: 'evt-mpr-9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      event_type: 'com.fleetops.mantenimiento.preventivo.requerido',
      version: '1.0',
      source: '/servicios/ms-mantenimiento',
      data: {
        orden_id: '755ea1b0-9f2b-42df-94b1-c87a12345678',
        mantenimiento_id: '755ea1b0-9f2b-42df-94b1-c87a12345678',
        vehiculo_id: 'VEH-001',
        tipo_mantenimiento: 'PREVENTIVO',
        motivo: 'KILOMETRAJE_SUPERADO',
        kilometraje_actual: 25400,
        umbral_km: 10000,
        dias_transcurridos: 195,
        timestamp: '2026-12-09T23:57:00Z',
      },
    }),
  documentExpiring: (owner = { owner_type: 'VEHICLE', owner_id: 'VEH-001' }) =>
    eventEnvelope({
      event_type: 'document_expiring_soon_event',
      data: {
        document_id: 'DOC-001',
        document_type: 'SOAT',
        ...owner,
        expiration_date: '2026-12-15',
        threshold_days: 30,
        days_remaining: 15,
      },
    }),
  documentExpired: (owner = { owner_type: 'VEHICLE', owner_id: 'VEH-001' }) =>
    eventEnvelope({
      event_type: 'document_expired_event',
      data: {
        document_id: 'DOC-002',
        document_type: 'SOAT',
        ...owner,
        expiration_date: '2026-11-01',
      },
    }),
  assignment: (data = {}) =>
    eventEnvelope({
      event_type: 'interrupted_assignment_event',
      data: {
        assignment_id: 'ASG-001',
        vehicle_id: 'VEH-001',
        driver_id: 'DRV-001',
        employee_id: 'EMP-001',
        employee_email: 'empleado@example.invalid',
        incident_id: 'INC-001',
        reassignment_result: 'AUTOMATIC_SUCCESSFUL',
        new_assignment_id: 'ASG-002',
        ...data,
      },
    }),
};

const notificationsOf = (context) => [...context.state.notifications.values()];

const run = async (envelope, { client, ...options } = {}) => {
  const context = createTestContext({ referenceClient: client ?? null, ...options });
  const result = await context.useCases.processDomainEvent(envelope);
  return { context, result, notifications: notificationsOf(context) };
};

const fullClient = () =>
  createFakeReferenceClient({
    vehicles: VEHICLES,
    assignments: { 'ASG-002': { id: 'ASG-002', vehicle_id: 'VEH-002' } },
    drivers: {
      'DRV-001': { id: 'DRV-001', full_name: 'Ana Demo', email: 'driver@example.invalid' },
    },
  });

describe('enriquecimiento de plantillas', () => {
  test('flag apagado: textos idénticos a hoy y cero llamadas', async () => {
    const { notifications } = await run(ENVELOPES.fuel());
    expect(notifications[0].subject).toBe('[FleetOps] Consumo anómalo en el vehículo VEH-001');
    expect(notifications[0].message).toContain('Consumo anómalo en el vehículo VEH-001:');
  });

  test('combustible: placa en asunto y placa (marca modelo) en mensaje', async () => {
    const { notifications } = await run(ENVELOPES.fuel(), { client: fullClient() });
    expect(notifications[0].subject).toBe('[FleetOps] Consumo anómalo en el vehículo ABC123');
    expect(notifications[0].message).toContain(
      'Consumo anómalo en el vehículo ABC123 (Renault Logan): 28,50 km/gal',
    );
    expect(notifications[0].message).not.toContain('VEH-001');
    expect(notifications[0].reference_id).toBe('FUEL-001');
  });

  test('incidente: placa y nombre del conductor; sin id de asignación', async () => {
    const { notifications } = await run(ENVELOPES.incident(), { client: fullClient() });
    expect(notifications[0].subject).toBe(
      '[URGENTE] [FleetOps] Incidente grave en el vehículo ABC123',
    );
    expect(notifications[0].message).toContain(
      'reportado en el vehículo ABC123 (Renault Logan) (conductor Ana Demo)',
    );
    expect(notifications[0].message).not.toContain('ASG-001');
    expect(notifications[0].message).not.toContain('DRV-001');
  });

  test('incidente: si G9 falla, el conductor conserva el id y el aviso sale', async () => {
    const client = fullClient();
    client.getDriver.mockRejectedValue(Object.assign(new Error('boom'), { code: 'TIMEOUT' }));
    const { notifications } = await run(ENVELOPES.incident(), { client });
    expect(notifications[0].message).toContain('(conductor DRV-001)');
  });

  test('incidente: usa el nombre de driver_catalog sin llamar a G9', async () => {
    const client = fullClient();
    const context = createTestContext({ referenceClient: client });
    context.state.driverCatalog.set('DRV-001', {
      driver_id: 'DRV-001',
      full_name: 'Nombre Catálogo',
    });
    await context.useCases.processDomainEvent(ENVELOPES.incident());
    expect(client.getDriver).not.toHaveBeenCalled();
    expect(notificationsOf(context)[0].message).toContain('(conductor Nombre Catálogo)');
  });

  test('mantenimiento: placa en asunto y mensaje', async () => {
    const { notifications } = await run(ENVELOPES.maintenance(), { client: fullClient() });
    expect(notifications[0].subject).toBe('[FleetOps] Mantenimiento preventivo requerido: ABC123');
    expect(notifications[0].message).toContain(
      'Mantenimiento preventivo requerido para el vehículo ABC123 (Renault Logan).',
    );
  });

  test('mantenimiento de G3 (CloudEvents): placa en asunto y mensaje', async () => {
    const client = fullClient();
    const { notifications } = await run(ENVELOPES.maintenanceCloudEvent(), { client });
    expect(client.calls).toEqual([{ kind: 'vehicle', id: 'VEH-001' }]);
    expect(notifications).toHaveLength(2);
    expect(notifications[0].subject).toBe('[FleetOps] Mantenimiento preventivo requerido: ABC123');
    expect(notifications[0].message).toContain(
      'Mantenimiento preventivo requerido para el vehículo ABC123 (Renault Logan).',
    );
    expect(notifications[0].message).not.toContain('VEH-001');
    expect(notifications[0].reference_id).toBe('755ea1b0-9f2b-42df-94b1-c87a12345678');
  });

  test.each([
    [
      'documentExpiring',
      'Documento próximo a vencer: SOAT de ABC123',
      'del vehículo ABC123 (Renault Logan) vence',
    ],
    [
      'documentExpired',
      'Documento VENCIDO: SOAT de ABC123',
      'del vehículo ABC123 (Renault Logan) venció',
    ],
  ])('%s de vehículo muestra la placa', async (key, subject, message) => {
    const { notifications } = await run(ENVELOPES[key](), { client: fullClient() });
    expect(notifications[0].subject).toBe(`[FleetOps] ${subject}`);
    expect(notifications[0].message).toContain(message);
  });

  test.each([
    ['documentExpired', '[FleetOps] Documento VENCIDO: SOAT de Ana Demo'],
    ['documentExpiring', '[FleetOps] Documento próximo a vencer: SOAT de Ana Demo'],
  ])('%s de conductor: nombre de G9 y no consulta G7', async (key, subject) => {
    const client = fullClient();
    const { notifications } = await run(
      ENVELOPES[key]({ owner_type: 'DRIVER', owner_id: 'DRV-001' }),
      { client },
    );
    expect(client.getVehicle).not.toHaveBeenCalled();
    expect(notifications[0].subject).toBe(subject);
    expect(notifications[0].message).toContain('del conductor Ana Demo');
    expect(notifications[0].message).not.toContain('DRV-001');
  });

  test('documento de conductor sin nombre en G9 conserva el id', async () => {
    const client = createFakeReferenceClient({
      drivers: { 'DRV-001': { id: 'DRV-001', email: 'driver@example.invalid' } },
    });
    const { notifications } = await run(
      ENVELOPES.documentExpired({ owner_type: 'DRIVER', owner_id: 'DRV-001' }),
      { client },
    );
    expect(notifications[0].subject).toBe('[FleetOps] Documento VENCIDO: SOAT de DRV-001');
  });

  test('asignación interrumpida: placa actual y placa nueva por G2 + G7', async () => {
    const { notifications } = await run(ENVELOPES.assignment(), { client: fullClient() });
    expect(notifications[0].message).toBe(
      [
        'Tu asignación del vehículo ABC123 (Renault Logan) fue interrumpida por el incidente INC-001.',
        'Ya tienes un vehículo nuevo asignado.',
        'Nuevo vehículo asignado: XYZ987 (Chevrolet Spark).',
        'Ingresa a FleetOps para revisar el estado de tu vehículo.',
      ].join('\n'),
    );
  });

  test('asignación: si G2 falla se muestra new_assignment_id', async () => {
    const client = createFakeReferenceClient({
      vehicles: VEHICLES,
      assignments: { 'ASG-002': Object.assign(new Error('down'), { code: 'TIMEOUT' }) },
    });
    const { notifications } = await run(ENVELOPES.assignment(), { client });
    expect(notifications[0].message).toContain('Nueva asignación: ASG-002.');
    expect(notifications[0].message).toContain('Tu asignación del vehículo ABC123');
  });

  test('asignación sin new_assignment_id no consulta G2', async () => {
    const client = fullClient();
    await run(
      ENVELOPES.assignment({
        new_assignment_id: undefined,
        reassignment_result: 'MANUAL_REQUIRED',
      }),
      { client },
    );
    expect(client.getAssignment).not.toHaveBeenCalled();
  });

  test('G7 caído: notificación creada con UUID, sin lanzar (no va a la DLQ)', async () => {
    const client = createFakeReferenceClient({
      vehicles: { 'VEH-001': Object.assign(new Error('down'), { code: 'UPSTREAM_ERROR' }) },
    });
    const { result, notifications } = await run(ENVELOPES.fuel(), { client });
    expect(result.status).toBe('processed');
    expect(notifications[0].subject).toBe('[FleetOps] Consumo anómalo en el vehículo VEH-001');
  });

  test('un resolver que lanza no rompe el procesamiento', async () => {
    const context = createTestContext();
    const processDomainEvent = createProcessDomainEventUseCase({
      unitOfWork: context.unitOfWork,
      registry: createEventHandlerRegistry(),
      recipientDirectory: context.recipientDirectory,
      referenceResolver: { enrich: jest.fn().mockRejectedValue(new Error('boom')) },
      clock: context.clock,
      metrics: context.metrics,
      logger: context.logger,
    });
    await expect(processDomainEvent(ENVELOPES.fuel())).resolves.toMatchObject({
      status: 'processed',
    });
    expect(context.metrics.referenceEnrichmentFallback.inc).toHaveBeenCalledWith({
      reason: 'error',
    });
  });

  test('evento inválido falla antes de cualquier llamada HTTP', async () => {
    const client = fullClient();
    const context = createTestContext({ referenceClient: client });
    const envelope = ENVELOPES.fuel({ vehicle_id: '' });
    await expect(context.useCases.processDomainEvent(envelope)).rejects.toBeInstanceOf(
      InvalidDataError,
    );
    expect(client.calls).toEqual([]);
  });

  test('duplicado conocido no hace llamadas HTTP', async () => {
    const client = fullClient();
    const context = createTestContext({ referenceClient: client });
    const envelope = ENVELOPES.fuel();
    await context.useCases.processDomainEvent(envelope);
    client.calls.length = 0;
    client.getVehicle.mockClear();

    await expect(context.useCases.processDomainEvent(envelope)).resolves.toMatchObject({
      status: 'duplicate',
    });
    expect(client.calls).toEqual([]);
  });

  test('fallo en la lectura previa de duplicados no bloquea el enriquecimiento', async () => {
    const client = fullClient();
    const context = createTestContext({ referenceClient: client });
    const processDomainEvent = createProcessDomainEventUseCase({
      unitOfWork: context.unitOfWork,
      registry: createEventHandlerRegistry(),
      recipientDirectory: context.recipientDirectory,
      referenceResolver: context.referenceResolver,
      processedEventRepository: { exists: jest.fn().mockRejectedValue(new Error('down')) },
      clock: context.clock,
      logger: context.logger,
    });
    await processDomainEvent(ENVELOPES.fuel());
    expect(notificationsOf(context)[0].subject).toContain('ABC123');
  });
});

describe('correo del conductor por G9 en eventos', () => {
  test('combustible sin driver_email ni contacto resuelve por G9', async () => {
    const { context, notifications } = await run(ENVELOPES.fuel({ driver_id: 'DRV-001' }), {
      client: fullClient(),
    });
    const driverNotification = notifications.find((item) => item.recipient_role === 'DRIVER');
    expect(driverNotification).toMatchObject({
      recipient_email: 'driver@example.invalid',
      recipient_email_source: 'REMOTE_API',
    });
    expect(context.metrics.recipientEmailResolution.inc).toHaveBeenCalledWith({
      source: 'REMOTE_API',
    });
  });

  test('driver_email del evento tiene prioridad y no consulta G9', async () => {
    const client = fullClient();
    const { notifications } = await run(
      ENVELOPES.fuel({ driver_id: 'DRV-001', driver_email: 'evento@example.invalid' }),
      { client },
    );
    expect(client.getDriver).not.toHaveBeenCalled();
    expect(notifications.find((item) => item.recipient_role === 'DRIVER')).toMatchObject({
      recipient_email: 'evento@example.invalid',
      recipient_email_source: 'EVENT',
    });
  });

  test('G9 caído: el aviso del conductor queda sin correo (FAILED en despacho)', async () => {
    const client = createFakeReferenceClient({
      vehicles: VEHICLES,
      drivers: { 'DRV-001': Object.assign(new Error('down'), { code: 'TIMEOUT' }) },
    });
    const { context, notifications } = await run(ENVELOPES.fuel({ driver_id: 'DRV-001' }), {
      client,
    });
    const driverNotification = notifications.find((item) => item.recipient_role === 'DRIVER');
    expect(driverNotification.recipient_email).toBeNull();
    expect(context.metrics.recipientEmailResolution.inc).toHaveBeenCalledWith({ source: 'NONE' });

    await context.useCases.dispatchPendingNotifications();
    expect(context.state.notifications.get(driverNotification.notification_id)).toMatchObject({
      delivery_status: 'FAILED',
      failure_reason: 'RECIPIENT_NOT_CONFIGURED',
    });
  });
});
