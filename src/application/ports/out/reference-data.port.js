/**
 * Puerto de datos de referencia de otros microservicios (solo lectura).
 * Cada método devuelve la proyección o null si el recurso no existe (404),
 * y lanza un error tipado ante 401/403/5xx/timeout para que el llamador haga fallback.
 * @typedef {{
 *   getVehicle: (vehicleId: string, options?: { signal?: AbortSignal }) =>
 *     Promise<{ vehicle_id: string|null, plate: string|null, brand: string|null,
 *               model: string|null, status: string|null, deleted: boolean } | null>,
 *   getDriver: (driverId: string, options?: { signal?: AbortSignal }) =>
 *     Promise<{ id: string|null, email: string|null, status: string|null } | null>,
 *   getAssignment: (assignmentId: string, options?: { signal?: AbortSignal }) =>
 *     Promise<{ id: string|null, vehicle_id: string|null, driver_id: string|null,
 *               status: string|null } | null>
 * }} ReferenceDataPort
 *
 * Catálogo persistente de vehículos (caché HTTP).
 * @typedef {{
 *   findById: (vehicleId: string) => Promise<object|null>,
 *   upsert: (entry: object) => Promise<void>
 * }} VehicleCatalogRepository
 */
module.exports = {};
