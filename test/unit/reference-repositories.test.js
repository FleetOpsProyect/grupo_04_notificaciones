const { Timestamp } = require('firebase-admin/firestore');
const {
  createVehicleCatalogFirestoreRepository,
} = require('../../src/adapters/out/firestore/vehicle-catalog.firestore.repository');
const {
  createDriverContactFirestoreRepository,
} = require('../../src/adapters/out/firestore/driver-contact.firestore.repository');
const {
  createFirestoreRecipientDirectory,
} = require('../../src/adapters/out/firestore/firestore-recipient.directory');
const {
  driverContactToDocument,
} = require('../../src/adapters/out/firestore/mappers/driver-contact.mapper');
const { ServiceUnavailableError } = require('../../src/domain/errors');

const NOW = new Date('2026-12-09T15:00:00.000Z');

const createTransactionDb = (initialEntries = []) => {
  const state = new Map(initialEntries);
  const collection = { doc: jest.fn((id) => ({ id })) };
  const transaction = {
    get: jest.fn(async (reference) => {
      const data = state.get(reference.id);
      if (data === undefined) {
        return { exists: false, id: reference.id };
      }
      return { exists: true, id: reference.id, data: () => data };
    }),
    set: jest.fn((reference, document) => {
      state.set(reference.id, document);
    }),
  };
  const db = {
    collection: jest.fn(() => collection),
    runTransaction: jest.fn(async (work) => work(transaction)),
  };
  return { db, state, transaction };
};

describe('VehicleCatalogFirestoreRepository', () => {
  const createDb = (snapshot) => {
    const get = jest.fn().mockResolvedValue(snapshot);
    const set = jest.fn().mockResolvedValue();
    const doc = jest.fn(() => ({ get, set }));
    return { db: { collection: jest.fn(() => ({ doc })) }, doc, get, set };
  };

  test('lee por id y mapea fechas', async () => {
    const { db, doc } = createDb({
      exists: true,
      id: 'VEH-001',
      data: () => ({
        vehicle_id: 'VEH-001',
        plate: 'ABC123',
        brand: 'Renault',
        model: 'Logan',
        status: 'ACTIVE',
        deleted: false,
        source: 'HTTP',
        fetched_at: Timestamp.fromDate(NOW),
        updated_at: Timestamp.fromDate(NOW),
      }),
    });
    const repository = createVehicleCatalogFirestoreRepository(db);
    await expect(repository.findById('VEH-001')).resolves.toEqual({
      vehicle_id: 'VEH-001',
      plate: 'ABC123',
      brand: 'Renault',
      model: 'Logan',
      status: 'ACTIVE',
      deleted: false,
      source: 'HTTP',
      fetched_at: NOW,
      updated_at: NOW,
    });
    expect(db.collection).toHaveBeenCalledWith('vehicle_catalog');
    expect(doc).toHaveBeenCalledWith('VEH-001');
  });

  test('inexistente devuelve null y campos vacíos se normalizan', async () => {
    const missing = createVehicleCatalogFirestoreRepository(createDb({ exists: false }).db);
    await expect(missing.findById('VEH-X')).resolves.toBeNull();

    const partial = createVehicleCatalogFirestoreRepository(
      createDb({ exists: true, id: 'VEH-2', data: () => ({ plate: '' }) }).db,
    );
    await expect(partial.findById('VEH-2')).resolves.toMatchObject({
      vehicle_id: 'VEH-2',
      plate: null,
      fetched_at: null,
    });
  });

  test('upsert guarda timestamps', async () => {
    const { db, set } = createDb(null);
    const repository = createVehicleCatalogFirestoreRepository(db);
    await repository.upsert({
      vehicle_id: 'VEH-001',
      plate: 'ABC123',
      brand: 'Renault',
      model: 'Logan',
      status: 'ACTIVE',
      deleted: false,
      fetched_at: NOW,
      updated_at: NOW,
    });
    const document = set.mock.calls[0][0];
    expect(document).toMatchObject({ vehicle_id: 'VEH-001', plate: 'ABC123', source: 'HTTP' });
    expect(document.fetched_at.toDate()).toEqual(NOW);
  });

  test('fallo de Firestore se traduce a ServiceUnavailableError', async () => {
    const { db, get } = createDb(null);
    get.mockRejectedValue(Object.assign(new Error('unavailable'), { code: 14 }));
    const repository = createVehicleCatalogFirestoreRepository(db);
    await expect(repository.findById('VEH-001')).rejects.toBeInstanceOf(ServiceUnavailableError);
  });
});

describe('DriverContactFirestoreRepository.upsertFromDirectory', () => {
  const existing = (overrides) =>
    driverContactToDocument({
      driver_id: 'DRV-1',
      email: 'viejo@example.invalid',
      active: true,
      source: 'EVENT',
      updated_at: NOW,
      updated_by: 'fuel_anomaly_detected_event',
      ...overrides,
    });

  test('crea con source=API y active=true', async () => {
    const { db, state } = createTransactionDb();
    const repository = createDriverContactFirestoreRepository(db);
    await expect(
      repository.upsertFromDirectory({
        driver_id: 'DRV-1',
        email: 'g9@example.invalid',
        updated_at: NOW,
      }),
    ).resolves.toMatchObject({ source: 'API', active: true, updated_by: 'reference-api' });
    expect(state.get('DRV-1')).toMatchObject({ email: 'g9@example.invalid', source: 'API' });
  });

  test('actualiza EVENT/API a source=API', async () => {
    const { db, state } = createTransactionDb([['DRV-1', existing({ source: 'EVENT' })]]);
    const repository = createDriverContactFirestoreRepository(db);
    await repository.upsertFromDirectory({
      driver_id: 'DRV-1',
      email: 'nuevo@example.invalid',
      updated_at: NOW,
      updated_by: 'reference-api',
    });
    expect(state.get('DRV-1')).toMatchObject({ email: 'nuevo@example.invalid', source: 'API' });
  });

  test.each([
    ['ADMIN activo', { source: 'ADMIN' }],
    ['contacto desactivado', { source: 'EVENT', active: false }],
  ])('no sobrescribe %s', async (_label, overrides) => {
    const { db, state, transaction } = createTransactionDb([['DRV-1', existing(overrides)]]);
    const repository = createDriverContactFirestoreRepository(db);
    await repository.upsertFromDirectory({
      driver_id: 'DRV-1',
      email: 'g9@example.invalid',
      updated_at: NOW,
    });
    expect(transaction.set).not.toHaveBeenCalled();
    expect(state.get('DRV-1').email).toBe('viejo@example.invalid');
  });

  test('sin driver_id o correo no escribe', async () => {
    const { db } = createTransactionDb();
    const repository = createDriverContactFirestoreRepository(db);
    await expect(repository.upsertFromDirectory({ driver_id: 'DRV-1' })).resolves.toBeNull();
    expect(db.runTransaction).not.toHaveBeenCalled();
  });
});

describe('FirestoreRecipientDirectory.resolveDriverContact', () => {
  const directoryWith = (findById) =>
    createFirestoreRecipientDirectory({
      notificationRecipientRepository: { findByRole: jest.fn() },
      driverContactRepository: { findById },
      logger: { warn: jest.fn() },
    });

  test.each([
    ['sin id', undefined, null, { status: 'missing' }],
    ['inexistente', 'DRV-1', null, { status: 'missing' }],
    [
      'inactivo',
      'DRV-1',
      { active: false, email: 'x@example.invalid', source: 'ADMIN' },
      { status: 'inactive', email: null },
    ],
    [
      'sin correo',
      'DRV-1',
      { active: true, email: null, source: 'EVENT' },
      { status: 'missing', email: null },
    ],
    [
      'encontrado',
      'DRV-1',
      { active: true, email: 'c@example.invalid', source: 'API', updated_at: NOW },
      { status: 'found', email: 'c@example.invalid', source: 'API', updated_at: NOW },
    ],
  ])('%s', async (_label, driverId, contact, expected) => {
    const directory = directoryWith(jest.fn().mockResolvedValue(contact));
    await expect(directory.resolveDriverContact(driverId)).resolves.toMatchObject(expected);
  });

  test('fallo de Firestore → unknown', async () => {
    const directory = directoryWith(jest.fn().mockRejectedValue(new Error('down')));
    await expect(directory.resolveDriverContact('DRV-1')).resolves.toMatchObject({
      status: 'unknown',
    });
  });
});
