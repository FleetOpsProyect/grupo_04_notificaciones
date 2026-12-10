const { createInMemoryRepositories, createInMemoryState } = require('../helpers/in-memory');
const {
  backfillDrivers,
  parseBackfillArgs,
  activeFromStatus,
  BACKFILL_UPDATED_BY,
} = require('../../scripts/lib/backfill-drivers');
const { DriverContactSource } = require('../../src/domain/enums');

const NOW = new Date('2026-12-09T20:00:00.000Z');
const clock = { now: () => new Date(NOW.getTime()) };

const driver = (index, overrides = {}) => ({
  id: `driver-${index}`,
  full_name: `Conductor ${index}`,
  email: `Conductor${index}@Example.com`,
  status: 'ACTIVE',
  ...overrides,
});

const createClient = (pages, total) => ({
  listDrivers: jest.fn(async ({ page, size }) => ({
    items: pages[page] ?? [],
    page,
    size,
    total,
  })),
});

describe('parseBackfillArgs', () => {
  test('valores por defecto, --dry-run y --page-size', () => {
    expect(parseBackfillArgs([])).toEqual({ dryRun: false, pageSize: 100, help: false });
    expect(parseBackfillArgs(['--dry-run', '--page-size=50'])).toEqual({
      dryRun: true,
      pageSize: 50,
      help: false,
    });
    expect(parseBackfillArgs(['--help']).help).toBe(true);
  });

  test('rechaza argumentos inválidos', () => {
    expect(() => parseBackfillArgs(['--page-size=0'])).toThrow('--page-size');
    expect(() => parseBackfillArgs(['--page-size=abc'])).toThrow('--page-size');
    expect(() => parseBackfillArgs(['--otro'])).toThrow('Argumento no reconocido');
  });
});

describe('activeFromStatus', () => {
  test('ACTIVE → true, otro estado → false, sin estado → fallback', () => {
    expect(activeFromStatus('ACTIVE')).toBe(true);
    expect(activeFromStatus('active')).toBe(true);
    expect(activeFromStatus('BLOCKED')).toBe(false);
    expect(activeFromStatus(null, false)).toBe(false);
    expect(activeFromStatus('', undefined)).toBeNull();
  });
});

describe('backfillDrivers', () => {
  test('recorre las páginas hasta total y escribe catálogo y contactos API', async () => {
    const state = createInMemoryState();
    const repositories = createInMemoryRepositories(state);
    const client = createClient(
      [[driver(1), driver(2, { status: 'BLOCKED' })], [driver(3, { email: null })]],
      3,
    );

    const summary = await backfillDrivers({
      referenceClient: client,
      driverCatalogRepository: repositories.driverCatalog,
      driverContactRepository: repositories.driverContacts,
      clock,
      pageSize: 2,
    });

    expect(client.listDrivers).toHaveBeenCalledTimes(2);
    expect(client.listDrivers).toHaveBeenNthCalledWith(1, { page: 0, size: 2 });
    expect(summary).toEqual({
      dry_run: false,
      pages: 2,
      drivers: 3,
      catalog_written: 3,
      contacts_written: 2,
      contacts_kept: 0,
      without_email: 1,
    });
    expect(state.driverCatalog.get('driver-2')).toMatchObject({
      full_name: 'Conductor 2',
      active: false,
      synced_at: NOW,
      last_event_at: null,
    });
    expect(state.driverContacts.get('driver-1')).toMatchObject({
      email: 'conductor1@example.com',
      source: DriverContactSource.API,
      updated_by: BACKFILL_UPDATED_BY,
    });
    expect(state.driverContacts.has('driver-3')).toBe(false);
    expect(JSON.stringify(summary)).not.toContain('@');
  });

  test('conserva last_event_* y no pisa contactos ADMIN ni desactivados', async () => {
    const state = createInMemoryState();
    const lastEventAt = new Date('2026-12-08T10:00:00Z');
    state.driverCatalog.set('driver-1', {
      driver_id: 'driver-1',
      full_name: 'Viejo',
      active: true,
      last_event_type: 'driver_updated_event',
      last_event_id: 'evt-1',
      last_event_at: lastEventAt,
    });
    state.driverContacts.set('driver-1', {
      driver_id: 'driver-1',
      email: 'admin@example.com',
      active: true,
      source: DriverContactSource.ADMIN,
    });
    state.driverContacts.set('driver-2', {
      driver_id: 'driver-2',
      email: 'viejo@example.com',
      active: false,
      source: DriverContactSource.EVENT,
    });
    const repositories = createInMemoryRepositories(state);

    const summary = await backfillDrivers({
      referenceClient: createClient([[driver(1), driver(2)]], 2),
      driverCatalogRepository: repositories.driverCatalog,
      driverContactRepository: repositories.driverContacts,
      clock,
    });

    expect(summary.contacts_kept).toBe(2);
    expect(summary.contacts_written).toBe(0);
    expect(state.driverCatalog.get('driver-1')).toMatchObject({
      full_name: 'Conductor 1',
      last_event_type: 'driver_updated_event',
      last_event_id: 'evt-1',
      last_event_at: lastEventAt,
    });
    expect(state.driverContacts.get('driver-1').email).toBe('admin@example.com');
    expect(state.driverContacts.get('driver-2').email).toBe('viejo@example.com');
  });

  test('--dry-run no escribe y una página corta o vacía termina el recorrido', async () => {
    const state = createInMemoryState();
    const repositories = createInMemoryRepositories(state);
    const client = createClient([[driver(1)]], undefined);

    const summary = await backfillDrivers({
      referenceClient: client,
      driverCatalogRepository: repositories.driverCatalog,
      driverContactRepository: repositories.driverContacts,
      clock,
      pageSize: 10,
      dryRun: true,
    });

    expect(summary).toMatchObject({ dry_run: true, pages: 1, drivers: 1, catalog_written: 0 });
    expect(client.listDrivers).toHaveBeenCalledTimes(1);
    expect(state.driverCatalog.size).toBe(0);
    expect(state.driverContacts.size).toBe(0);

    const empty = createClient([], 0);
    await expect(
      backfillDrivers({
        referenceClient: empty,
        driverCatalogRepository: repositories.driverCatalog,
        driverContactRepository: repositories.driverContacts,
      }),
    ).resolves.toMatchObject({ pages: 0, drivers: 0 });
  });

  test('un fallo de G9 se propaga para que el operador lo vea', async () => {
    const repositories = createInMemoryRepositories();
    const client = { listDrivers: jest.fn().mockRejectedValue(new Error('G9 caído')) };
    await expect(
      backfillDrivers({
        referenceClient: client,
        driverCatalogRepository: repositories.driverCatalog,
        driverContactRepository: repositories.driverContacts,
      }),
    ).rejects.toThrow('G9 caído');
  });
});
