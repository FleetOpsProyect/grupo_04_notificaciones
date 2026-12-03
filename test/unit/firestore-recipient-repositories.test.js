const {
  createNotificationRecipientFirestoreRepository,
} = require('../../src/adapters/out/firestore/notification-recipient.firestore.repository');
const {
  createDriverContactFirestoreRepository,
} = require('../../src/adapters/out/firestore/driver-contact.firestore.repository');
const {
  driverContactToDocument,
} = require('../../src/adapters/out/firestore/mappers/driver-contact.mapper');
const { ServiceUnavailableError } = require('../../src/domain/errors');
const { RecipientRole } = require('../../src/domain/enums');

const NOW = new Date('2026-11-26T12:00:00.000Z');

const createDocumentDb = (snapshot) => {
  const get = jest.fn().mockResolvedValue(snapshot);
  const doc = jest.fn(() => ({ get }));
  return { db: { collection: jest.fn(() => ({ doc })) }, doc, get };
};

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

describe('NotificationRecipientFirestoreRepository', () => {
  test('busca el documento por rol y lo mapea', async () => {
    const { db, doc } = createDocumentDb({
      exists: true,
      id: RecipientRole.FLEET_ADMINISTRATOR,
      data: () => ({
        role: RecipientRole.FLEET_ADMINISTRATOR,
        email: 'admin@example.com',
        active: true,
        updated_at: NOW,
        updated_by: 'admin@example.com',
      }),
    });
    const repository = createNotificationRecipientFirestoreRepository(db);

    await expect(repository.findByRole(RecipientRole.FLEET_ADMINISTRATOR)).resolves.toEqual({
      role: RecipientRole.FLEET_ADMINISTRATOR,
      email: 'admin@example.com',
      active: true,
      updated_at: NOW,
      updated_by: 'admin@example.com',
    });
    expect(doc).toHaveBeenCalledWith(RecipientRole.FLEET_ADMINISTRATOR);
  });

  test('retorna null si el rol no existe', async () => {
    const { db } = createDocumentDb({ exists: false });
    const repository = createNotificationRecipientFirestoreRepository(db);

    await expect(repository.findByRole(RecipientRole.MANAGEMENT)).resolves.toBeNull();
  });

  test('envuelve errores de Firestore en ServiceUnavailableError', async () => {
    const db = {
      collection: jest.fn(() => ({
        doc: jest.fn(() => ({ get: jest.fn().mockRejectedValue(new Error('firestore caído')) })),
      })),
    };
    const repository = createNotificationRecipientFirestoreRepository(db);

    await expect(repository.findByRole(RecipientRole.MANAGEMENT)).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
  });
});

describe('DriverContactFirestoreRepository', () => {
  test('busca un conductor por id', async () => {
    const { db, doc } = createDocumentDb({
      exists: true,
      id: 'drv-1',
      data: () => ({
        driver_id: 'drv-1',
        email: 'conductor@example.com',
        active: true,
        source: 'EVENT',
        updated_at: NOW,
        updated_by: 'document_expiring_soon_event',
      }),
    });
    const repository = createDriverContactFirestoreRepository(db);

    await expect(repository.findById('drv-1')).resolves.toEqual({
      driver_id: 'drv-1',
      email: 'conductor@example.com',
      active: true,
      source: 'EVENT',
      updated_at: NOW,
      updated_by: 'document_expiring_soon_event',
    });
    expect(doc).toHaveBeenCalledWith('drv-1');
  });

  test('crea un contacto nuevo con source EVENT', async () => {
    const { db, state } = createTransactionDb();
    const repository = createDriverContactFirestoreRepository(db);

    const result = await repository.upsertFromEvent({
      driver_id: 'drv-1',
      email: 'conductor@example.com',
      event_type: 'document_expiring_soon_event',
      updated_at: NOW,
    });

    expect(result).toEqual({
      driver_id: 'drv-1',
      email: 'conductor@example.com',
      active: true,
      source: 'EVENT',
      updated_at: NOW,
      updated_by: 'document_expiring_soon_event',
    });
    expect(state.get('drv-1')).toMatchObject({
      driver_id: 'drv-1',
      email: 'conductor@example.com',
      active: true,
      source: 'EVENT',
      updated_by: 'document_expiring_soon_event',
    });
  });

  test('no sobrescribe un contacto con source ADMIN', async () => {
    const adminDocument = driverContactToDocument({
      driver_id: 'drv-1',
      email: 'admin@example.com',
      active: true,
      source: 'ADMIN',
      updated_at: NOW,
      updated_by: 'admin@example.com',
    });
    const { db, state, transaction } = createTransactionDb([['drv-1', adminDocument]]);
    const repository = createDriverContactFirestoreRepository(db);

    const result = await repository.upsertFromEvent({
      driver_id: 'drv-1',
      email: 'evento@example.com',
      event_type: 'fuel_anomaly_detected_event',
      updated_at: new Date('2026-11-27T12:00:00.000Z'),
    });

    expect(result.email).toBe('admin@example.com');
    expect(result.source).toBe('ADMIN');
    expect(state.get('drv-1').email).toBe('admin@example.com');
    expect(state.get('drv-1').source).toBe('ADMIN');
    expect(transaction.set).not.toHaveBeenCalled();
  });

  test('actualiza un contacto con source EVENT', async () => {
    const eventDocument = driverContactToDocument({
      driver_id: 'drv-1',
      email: 'anterior@example.com',
      active: true,
      source: 'EVENT',
      updated_at: NOW,
      updated_by: 'document_expired_event',
    });
    const { db, state } = createTransactionDb([['drv-1', eventDocument]]);
    const repository = createDriverContactFirestoreRepository(db);

    const result = await repository.upsertFromEvent({
      driver_id: 'drv-1',
      email: 'nuevo@example.com',
      event_type: 'fuel_anomaly_detected_event',
      updated_at: new Date('2026-11-27T12:00:00.000Z'),
    });

    expect(result.email).toBe('nuevo@example.com');
    expect(result.source).toBe('EVENT');
    expect(state.get('drv-1').email).toBe('nuevo@example.com');
    expect(state.get('drv-1').updated_by).toBe('fuel_anomaly_detected_event');
  });

  test('conserva active=false al actualizar un contacto EVENT', async () => {
    const eventDocument = driverContactToDocument({
      driver_id: 'drv-1',
      email: 'anterior@example.com',
      active: false,
      source: 'EVENT',
      updated_at: NOW,
      updated_by: 'document_expired_event',
    });
    const { db, state } = createTransactionDb([['drv-1', eventDocument]]);
    const repository = createDriverContactFirestoreRepository(db);

    await repository.upsertFromEvent({
      driver_id: 'drv-1',
      email: 'nuevo@example.com',
      event_type: 'fuel_anomaly_detected_event',
      updated_at: NOW,
    });

    expect(state.get('drv-1').active).toBe(false);
  });

  test('envuelve errores de Firestore al hacer upsert', async () => {
    const db = {
      collection: jest.fn(() => ({ doc: jest.fn((id) => ({ id })) })),
      runTransaction: jest.fn().mockRejectedValue(new Error('firestore caído')),
    };
    const repository = createDriverContactFirestoreRepository(db);

    await expect(
      repository.upsertFromEvent({
        driver_id: 'drv-1',
        email: 'conductor@example.com',
        event_type: 'fuel_anomaly_detected_event',
        updated_at: NOW,
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
  });
});
