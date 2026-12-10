const { randomUUID } = require('node:crypto');
const { config } = require('../../src/config/env');
const { createFirestoreClient } = require('../../src/adapters/out/firestore/firestore.client');
const {
  createReferenceFirestoreUnitOfWork,
} = require('../../src/adapters/out/firestore/reference.unit-of-work');
const {
  createReferenceHandlerRegistry,
} = require('../../src/application/handlers/reference/reference-handler.registry');
const {
  createProcessReferenceEventUseCase,
} = require('../../src/application/use-cases/process-reference-event.use-case');

jest.setTimeout(60000);

const RUN = process.env.FIRESTORE_INTEGRATION === 'true';
const describeFirestore = RUN ? describe : describe.skip;

describeFirestore('eventos de referencia de G9 contra el emulador de Firestore', () => {
  const runId = `it-g9-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const NOW = new Date('2026-12-09T20:00:00.000Z');
  let client;
  let processReferenceEvent;
  const created = [];

  const event = (eventType, occurredAt, data = {}) => {
    const eventId = randomUUID();
    created.push(['processed_events', eventId]);
    return {
      event_id: eventId,
      event_type: eventType,
      occurred_at: occurredAt,
      source: 'driver',
      correlation_id: runId,
      data: { driver_id: `${runId}-driver`, full_name: 'Conductor IT', ...data },
    };
  };

  beforeAll(() => {
    client = createFirestoreClient(config);
    processReferenceEvent = createProcessReferenceEventUseCase({
      unitOfWork: createReferenceFirestoreUnitOfWork(client.db),
      registry: createReferenceHandlerRegistry(),
      clock: { now: () => NOW },
    });
    created.push(['driver_catalog', `${runId}-driver`], ['driver_contacts', `${runId}-driver`]);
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

  test('activado, bloqueado, viejo y duplicado en transacciones reales', async () => {
    const driverId = `${runId}-driver`;
    const activated = event('driver_activated_event', '2026-12-08T10:00:00Z', {
      email: 'it-driver@example.invalid',
    });
    await expect(processReferenceEvent(activated)).resolves.toMatchObject({
      status: 'processed',
      contact_updated: true,
    });

    await processReferenceEvent(event('driver_blocked_event', '2026-12-08T11:00:00Z'));
    const stale = event('driver_updated_event', '2026-12-08T09:00:00Z', {
      email: 'viejo@example.invalid',
    });
    await expect(processReferenceEvent(stale)).resolves.toMatchObject({ status: 'stale' });
    await expect(processReferenceEvent(activated)).resolves.toMatchObject({
      status: 'duplicate',
    });

    const catalog = (await client.db.collection('driver_catalog').doc(driverId).get()).data();
    expect(catalog).toMatchObject({
      full_name: 'Conductor IT',
      active: false,
      last_event_type: 'driver_blocked_event',
    });
    const contact = (await client.db.collection('driver_contacts').doc(driverId).get()).data();
    expect(contact).toMatchObject({
      email: 'it-driver@example.invalid',
      active: true,
      source: 'EVENT',
    });
  });
});
