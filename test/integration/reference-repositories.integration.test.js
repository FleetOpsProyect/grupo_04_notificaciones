const { randomUUID } = require('node:crypto');
const { config } = require('../../src/config/env');
const { createFirestoreClient } = require('../../src/adapters/out/firestore/firestore.client');
const {
  createVehicleCatalogFirestoreRepository,
} = require('../../src/adapters/out/firestore/vehicle-catalog.firestore.repository');
const {
  createDriverContactFirestoreRepository,
} = require('../../src/adapters/out/firestore/driver-contact.firestore.repository');

jest.setTimeout(60000);

const RUN = process.env.FIRESTORE_INTEGRATION === 'true';
const describeFirestore = RUN ? describe : describe.skip;

describeFirestore('repositorios de referencia contra el emulador de Firestore', () => {
  const runId = `it-ref-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const NOW = new Date('2026-12-09T15:00:00.000Z');
  let client;
  let vehicleCatalog;
  let driverContacts;
  const created = [];

  beforeAll(() => {
    client = createFirestoreClient(config);
    vehicleCatalog = createVehicleCatalogFirestoreRepository(client.db);
    driverContacts = createDriverContactFirestoreRepository(client.db);
  });

  afterAll(async () => {
    try {
      await Promise.all(
        created.map(([collection, id]) => client.db.collection(collection).doc(id).delete()),
      );
    } finally {
      await client.close();
    }
  });

  test('vehicle_catalog: upsert y lectura por id', async () => {
    const vehicleId = `${runId}-veh`;
    created.push(['vehicle_catalog', vehicleId]);

    await expect(vehicleCatalog.findById(vehicleId)).resolves.toBeNull();
    await vehicleCatalog.upsert({
      vehicle_id: vehicleId,
      plate: 'ABC123',
      brand: 'Renault',
      model: 'Logan',
      status: 'ACTIVE',
      deleted: false,
      source: 'HTTP',
      fetched_at: NOW,
      updated_at: NOW,
    });
    await expect(vehicleCatalog.findById(vehicleId)).resolves.toEqual({
      vehicle_id: vehicleId,
      plate: 'ABC123',
      brand: 'Renault',
      model: 'Logan',
      status: 'ACTIVE',
      deleted: false,
      source: 'HTTP',
      fetched_at: NOW,
      updated_at: NOW,
    });
  });

  test('driver_contacts: upsertFromDirectory crea API y respeta ADMIN', async () => {
    const apiDriver = `${runId}-drv-api`;
    const adminDriver = `${runId}-drv-admin`;
    created.push(['driver_contacts', apiDriver], ['driver_contacts', adminDriver]);

    await driverContacts.upsertFromDirectory({
      driver_id: apiDriver,
      email: 'g9@example.invalid',
      updated_at: NOW,
    });
    await expect(driverContacts.findById(apiDriver)).resolves.toMatchObject({
      email: 'g9@example.invalid',
      source: 'API',
      active: true,
    });

    await client.db.collection('driver_contacts').doc(adminDriver).set({
      driver_id: adminDriver,
      email: 'admin-cargado@example.invalid',
      active: true,
      source: 'ADMIN',
      updated_at: NOW,
      updated_by: 'admin',
    });
    await driverContacts.upsertFromDirectory({
      driver_id: adminDriver,
      email: 'g9@example.invalid',
      updated_at: NOW,
    });
    await expect(driverContacts.findById(adminDriver)).resolves.toMatchObject({
      email: 'admin-cargado@example.invalid',
      source: 'ADMIN',
    });
  });
});
