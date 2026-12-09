const {
  createRemoteRecipientDirectory,
} = require('../../src/adapters/out/directory/remote-recipient.directory');
const {
  createFirestoreRecipientDirectory,
} = require('../../src/adapters/out/firestore/firestore-recipient.directory');
const { createInMemoryRepositories, createInMemoryState } = require('../helpers/in-memory');
const {
  createFakeReferenceClient,
  createSilentLogger,
  createTestMetrics,
} = require('../helpers/test-context');

const NOW = Date.parse('2026-12-09T15:00:00.000Z');
const MINUTE = 60 * 1000;

const createClock = () => {
  let now = NOW;
  return {
    now: () => new Date(now),
    advance: (ms) => {
      now += ms;
    },
  };
};

const flush = () => new Promise((resolve) => setImmediate(resolve));

const contact = (overrides = {}) => ({
  driver_id: 'DRV-1',
  email: 'guardado@example.invalid',
  active: true,
  source: 'EVENT',
  updated_at: new Date(NOW - MINUTE),
  updated_by: 'fuel_anomaly_detected_event',
  ...overrides,
});

const setup = ({ contacts = [], drivers = {}, driverContactRepository } = {}) => {
  const clock = createClock();
  const state = createInMemoryState();
  for (const item of contacts) {
    state.driverContacts.set(item.driver_id, item);
  }
  const repositories = createInMemoryRepositories(state);
  const logger = createSilentLogger();
  const metrics = createTestMetrics();
  const localDirectory = createFirestoreRecipientDirectory({
    notificationRecipientRepository: repositories.notificationRecipients,
    driverContactRepository: repositories.driverContacts,
    fallbackRecipients: { FLEET_ADMINISTRATOR: 'admin@example.invalid' },
    clock,
    logger,
    ttlMs: 0,
  });
  const client = createFakeReferenceClient({ drivers });
  const directory = createRemoteRecipientDirectory({
    localDirectory,
    referenceClient: client,
    driverContactRepository: driverContactRepository ?? repositories.driverContacts,
    clock,
    metrics,
    logger,
    driverCacheTtlMs: 15 * MINUTE,
    negativeCacheTtlMs: MINUTE,
  });
  return { directory, client, state, clock, metrics, logger };
};

const driver = (driverId = 'DRV-1') => ({ recipient_user_id: driverId, recipient_email: null });

describe('directorio remoto de conductores (G9)', () => {
  test('roles fijos y correos presentes van al directorio local sin G9', async () => {
    const { directory, client } = setup();
    await expect(directory.resolveWithSource('FLEET_ADMINISTRATOR', {})).resolves.toEqual({
      email: 'admin@example.invalid',
      source: 'ENV_FALLBACK',
    });
    await expect(
      directory.resolveWithSource('DRIVER', {
        recipient_user_id: 'DRV-1',
        recipient_email: 'evento@example.invalid',
      }),
    ).resolves.toEqual({ email: 'evento@example.invalid', source: null });
    expect(client.calls).toEqual([]);
  });

  test('contacto existente gana sobre G9', async () => {
    const { directory, client } = setup({ contacts: [contact()] });
    await expect(directory.resolveWithSource('DRIVER', driver())).resolves.toEqual({
      email: 'guardado@example.invalid',
      source: 'FIRESTORE_DRIVER',
    });
    expect(client.getDriver).not.toHaveBeenCalled();
  });

  test('sin contacto consulta G9, normaliza y guarda con source=API', async () => {
    const { directory, state } = setup({
      drivers: { 'DRV-1': { id: 'DRV-1', email: ' Conductor@Example.INVALID ', status: 'ACTIVE' } },
    });
    await expect(directory.resolveWithSource('DRIVER', driver())).resolves.toEqual({
      email: 'conductor@example.invalid',
      source: 'REMOTE_API',
    });
    await flush();
    expect(state.driverContacts.get('DRV-1')).toMatchObject({
      email: 'conductor@example.invalid',
      source: 'API',
      active: true,
    });
  });

  test('contacto desactivado por un admin se respeta: no consulta G9', async () => {
    const { directory, client } = setup({
      contacts: [contact({ active: false, source: 'ADMIN' })],
      drivers: { 'DRV-1': { id: 'DRV-1', email: 'g9@example.invalid' } },
    });
    await expect(directory.resolve('DRIVER', driver())).resolves.toBeNull();
    expect(client.getDriver).not.toHaveBeenCalled();
  });

  test('contacto sin correo usable cuenta como inexistente', async () => {
    const { directory } = setup({
      contacts: [contact({ email: '' })],
      drivers: { 'DRV-1': { id: 'DRV-1', email: 'g9@example.invalid' } },
    });
    await expect(directory.resolve('DRIVER', driver())).resolves.toBe('g9@example.invalid');
  });

  test('contacto API vencido se refresca desde G9', async () => {
    const { directory, client } = setup({
      contacts: [contact({ source: 'API', updated_at: new Date(NOW - 20 * MINUTE) })],
      drivers: { 'DRV-1': { id: 'DRV-1', email: 'nuevo@example.invalid' } },
    });
    await expect(directory.resolveWithSource('DRIVER', driver())).resolves.toEqual({
      email: 'nuevo@example.invalid',
      source: 'REMOTE_API',
    });
    expect(client.getDriver).toHaveBeenCalledTimes(1);
  });

  test('contacto API vencido + G9 caído usa el correo guardado', async () => {
    const { directory } = setup({
      contacts: [contact({ source: 'API', updated_at: new Date(NOW - 20 * MINUTE) })],
      drivers: { 'DRV-1': Object.assign(new Error('down'), { code: 'TIMEOUT' }) },
    });
    await expect(directory.resolveWithSource('DRIVER', driver())).resolves.toEqual({
      email: 'guardado@example.invalid',
      source: 'FIRESTORE_DRIVER',
    });
  });

  test('contactos EVENT y API frescos no se refrescan', async () => {
    const { directory, client } = setup({
      contacts: [contact({ source: 'API', updated_at: new Date(NOW - 5 * MINUTE) })],
    });
    await directory.resolve('DRIVER', driver());
    expect(client.getDriver).not.toHaveBeenCalled();
  });

  test('G9 caído → null (la notificación queda FAILED como hoy)', async () => {
    const { directory, metrics } = setup({
      drivers: { 'DRV-1': Object.assign(new Error('down'), { code: 'CIRCUIT_OPEN' }) },
    });
    await expect(directory.resolveWithSource('DRIVER', driver())).resolves.toEqual({
      email: null,
      source: null,
    });
    expect(metrics.referenceEnrichmentFallback.inc).toHaveBeenCalledWith({
      reason: 'driver_unavailable',
    });
  });

  test('404 o correo inválido se recuerdan como negativos', async () => {
    const { directory, client, clock, metrics } = setup({
      drivers: { 'DRV-2': { id: 'DRV-2', email: 'no-es-correo' } },
    });
    await expect(directory.resolve('DRIVER', driver('DRV-404'))).resolves.toBeNull();
    await expect(directory.resolve('DRIVER', driver('DRV-404'))).resolves.toBeNull();
    await expect(directory.resolve('DRIVER', driver('DRV-2'))).resolves.toBeNull();
    expect(client.getDriver).toHaveBeenCalledTimes(2);
    expect(metrics.referenceEnrichmentFallback.inc).toHaveBeenCalledWith({
      reason: 'driver_without_email',
    });
    clock.advance(2 * MINUTE);
    await directory.resolve('DRIVER', driver('DRV-404'));
    expect(client.getDriver).toHaveBeenCalledTimes(3);
  });

  test('sin driver_id no consulta nada', async () => {
    const { directory, client } = setup();
    await expect(directory.resolve('DRIVER', { recipient_user_id: null })).resolves.toBeNull();
    expect(client.calls).toEqual([]);
  });

  test('Firestore caído al leer el contacto: no consulta G9 a ciegas', async () => {
    const { directory, client } = setup();
    const failing = createRemoteRecipientDirectory({
      localDirectory: {
        resolveDriverContact: async () => ({ status: 'unknown', email: null }),
        resolveWithSource: jest.fn(),
      },
      referenceClient: client,
    });
    await expect(failing.resolve('DRIVER', driver())).resolves.toBeNull();
    expect(client.getDriver).not.toHaveBeenCalled();
    expect(directory).toBeDefined();
  });

  test('un fallo al guardar el contacto no cambia la resolución', async () => {
    const { directory, logger } = setup({
      drivers: { 'DRV-1': { id: 'DRV-1', email: 'g9@example.invalid' } },
      driverContactRepository: {
        upsertFromDirectory: jest.fn().mockRejectedValue(new Error('firestore down')),
        findById: async () => null,
      },
    });
    await expect(directory.resolve('DRIVER', driver())).resolves.toBe('g9@example.invalid');
    await flush();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ driver_id: 'DRV-1' }),
      'No se pudo guardar driver_contacts desde G9; la notificación se conserva',
    );
  });
});
