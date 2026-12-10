const { createInMemoryReferenceUnitOfWork, createInMemoryState } = require('../helpers/in-memory');
const {
  createReferenceHandlerRegistry,
} = require('../../src/application/handlers/reference/reference-handler.registry');
const {
  DRIVER_REFERENCE_EVENT_TYPES,
} = require('../../src/application/handlers/reference/driver-reference.handler');
const {
  createEventHandlerRegistry,
} = require('../../src/application/handlers/event-handler.registry');
const { IGNORED_EVENT_TYPES } = require('../../src/application/handlers/ignored-events');
const {
  createProcessReferenceEventUseCase,
} = require('../../src/application/use-cases/process-reference-event.use-case');
const { createEventRouter } = require('../../src/application/use-cases/route-event.use-case');
const { mergeEventContact } = require('../../src/application/shared/driver-contact-merge');
const { InvalidDataError } = require('../../src/domain/errors');
const { DriverContactSource } = require('../../src/domain/enums');

const NOW = new Date('2026-12-09T20:00:00.000Z');
const DRIVER_ID = 'a3c1f0d2-0000-4000-8000-000000000001';

let sequence = 0;
const nextEventId = () => {
  sequence += 1;
  return `00000000-0000-4000-9000-${String(sequence).padStart(12, '0')}`;
};

const driverEvent = ({
  eventType = 'driver_activated_event',
  occurredAt = '2026-12-08T21:50:50.953-05:00',
  data = {},
  eventId = nextEventId(),
} = {}) => ({
  event_id: eventId,
  event_type: eventType,
  occurred_at: occurredAt,
  source: 'driver',
  correlation_id: 'corr-1',
  data: {
    driver_id: DRIVER_ID,
    full_name: 'Conductor Demo',
    email: 'Driver@Example.com',
    ...data,
  },
});

const createSubject = (state = createInMemoryState()) => {
  const unitOfWork = createInMemoryReferenceUnitOfWork(state);
  const metrics = { referenceEventsProcessed: { inc: jest.fn() } };
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  const processReferenceEvent = createProcessReferenceEventUseCase({
    unitOfWork,
    registry: createReferenceHandlerRegistry(),
    clock: { now: () => new Date(NOW.getTime()) },
    metrics,
    logger,
  });
  return { state, processReferenceEvent, metrics, logger };
};

describe('handlers de referencia de G9', () => {
  const registry = createReferenceHandlerRegistry();

  test('resuelve los tres eventos de conductor', () => {
    expect(registry.types()).toEqual([
      'driver_activated_event',
      'driver_blocked_event',
      'driver_updated_event',
    ]);
    expect(registry.resolve('severe_incident_reported_event')).toBeNull();
  });

  test('los eventos de G9 siguen sin handler de notificaciones', () => {
    const notifications = createEventHandlerRegistry();
    for (const eventType of DRIVER_REFERENCE_EVENT_TYPES) {
      expect(notifications.resolve(eventType)).toBeNull();
      expect(IGNORED_EVENT_TYPES).toContain(eventType);
    }
  });

  test.each([
    ['driver_activated_event', true],
    ['driver_blocked_event', false],
    ['driver_updated_event', null],
  ])('%s implica active=%s y normaliza el correo', (eventType, active) => {
    const envelope = driverEvent({ eventType });
    const plan = registry.resolve(eventType).buildPlan(envelope);
    expect(plan).toEqual({
      kind: 'driver',
      driver_id: DRIVER_ID,
      full_name: 'Conductor Demo',
      email: 'driver@example.com',
      email_present: true,
      active,
      event_type: eventType,
      event_id: envelope.event_id,
      occurred_at: new Date(envelope.occurred_at),
    });
  });

  test('email ausente o inválido queda en null sin rechazar el evento', () => {
    const handler = registry.resolve('driver_updated_event');
    const withoutEmail = driverEvent({ data: { email: undefined } });
    delete withoutEmail.data.email;
    expect(handler.buildPlan(withoutEmail)).toMatchObject({ email: null, email_present: false });
    expect(handler.buildPlan(driverEvent({ data: { email: 'no-es-correo' } }))).toMatchObject({
      email: null,
      email_present: true,
    });
    expect(handler.buildPlan(driverEvent({ data: { email: 42 } }))).toMatchObject({
      email: null,
    });
  });

  test('driver_id o full_name faltantes son datos inválidos', () => {
    const handler = registry.resolve('driver_activated_event');
    expect(() => handler.buildPlan(driverEvent({ data: { driver_id: '' } }))).toThrow(
      InvalidDataError,
    );
    const withoutName = driverEvent();
    delete withoutName.data.full_name;
    expect(() => handler.buildPlan(withoutName)).toThrow(InvalidDataError);
  });
});

describe('mergeEventContact', () => {
  const base = { driver_id: DRIVER_ID, email: 'nuevo@example.com', updated_at: NOW };

  test('sin correo o contacto ADMIN no escribe', () => {
    expect(mergeEventContact(null, { ...base, email: null })).toBeNull();
    expect(
      mergeEventContact({ driver_id: DRIVER_ID, source: DriverContactSource.ADMIN }, base),
    ).toBeNull();
  });

  test('crea activo con source=EVENT y conserva active al actualizar', () => {
    expect(mergeEventContact(null, { ...base, updated_by: 'x' })).toEqual({
      driver_id: DRIVER_ID,
      email: 'nuevo@example.com',
      active: true,
      source: DriverContactSource.EVENT,
      updated_at: NOW,
      updated_by: 'x',
    });
    expect(
      mergeEventContact(
        { driver_id: DRIVER_ID, email: 'viejo@example.com', active: false, source: 'API' },
        base,
      ),
    ).toMatchObject({ email: 'nuevo@example.com', active: false, source: 'EVENT' });
  });
});

describe('processReferenceEvent', () => {
  test('driver_activated_event crea driver_catalog y driver_contacts sin notificaciones', async () => {
    const { state, processReferenceEvent, metrics } = createSubject();
    const envelope = driverEvent();

    const result = await processReferenceEvent(envelope, { message_id: 'm-1', queue_url: 'q' });

    expect(result).toEqual({
      status: 'processed',
      event_id: envelope.event_id,
      driver_id: DRIVER_ID,
      contact_updated: true,
    });
    expect(state.driverCatalog.get(DRIVER_ID)).toEqual({
      driver_id: DRIVER_ID,
      full_name: 'Conductor Demo',
      active: true,
      last_event_type: 'driver_activated_event',
      last_event_id: envelope.event_id,
      last_event_at: new Date(envelope.occurred_at),
      synced_at: null,
      updated_at: NOW,
    });
    expect(state.driverContacts.get(DRIVER_ID)).toEqual({
      driver_id: DRIVER_ID,
      email: 'driver@example.com',
      active: true,
      source: DriverContactSource.EVENT,
      updated_at: NOW,
      updated_by: 'driver_activated_event',
    });
    expect(state.processedEvents.get(envelope.event_id)).toMatchObject({
      event_type: 'driver_activated_event',
      source: 'driver',
      message_id: 'm-1',
      queue_url: 'q',
      processed_at: NOW,
    });
    expect(state.alerts.size).toBe(0);
    expect(state.notifications.size).toBe(0);
    expect(state.outboxEvents.size).toBe(0);
    expect(metrics.referenceEventsProcessed.inc).toHaveBeenCalledWith({
      event_type: 'driver_activated_event',
      result: 'PROCESSED',
    });
  });

  test('driver_blocked_event deja active=false sin borrar el correo', async () => {
    const { state, processReferenceEvent } = createSubject();
    await processReferenceEvent(driverEvent({ occurredAt: '2026-12-08T10:00:00Z' }));
    const blocked = driverEvent({
      eventType: 'driver_blocked_event',
      occurredAt: '2026-12-08T11:00:00Z',
      data: { email: undefined },
    });
    delete blocked.data.email;

    await processReferenceEvent(blocked);

    expect(state.driverCatalog.get(DRIVER_ID)).toMatchObject({
      active: false,
      last_event_type: 'driver_blocked_event',
    });
    expect(state.driverContacts.get(DRIVER_ID)).toMatchObject({
      email: 'driver@example.com',
      active: true,
    });
  });

  test('driver_updated_event actualiza nombre y correo y conserva el estado conocido', async () => {
    const { state, processReferenceEvent } = createSubject();
    await processReferenceEvent(
      driverEvent({ eventType: 'driver_blocked_event', occurredAt: '2026-12-08T10:00:00Z' }),
    );
    await processReferenceEvent(
      driverEvent({
        eventType: 'driver_updated_event',
        occurredAt: '2026-12-08T12:00:00Z',
        data: { full_name: 'Nombre Nuevo', email: 'nuevo@example.com' },
      }),
    );
    expect(state.driverCatalog.get(DRIVER_ID)).toMatchObject({
      full_name: 'Nombre Nuevo',
      active: false,
    });
    expect(state.driverContacts.get(DRIVER_ID).email).toBe('nuevo@example.com');
  });

  test('un evento más viejo que el último aplicado no pisa datos nuevos', async () => {
    const { state, processReferenceEvent, metrics } = createSubject();
    await processReferenceEvent(
      driverEvent({
        eventType: 'driver_updated_event',
        occurredAt: '2026-12-08T12:00:00Z',
        data: { email: 'nuevo@example.com' },
      }),
    );
    const old = driverEvent({
      eventType: 'driver_blocked_event',
      occurredAt: '2026-12-08T11:00:00Z',
      data: { email: 'viejo@example.com' },
    });

    const result = await processReferenceEvent(old);

    expect(result.status).toBe('stale');
    expect(state.driverContacts.get(DRIVER_ID).email).toBe('nuevo@example.com');
    expect(state.driverCatalog.get(DRIVER_ID).last_event_type).toBe('driver_updated_event');
    expect(state.processedEvents.has(old.event_id)).toBe(true);
    expect(metrics.referenceEventsProcessed.inc).toHaveBeenLastCalledWith({
      event_type: 'driver_blocked_event',
      result: 'STALE',
    });
  });

  test('un evento duplicado no vuelve a escribir', async () => {
    const { state, processReferenceEvent } = createSubject();
    const envelope = driverEvent();
    await processReferenceEvent(envelope);
    state.driverContacts.set(DRIVER_ID, {
      ...state.driverContacts.get(DRIVER_ID),
      email: 'cambiado@example.com',
    });

    const result = await processReferenceEvent(envelope);

    expect(result).toEqual({ status: 'duplicate', event_id: envelope.event_id });
    expect(state.driverContacts.get(DRIVER_ID).email).toBe('cambiado@example.com');
  });

  test('un contacto ADMIN no se sobrescribe, pero el catálogo sí se actualiza', async () => {
    const state = createInMemoryState();
    state.driverContacts.set(DRIVER_ID, {
      driver_id: DRIVER_ID,
      email: 'admin-set@example.com',
      active: true,
      source: DriverContactSource.ADMIN,
      updated_at: NOW,
      updated_by: 'consola',
    });
    const { processReferenceEvent } = createSubject(state);

    const result = await processReferenceEvent(driverEvent());

    expect(result.contact_updated).toBe(false);
    expect(state.driverContacts.get(DRIVER_ID).email).toBe('admin-set@example.com');
    expect(state.driverCatalog.has(DRIVER_ID)).toBe(true);
  });

  test('un contacto desactivado conserva active=false al recibir un correo nuevo', async () => {
    const state = createInMemoryState();
    state.driverContacts.set(DRIVER_ID, {
      driver_id: DRIVER_ID,
      email: 'viejo@example.com',
      active: false,
      source: DriverContactSource.API,
      updated_at: NOW,
      updated_by: 'reference-api',
    });
    const { processReferenceEvent } = createSubject(state);

    await processReferenceEvent(driverEvent());

    expect(state.driverContacts.get(DRIVER_ID)).toMatchObject({
      email: 'driver@example.com',
      active: false,
      source: DriverContactSource.EVENT,
    });
  });

  test('correo inválido se registra como advertencia y no crea contacto', async () => {
    const { state, processReferenceEvent, logger } = createSubject();
    await processReferenceEvent(driverEvent({ data: { email: 'invalido' } }));
    expect(state.driverContacts.has(DRIVER_ID)).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ driver_id: DRIVER_ID }),
      expect.stringContaining('correo inválido'),
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('invalido@');
  });

  test('datos inválidos lanzan InvalidDataError antes de tocar Firestore', async () => {
    const { state, processReferenceEvent } = createSubject();
    await expect(
      processReferenceEvent(driverEvent({ data: { driver_id: undefined } })),
    ).rejects.toBeInstanceOf(InvalidDataError);
    expect(state.processedEvents.size).toBe(0);
  });

  test('un fallo dentro de la transacción revierte y se propaga', async () => {
    const state = createInMemoryState();
    const unitOfWork = createInMemoryReferenceUnitOfWork(state);
    const failing = {
      ...unitOfWork,
      run: (work) =>
        unitOfWork.run(async (transaction) => {
          await work(transaction);
          throw Object.assign(new Error('firestore caído'), { transient: true });
        }),
    };
    const processReferenceEvent = createProcessReferenceEventUseCase({
      unitOfWork: failing,
      registry: createReferenceHandlerRegistry(),
      clock: { now: () => NOW },
    });
    await expect(processReferenceEvent(driverEvent())).rejects.toThrow('firestore caído');
    expect(state.driverCatalog.size).toBe(0);
    expect(state.driverContacts.size).toBe(0);
    expect(state.processedEvents.size).toBe(0);
  });

  test('evento sin handler de referencia se ignora', async () => {
    const { processReferenceEvent } = createSubject();
    await expect(
      processReferenceEvent(driverEvent({ eventType: 'vehicle_created_event' })),
    ).resolves.toEqual({ status: 'ignored', reason: 'unsupported_event_type' });
  });
});

describe('createEventRouter', () => {
  const processDomainEvent = jest.fn(async () => ({ status: 'processed-domain' }));
  const processReferenceEvent = jest.fn(async () => ({ status: 'processed-reference' }));

  beforeEach(() => {
    processDomainEvent.mockClear();
    processReferenceEvent.mockClear();
  });

  test('sin flujo de referencia devuelve processDomainEvent tal cual', () => {
    expect(createEventRouter({ processDomainEvent })).toBe(processDomainEvent);
  });

  test('con flujo de referencia envía G9 a referencia y el resto a notificaciones', async () => {
    const route = createEventRouter({
      processDomainEvent,
      processReferenceEvent,
      referenceRegistry: createReferenceHandlerRegistry(),
    });
    const context = { message_id: 'm-1' };

    await expect(route(driverEvent(), context)).resolves.toEqual({
      status: 'processed-reference',
    });
    await expect(
      route({ ...driverEvent(), event_type: 'severe_incident_reported_event' }, context),
    ).resolves.toEqual({ status: 'processed-domain' });
    expect(processReferenceEvent).toHaveBeenCalledTimes(1);
    expect(processReferenceEvent).toHaveBeenCalledWith(expect.any(Object), context);
    expect(processDomainEvent).toHaveBeenCalledTimes(1);
  });
});
