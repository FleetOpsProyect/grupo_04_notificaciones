/**
 * Regla de presentación de conductores: `full_name ?? id`.
 * Si G9 no dio el nombre, el texto conserva el UUID para que el aviso siga identificándolo.
 */
const driverLabel = (display, driverId) => display?.full_name ?? driverId;

module.exports = { driverLabel };
