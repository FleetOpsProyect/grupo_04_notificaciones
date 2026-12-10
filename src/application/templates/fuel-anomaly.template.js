const { vehicleLabel, vehicleDetail } = require('./vehicle-label');

const formatDecimal = (value) => {
  if (!Number.isFinite(value)) {
    return null;
  }
  return new Intl.NumberFormat('es-CO', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
};

const buildFuelAnomalyTemplate = ({
  fuelRecordId,
  vehicleId,
  vehicle = null,
  efficiency,
  averageEfficiency,
  totalCost,
}) => {
  const subject = `[FleetOps] Consumo anómalo en el vehículo ${vehicleLabel(vehicle, vehicleId)}`;
  const message =
    `Consumo anómalo en el vehículo ${vehicleDetail(vehicle, vehicleId)}: ${formatDecimal(efficiency)} km/gal ` +
    `frente a un promedio de ${formatDecimal(averageEfficiency)} km/gal. ` +
    `Tanqueo: ${fuelRecordId}. Costo: ${formatDecimal(totalCost)} COP.`;
  return { subject, message };
};

module.exports = { buildFuelAnomalyTemplate };
