const { createReferenceResolver } = require('../../src/application/services/reference-resolver');
const {
  createFakeReferenceClient,
  createSilentLogger,
  createTestMetrics,
} = require('../helpers/test-context');

const NOW = Date.parse('2026-12-09T15:00:00.000Z');
const HOUR = 60 * 60 * 1000;

const createClock = () => {
  let now = NOW;
  return {
    now: () => new Date(now),
    advance: (ms) => {
      now += ms;
    },
  };
};

const VEHICLE = {
  vehicle_id: 'VEH-001',
  plate: 'ABC123',
  brand: 'Renault',
  model: 'Logan',
  status: 'ACTIVE',
  deleted: false,
};

const createCatalog = (entries = []) => {
  const state = new Map(entries.map((entry) => [entry.vehicle_id, entry]));
  return {
    state,
    findById: jest.fn(async (id) => state.get(id) ?? null),
    upsert: jest.fn(async (entry) => {
      state.set(entry.vehicle_id, entry);
    }),
  };
};

const flush = () => new Promise((resolve) => setImmediate(resolve));

const setup = ({
  client = createFakeReferenceClient(),
  catalog = createCatalog(),
  ...rest
} = {}) => {
  const clock = rest.clock ?? createClock();
  const metrics = createTestMetrics();
  const logger = createSilentLogger();
  const resolver = createReferenceResolver({
    referenceClient: client,
    vehicleCatalogRepository: catalog,
    clock,
    metrics,
    logger,
    vehicleCacheTtlMs: HOUR,
    negativeCacheTtlMs: 60000,
    memoryTtlMs: 5 * 60 * 1000,
    budgetMs: 200,
    ...rest,
  });
  return { resolver, client, catalog, clock, metrics, logger };
};

const failure = (code) => Object.assign(new Error(code), { name: 'ReferenceDataError', code });

describe('reference resolver', () => {
  test('sin referencias no consulta nada', async () => {
    const { resolver, client } = setup();
    await expect(resolver.enrich({})).resolves.toEqual({});
    await expect(resolver.enrich({ vehicle_id: null })).resolves.toEqual({});
    expect(client.calls).toEqual([]);
  });

  test('miss → G7 → guarda vehicle_catalog y memoria', async () => {
    const { resolver, client, catalog, metrics } = setup({
      client: createFakeReferenceClient({ vehicles: { 'VEH-001': VEHICLE } }),
    });

    await expect(resolver.enrich({ vehicle_id: 'VEH-001' })).resolves.toEqual({
      vehicle: { plate: 'ABC123', brand: 'Renault', model: 'Logan' },
    });
    await flush();
    expect(catalog.state.get('VEH-001')).toMatchObject({
      vehicle_id: 'VEH-001',
      plate: 'ABC123',
      source: 'HTTP',
      fetched_at: new Date(NOW),
    });
    expect(metrics.referenceCache.inc).toHaveBeenCalledWith({ type: 'vehicle', result: 'miss' });

    await resolver.enrich({ vehicle_id: 'VEH-001' });
    expect(client.getVehicle).toHaveBeenCalledTimes(1);
    expect(metrics.referenceCache.inc).toHaveBeenCalledWith({ type: 'vehicle', result: 'hit' });
  });

  test('vehicle_catalog fresco evita HTTP', async () => {
    const catalog = createCatalog([{ ...VEHICLE, fetched_at: new Date(NOW - 10 * 60 * 1000) }]);
    const { resolver, client } = setup({ catalog });
    await expect(resolver.resolveVehicle('VEH-001')).resolves.toEqual({
      plate: 'ABC123',
      brand: 'Renault',
      model: 'Logan',
    });
    expect(client.getVehicle).not.toHaveBeenCalled();
  });

  test('vehicle_catalog vencido se refresca desde G7', async () => {
    const catalog = createCatalog([
      { ...VEHICLE, plate: 'OLD111', fetched_at: new Date(NOW - 2 * HOUR) },
    ]);
    const { resolver, client } = setup({
      catalog,
      client: createFakeReferenceClient({ vehicles: { 'VEH-001': VEHICLE } }),
    });
    await expect(resolver.resolveVehicle('VEH-001')).resolves.toMatchObject({ plate: 'ABC123' });
    expect(client.getVehicle).toHaveBeenCalledTimes(1);
  });

  test('vencido + G7 caído → usa el dato viejo (stale)', async () => {
    const catalog = createCatalog([
      { ...VEHICLE, plate: 'OLD111', fetched_at: new Date(NOW - 2 * HOUR) },
    ]);
    const { resolver, metrics } = setup({
      catalog,
      client: createFakeReferenceClient({ vehicles: { 'VEH-001': failure('TIMEOUT') } }),
    });
    await expect(resolver.enrich({ vehicle_id: 'VEH-001' })).resolves.toEqual({
      vehicle: { plate: 'OLD111', brand: 'Renault', model: 'Logan' },
    });
    expect(metrics.referenceCache.inc).toHaveBeenCalledWith({ type: 'vehicle', result: 'stale' });
    expect(metrics.referenceEnrichmentFallback.inc).not.toHaveBeenCalled();
  });

  test('sin caché y G7 caído → sin display y fallback con motivo', async () => {
    const { resolver, metrics } = setup({
      client: createFakeReferenceClient({ vehicles: { 'VEH-001': failure('CIRCUIT_OPEN') } }),
    });
    await expect(resolver.enrich({ vehicle_id: 'VEH-001' })).resolves.toEqual({});
    expect(metrics.referenceEnrichmentFallback.inc).toHaveBeenCalledWith({
      reason: 'circuit_open',
    });
  });

  test.each([
    ['TIMEOUT', 'timeout'],
    ['UNAUTHORIZED', 'unauthorized'],
    ['FORBIDDEN', 'forbidden'],
    ['UPSTREAM_ERROR', 'error'],
  ])('motivo de fallback para %s', async (code, reason) => {
    const { resolver, metrics } = setup({
      client: createFakeReferenceClient({ vehicles: { 'VEH-001': failure(code) } }),
    });
    await resolver.enrich({ vehicle_id: 'VEH-001' });
    expect(metrics.referenceEnrichmentFallback.inc).toHaveBeenCalledWith({ reason });
  });

  test('404 no persiste y se recuerda como negativo', async () => {
    const { resolver, client, catalog, clock } = setup();
    await expect(resolver.enrich({ vehicle_id: 'VEH-X' })).resolves.toEqual({});
    await expect(resolver.enrich({ vehicle_id: 'VEH-X' })).resolves.toEqual({});
    await flush();
    expect(client.getVehicle).toHaveBeenCalledTimes(1);
    expect(catalog.upsert).not.toHaveBeenCalled();
    clock.advance(61 * 1000);
    await resolver.enrich({ vehicle_id: 'VEH-X' });
    expect(client.getVehicle).toHaveBeenCalledTimes(2);
  });

  test('404 con dato viejo conserva la placa conocida', async () => {
    const catalog = createCatalog([{ ...VEHICLE, fetched_at: new Date(NOW - 2 * HOUR) }]);
    const { resolver } = setup({ catalog });
    await expect(resolver.resolveVehicle('VEH-001')).resolves.toMatchObject({ plate: 'ABC123' });
  });

  test('vehículo sin placa no produce display', async () => {
    const { resolver } = setup({
      client: createFakeReferenceClient({ vehicles: { 'VEH-001': { ...VEHICLE, plate: null } } }),
    });
    await expect(resolver.enrich({ vehicle_id: 'VEH-001' })).resolves.toEqual({});
  });

  test('fallo de Firestore al leer o guardar no rompe el enriquecimiento', async () => {
    const catalog = {
      findById: jest.fn().mockRejectedValue(new Error('firestore down')),
      upsert: jest.fn().mockRejectedValue(new Error('firestore down')),
    };
    const { resolver, logger } = setup({
      catalog,
      client: createFakeReferenceClient({ vehicles: { 'VEH-001': VEHICLE } }),
    });
    await expect(resolver.enrich({ vehicle_id: 'VEH-001' })).resolves.toEqual({
      vehicle: { plate: 'ABC123', brand: 'Renault', model: 'Logan' },
    });
    await flush();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ vehicle_id: 'VEH-001' }),
      'No se pudo guardar vehicle_catalog',
    );
  });

  test('sin repositorio de catálogo funciona solo con memoria', async () => {
    const { resolver } = setup({
      catalog: null,
      client: createFakeReferenceClient({ vehicles: { 'VEH-001': VEHICLE } }),
    });
    await expect(resolver.resolveVehicle('VEH-001')).resolves.toMatchObject({ plate: 'ABC123' });
  });

  test('asignación nueva: G2 → vehicle_id → G7', async () => {
    const { resolver, client } = setup({
      client: createFakeReferenceClient({
        assignments: { 'ASG-002': { id: 'ASG-002', vehicle_id: 'VEH-002' } },
        vehicles: {
          'VEH-001': VEHICLE,
          'VEH-002': { ...VEHICLE, vehicle_id: 'VEH-002', plate: 'XYZ987', model: 'Sandero' },
        },
      }),
    });
    await expect(
      resolver.enrich({ vehicle_id: 'VEH-001', new_assignment_id: 'ASG-002' }),
    ).resolves.toEqual({
      vehicle: { plate: 'ABC123', brand: 'Renault', model: 'Logan' },
      newAssignmentVehicle: { plate: 'XYZ987', brand: 'Renault', model: 'Sandero' },
    });
    await resolver.resolveAssignmentVehicle('ASG-002');
    expect(client.getAssignment).toHaveBeenCalledTimes(1);
  });

  test('asignación inexistente o sin vehículo → fallback y negativo en memoria', async () => {
    const { resolver, client, metrics } = setup({
      client: createFakeReferenceClient({
        assignments: { 'ASG-003': { id: 'ASG-003', vehicle_id: null } },
      }),
    });
    await expect(resolver.enrich({ new_assignment_id: 'ASG-404' })).resolves.toEqual({});
    await expect(resolver.enrich({ new_assignment_id: 'ASG-003' })).resolves.toEqual({});
    await expect(resolver.resolveAssignmentVehicle('ASG-003')).resolves.toBeNull();
    expect(client.getAssignment).toHaveBeenCalledTimes(2);
    expect(metrics.referenceEnrichmentFallback.inc).toHaveBeenCalledWith({ reason: 'not_found' });
  });

  test('G2 caído → fallback', async () => {
    const { resolver, metrics } = setup({
      client: createFakeReferenceClient({ assignments: { 'ASG-002': failure('TIMEOUT') } }),
    });
    await expect(resolver.enrich({ new_assignment_id: 'ASG-002' })).resolves.toEqual({});
    expect(metrics.referenceEnrichmentFallback.inc).toHaveBeenCalledWith({ reason: 'timeout' });
  });

  test('presupuesto agotado devuelve lo que alcanzó sin esperar', async () => {
    const client = createFakeReferenceClient({ vehicles: { 'VEH-001': VEHICLE } });
    client.getAssignment.mockImplementation(() => new Promise(() => {}));
    const { resolver, metrics } = setup({ client, budgetMs: 30 });

    const started = Date.now();
    await expect(
      resolver.enrich({ vehicle_id: 'VEH-001', new_assignment_id: 'ASG-LENTA' }),
    ).resolves.toEqual({ vehicle: { plate: 'ABC123', brand: 'Renault', model: 'Logan' } });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(metrics.referenceEnrichmentFallback.inc).toHaveBeenCalledWith({ reason: 'budget' });
  });

  test('el signal del presupuesto llega al cliente', async () => {
    const client = createFakeReferenceClient({ vehicles: { 'VEH-001': VEHICLE } });
    const { resolver } = setup({ client });
    await resolver.enrich({ vehicle_id: 'VEH-001' });
    expect(client.getVehicle.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  test('un error inesperado se convierte en fallback', async () => {
    const catalog = { findById: jest.fn().mockResolvedValue(null), upsert: jest.fn() };
    const client = createFakeReferenceClient();
    client.getVehicle.mockImplementation(() => {
      throw new TypeError('boom');
    });
    const { resolver, metrics } = setup({ client, catalog });
    await expect(resolver.enrich({ vehicle_id: 'VEH-001' })).resolves.toEqual({});
    expect(metrics.referenceEnrichmentFallback.inc).toHaveBeenCalledWith({ reason: 'error' });
  });
});
