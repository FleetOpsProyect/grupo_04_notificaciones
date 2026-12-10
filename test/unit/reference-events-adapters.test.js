const { Timestamp } = require('firebase-admin/firestore');
const {
  createDriverCatalogFirestoreRepository,
} = require('../../src/adapters/out/firestore/driver-catalog.firestore.repository');
const {
  createDriverContactFirestoreRepository,
} = require('../../src/adapters/out/firestore/driver-contact.firestore.repository');
const {
  createReferenceFirestoreUnitOfWork,
} = require('../../src/adapters/out/firestore/reference.unit-of-work');
const { createReferenceDataClient } = require('../../src/adapters/out/http/reference-data.client');
const { loadConfig } = require('../../src/config/env.schema');
const { createMetrics } = require('../../src/observability/metrics');
const { ServiceUnavailableError } = require('../../src/domain/errors');

const NOW = new Date('2026-12-09T20:00:00.000Z');

// Firestore falso con una sola colección por nombre y transacción de lectura/escritura.
const createFakeDb = () => {
  const collections = new Map();
  const store = (name) => {
    if (!collections.has(name)) {
      collections.set(name, new Map());
    }
    return collections.get(name);
  };
  const snapshot = (name, id) => {
    const data = store(name).get(id);
    return data === undefined ? { exists: false, id } : { exists: true, id, data: () => data };
  };
  const db = {
    collection: jest.fn((name) => ({
      doc: (id) => ({
        name,
        id,
        get: jest.fn(async () => snapshot(name, id)),
        set: jest.fn(async (document) => store(name).set(id, document)),
      }),
    })),
    runTransaction: jest.fn(async (work) =>
      work({
        get: jest.fn(async (reference) => snapshot(reference.name, reference.id)),
        set: jest.fn((reference, document) => store(reference.name).set(reference.id, document)),
      }),
    ),
  };
  return { db, store };
};

describe('DriverCatalogFirestoreRepository', () => {
  test('guarda y lee por id sin correo ni datos sensibles', async () => {
    const { db, store } = createFakeDb();
    const repository = createDriverCatalogFirestoreRepository(db);

    await expect(repository.findById('driver-1')).resolves.toBeNull();
    await repository.save({
      driver_id: 'driver-1',
      full_name: 'Conductor Demo',
      active: false,
      last_event_type: 'driver_blocked_event',
      last_event_id: 'evt-1',
      last_event_at: NOW,
      synced_at: null,
      updated_at: NOW,
      email: 'no-debe@guardarse.com',
    });

    const document = store('driver_catalog').get('driver-1');
    expect(document).not.toHaveProperty('email');
    expect(document.last_event_at).toBeInstanceOf(Timestamp);
    await expect(repository.findById('driver-1')).resolves.toEqual({
      driver_id: 'driver-1',
      full_name: 'Conductor Demo',
      active: false,
      last_event_type: 'driver_blocked_event',
      last_event_id: 'evt-1',
      last_event_at: NOW,
      synced_at: null,
      updated_at: NOW,
    });
  });

  test('active desconocido se guarda como null', async () => {
    const { db } = createFakeDb();
    const repository = createDriverCatalogFirestoreRepository(db);
    await repository.save({ driver_id: 'driver-2', full_name: 'X', active: null });
    await expect(repository.findById('driver-2')).resolves.toMatchObject({ active: null });
  });

  test('fuera de transacción traduce los errores de Firestore', async () => {
    const failing = {
      collection: () => ({
        doc: () => ({
          get: jest.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 14 })),
        }),
      }),
    };
    await expect(
      createDriverCatalogFirestoreRepository(failing).findById('driver-1'),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
  });
});

describe('ReferenceFirestoreUnitOfWork', () => {
  test('lee y escribe processed_events, driver_catalog y driver_contacts en la transacción', async () => {
    const { db, store } = createFakeDb();
    const unitOfWork = createReferenceFirestoreUnitOfWork(db);

    await unitOfWork.run(async (transaction) => {
      expect(await transaction.processedEvents.exists('evt-1')).toBe(false);
      expect(await transaction.driverContacts.findById('driver-1')).toBeNull();
      await transaction.driverCatalog.save({ driver_id: 'driver-1', full_name: 'Demo' });
      await transaction.driverContacts.save({
        driver_id: 'driver-1',
        email: 'driver@example.com',
        active: true,
        source: 'EVENT',
        updated_at: NOW,
        updated_by: 'driver_activated_event',
      });
      await transaction.processedEvents.create({
        event_id: 'evt-1',
        event_type: 'driver_activated_event',
        source: 'driver',
        occurred_at: NOW,
        processed_at: NOW,
        expires_at: NOW,
      });
    });

    expect(db.runTransaction).toHaveBeenCalledTimes(1);
    expect(store('driver_catalog').has('driver-1')).toBe(true);
    expect(store('driver_contacts').get('driver-1')).toMatchObject({ source: 'EVENT' });
    expect(store('processed_events').has('evt-1')).toBe(true);
  });

  test('traduce el error de la transacción a un error de dominio', async () => {
    const db = {
      runTransaction: jest.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 14 })),
    };
    await expect(createReferenceFirestoreUnitOfWork(db).run(async () => {})).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
  });

  test('driver_contacts.save fuera de transacción escribe directo', async () => {
    const { db, store } = createFakeDb();
    await createDriverContactFirestoreRepository(db).save({
      driver_id: 'driver-9',
      email: 'driver@example.com',
      active: true,
      source: 'EVENT',
      updated_at: NOW,
      updated_by: 'x',
    });
    expect(store('driver_contacts').has('driver-9')).toBe(true);
  });
});

describe('reference data client: listDrivers', () => {
  const jsonResponse = (status, body = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    body: { cancel: jest.fn(async () => {}) },
  });

  test('GET /drivers paginado proyecta sin phone ni document_number', async () => {
    const fetchImpl = jest.fn(async () =>
      jsonResponse(200, {
        content: [
          {
            id: 'driver-1',
            full_name: 'Conductor Demo',
            document_number: '0000000000',
            email: 'driver@example.com',
            phone: '0000000000',
            status: 'ACTIVE',
          },
          { full_name: 'sin id' },
        ],
        page: 0,
        size: 100,
        total: 14,
      }),
    );
    const client = createReferenceDataClient({
      apiGatewayUrl: 'https://gateway.example.invalid/prod',
      tokenProvider: { getToken: async () => 'token', invalidate: jest.fn() },
      fetchImpl,
    });

    const result = await client.listDrivers({ page: 0, size: 100 });

    expect(fetchImpl.mock.calls[0][0]).toBe(
      'https://gateway.example.invalid/prod/drivers?page=0&size=100',
    );
    expect(result).toEqual({
      items: [
        {
          id: 'driver-1',
          full_name: 'Conductor Demo',
          email: 'driver@example.com',
          status: 'ACTIVE',
        },
      ],
      page: 0,
      size: 100,
      total: 14,
    });
    for (const breaker of client.breakers.values()) {
      breaker.shutdown();
    }
  });

  test('cuerpo inesperado devuelve una página vacía', async () => {
    const client = createReferenceDataClient({
      apiGatewayUrl: 'https://gateway.example.invalid',
      tokenProvider: { getToken: async () => 'token', invalidate: jest.fn() },
      fetchImpl: jest.fn(async () => jsonResponse(200, { page: 'x' })),
    });
    await expect(client.listDrivers()).resolves.toEqual({
      items: [],
      page: null,
      size: null,
      total: null,
    });
    for (const breaker of client.breakers.values()) {
      breaker.shutdown();
    }
  });
});

describe('configuración y métricas de eventos de referencia', () => {
  test('REFERENCE_EVENTS_ENABLED apagado por defecto y sin exigir credenciales M2M', () => {
    expect(loadConfig({}).referenceEvents).toEqual({ enabled: false });
    expect(loadConfig({ REFERENCE_EVENTS_ENABLED: 'true' }).referenceEvents).toEqual({
      enabled: true,
    });
  });

  test('expone reference_events_processed_total', async () => {
    const metrics = createMetrics();
    metrics.referenceEventsProcessed.inc({
      event_type: 'driver_activated_event',
      result: 'PROCESSED',
    });
    const output = await metrics.render();
    expect(output).toContain(
      'reference_events_processed_total{event_type="driver_activated_event",result="PROCESSED"} 1',
    );
  });
});
