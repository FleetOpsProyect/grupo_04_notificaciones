/**
 * Resolver de datos de presentación (placa/marca/modelo) para las plantillas.
 *
 * Orden para un vehículo: memoria → vehicle_catalog fresco → GET /vehicles/{id} → dato viejo → null.
 * La placa de una asignación nueva sigue GET /assignment/{id} → vehicle_id → vehículo.
 * El nombre de un conductor: memoria → driver_catalog (lo mantienen los eventos de G9 y el
 * backfill) → GET /drivers/{id} → null. El resolver no escribe en driver_catalog.
 * Nunca lanza: cualquier fallo se convierte en fallback (el texto conserva el UUID) y en métrica.
 * Todo el enriquecimiento de un evento comparte un presupuesto de tiempo.
 */

const DEFAULT_MEMORY_TTL_MS = 5 * 60 * 1000;
const BUDGET_EXCEEDED = 'budget';

const toDisplay = (vehicle) =>
  vehicle?.plate
    ? { plate: vehicle.plate, brand: vehicle.brand ?? null, model: vehicle.model ?? null }
    : null;

const toDriverDisplay = (driver) => (driver?.full_name ? { full_name: driver.full_name } : null);

const reasonFromError = (error) => {
  switch (error?.code) {
    case 'CIRCUIT_OPEN':
      return 'circuit_open';
    case 'TIMEOUT':
      return 'timeout';
    case 'UNAUTHORIZED':
      return 'unauthorized';
    case 'FORBIDDEN':
      return 'forbidden';
    default:
      return 'error';
  }
};

const createReferenceResolver = ({
  referenceClient,
  vehicleCatalogRepository = null,
  driverCatalogRepository = null,
  clock = { now: () => new Date() },
  metrics = null,
  logger = null,
  vehicleCacheTtlMs = 60 * 60 * 1000,
  negativeCacheTtlMs = 60 * 1000,
  memoryTtlMs = DEFAULT_MEMORY_TTL_MS,
  budgetMs = 2500,
}) => {
  const vehicleMemory = new Map();
  const assignmentMemory = new Map();
  const driverMemory = new Map();
  const positiveTtlMs = Math.min(memoryTtlMs, vehicleCacheTtlMs);

  const nowMs = () => clock.now().getTime();
  const countCache = (type, result) => metrics?.referenceCache?.inc({ type, result });

  const readMemory = (memory, key) => {
    const entry = memory.get(key);
    if (!entry) {
      return null;
    }
    if (entry.expiresAt <= nowMs()) {
      memory.delete(key);
      return null;
    }
    return entry;
  };

  const writeMemory = (memory, key, value, ttlMs) => {
    memory.set(key, { value, expiresAt: nowMs() + ttlMs });
  };

  const logFailure = (fields, error, message) => {
    logger?.warn(
      { ...fields, error_name: error?.name ?? null, error_code: error?.code ?? null },
      message,
    );
  };

  const readCatalog = async (vehicleId) => {
    if (!vehicleCatalogRepository) {
      return null;
    }
    try {
      return await vehicleCatalogRepository.findById(vehicleId);
    } catch (error) {
      logFailure({ vehicle_id: vehicleId }, error, 'No se pudo leer vehicle_catalog');
      return null;
    }
  };

  const persistCatalog = (vehicleId, vehicle) => {
    if (!vehicleCatalogRepository) {
      return;
    }
    const now = clock.now();
    Promise.resolve()
      .then(() =>
        vehicleCatalogRepository.upsert({
          vehicle_id: vehicleId,
          plate: vehicle.plate,
          brand: vehicle.brand ?? null,
          model: vehicle.model ?? null,
          status: vehicle.status ?? null,
          deleted: vehicle.deleted === true,
          source: 'HTTP',
          fetched_at: now,
          updated_at: now,
        }),
      )
      .catch((error) => {
        logFailure({ vehicle_id: vehicleId }, error, 'No se pudo guardar vehicle_catalog');
      });
  };

  const isFresh = (entry) =>
    entry?.fetched_at instanceof Date && nowMs() - entry.fetched_at.getTime() < vehicleCacheTtlMs;

  const lookupVehicle = async (vehicleId, signal) => {
    const memory = readMemory(vehicleMemory, vehicleId);
    if (memory) {
      countCache('vehicle', memory.value ? 'hit' : 'negative');
      return memory.value ? { value: memory.value } : { value: null, reason: 'not_found' };
    }

    const stored = await readCatalog(vehicleId);
    const storedDisplay = toDisplay(stored);
    if (storedDisplay && isFresh(stored)) {
      countCache('vehicle', 'hit');
      writeMemory(vehicleMemory, vehicleId, storedDisplay, positiveTtlMs);
      return { value: storedDisplay };
    }
    countCache('vehicle', 'miss');

    let vehicle;
    try {
      vehicle = await referenceClient.getVehicle(vehicleId, { signal });
    } catch (error) {
      logFailure({ vehicle_id: vehicleId }, error, 'G7 no respondió; se usa fallback');
      if (storedDisplay) {
        countCache('vehicle', 'stale');
        return { value: storedDisplay };
      }
      return { value: null, reason: reasonFromError(error) };
    }

    const display = toDisplay(vehicle);
    if (!display) {
      writeMemory(vehicleMemory, vehicleId, null, negativeCacheTtlMs);
      if (storedDisplay) {
        countCache('vehicle', 'stale');
        return { value: storedDisplay };
      }
      return { value: null, reason: 'not_found' };
    }

    writeMemory(vehicleMemory, vehicleId, display, positiveTtlMs);
    persistCatalog(vehicleId, vehicle);
    return { value: display };
  };

  const lookupAssignmentVehicle = async (assignmentId, signal) => {
    const memory = readMemory(assignmentMemory, assignmentId);
    let vehicleId;
    if (memory) {
      countCache('assignment', memory.value ? 'hit' : 'negative');
      if (!memory.value) {
        return { value: null, reason: 'not_found' };
      }
      vehicleId = memory.value;
    } else {
      countCache('assignment', 'miss');
      let assignment;
      try {
        assignment = await referenceClient.getAssignment(assignmentId, { signal });
      } catch (error) {
        logFailure({ assignment_id: assignmentId }, error, 'G2 no respondió; se usa fallback');
        return { value: null, reason: reasonFromError(error) };
      }
      vehicleId = assignment?.vehicle_id ?? null;
      writeMemory(
        assignmentMemory,
        assignmentId,
        vehicleId,
        vehicleId ? positiveTtlMs : negativeCacheTtlMs,
      );
      if (!vehicleId) {
        return { value: null, reason: 'not_found' };
      }
    }
    return lookupVehicle(vehicleId, signal);
  };

  const readDriverCatalog = async (driverId) => {
    if (!driverCatalogRepository) {
      return null;
    }
    try {
      return await driverCatalogRepository.findById(driverId);
    } catch (error) {
      logFailure({ driver_id: driverId }, error, 'No se pudo leer driver_catalog');
      return null;
    }
  };

  const lookupDriver = async (driverId, signal) => {
    const memory = readMemory(driverMemory, driverId);
    if (memory) {
      countCache('driver', memory.value ? 'hit' : 'negative');
      return memory.value ? { value: memory.value } : { value: null, reason: 'not_found' };
    }

    const stored = toDriverDisplay(await readDriverCatalog(driverId));
    if (stored) {
      countCache('driver', 'hit');
      writeMemory(driverMemory, driverId, stored, positiveTtlMs);
      return { value: stored };
    }
    countCache('driver', 'miss');

    let driver;
    try {
      driver = await referenceClient.getDriver(driverId, { signal });
    } catch (error) {
      logFailure({ driver_id: driverId }, error, 'G9 no respondió; se usa fallback');
      return { value: null, reason: reasonFromError(error) };
    }

    const display = toDriverDisplay(driver);
    writeMemory(driverMemory, driverId, display, display ? positiveTtlMs : negativeCacheTtlMs);
    return display ? { value: display } : { value: null, reason: 'not_found' };
  };

  const withBudget = (operation, signal) =>
    new Promise((resolve) => {
      if (signal.aborted) {
        resolve({ value: null, reason: BUDGET_EXCEEDED });
        return;
      }
      const onAbort = () => resolve({ value: null, reason: BUDGET_EXCEEDED });
      signal.addEventListener('abort', onAbort, { once: true });
      operation()
        .then(resolve, (error) => {
          logFailure({}, error, 'Fallo inesperado al enriquecer');
          resolve({ value: null, reason: 'error' });
        })
        .finally(() => signal.removeEventListener('abort', onAbort));
    });

  /**
   * @param {{ vehicle_id?: string|null, new_assignment_id?: string|null, driver_id?: string|null }} references
   * @returns {Promise<{ vehicle?: object, newAssignmentVehicle?: object, driver?: object }>}
   */
  const enrich = async (references = {}) => {
    const tasks = [];
    if (references.vehicle_id) {
      tasks.push(['vehicle', (signal) => lookupVehicle(references.vehicle_id, signal)]);
    }
    if (references.new_assignment_id) {
      tasks.push([
        'newAssignmentVehicle',
        (signal) => lookupAssignmentVehicle(references.new_assignment_id, signal),
      ]);
    }
    if (references.driver_id) {
      tasks.push(['driver', (signal) => lookupDriver(references.driver_id, signal)]);
    }
    if (tasks.length === 0) {
      return {};
    }

    const signal = AbortSignal.timeout(budgetMs);
    const results = await Promise.all(
      tasks.map(([, run]) => withBudget(() => run(signal), signal)),
    );

    const display = {};
    results.forEach((result, index) => {
      const [key] = tasks[index];
      if (result.value) {
        display[key] = result.value;
      } else {
        metrics?.referenceEnrichmentFallback?.inc({ reason: result.reason ?? 'error' });
      }
    });
    return display;
  };

  return {
    enrich,
    resolveVehicle: async (vehicleId) => (await lookupVehicle(vehicleId)).value,
    resolveAssignmentVehicle: async (assignmentId) =>
      (await lookupAssignmentVehicle(assignmentId)).value,
    resolveDriver: async (driverId) => (await lookupDriver(driverId)).value,
  };
};

module.exports = { createReferenceResolver };
