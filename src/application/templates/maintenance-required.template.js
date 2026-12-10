const { vehicleLabel, vehicleDetail } = require('./vehicle-label');

const formatKilometers = (value) => {
  if (!Number.isFinite(value)) {
    return null;
  }
  return new Intl.NumberFormat('es-CO').format(Math.round(value));
};

const buildMaintenanceRequiredTemplate = ({
  currentMileage,
  thresholdKm,
  triggerReason,
  vehicleId,
  vehicle = null,
  maintenanceOrderId,
  daysElapsed = null,
}) => {
  const subject = `[FleetOps] Mantenimiento preventivo requerido: ${vehicleLabel(vehicle, vehicleId)}`;
  const lines = [
    `Mantenimiento preventivo requerido para el vehículo ${vehicleDetail(vehicle, vehicleId)}.`,
    `Kilometraje actual: ${formatKilometers(currentMileage)} km (umbral: ${formatKilometers(thresholdKm)} km).`,
    ...(Number.isFinite(daysElapsed)
      ? [`Días transcurridos: ${formatKilometers(daysElapsed)}.`]
      : []),
    `Motivo: ${triggerReason}.`,
    `Orden: ${maintenanceOrderId}.`,
  ];
  return { subject, message: lines.join('\n') };
};

module.exports = { buildMaintenanceRequiredTemplate, formatKilometers };
