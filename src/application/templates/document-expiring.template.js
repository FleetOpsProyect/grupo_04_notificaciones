const { vehicleLabel, vehicleDetail } = require('./vehicle-label');
const { driverLabel } = require('./driver-label');

// Vehículo: placa (y marca/modelo en el mensaje). Conductor: nombre. Sin datos: el id.
const ownerTexts = (ownerType, ownerId, ownerVehicle, ownerDriver = null) => {
  const fallback = ownerId ?? 'propietario';
  if (ownerType === 'DRIVER') {
    const name = driverLabel(ownerDriver, fallback);
    return { short: name, long: name };
  }
  if (ownerType !== 'VEHICLE' || !ownerVehicle) {
    return { short: fallback, long: fallback };
  }
  return {
    short: vehicleLabel(ownerVehicle, fallback),
    long: vehicleDetail(ownerVehicle, fallback),
  };
};

const ownerLabel = (ownerType) => {
  if (ownerType === 'VEHICLE') {
    return 'vehículo';
  }
  if (ownerType === 'DRIVER') {
    return 'conductor';
  }
  return 'propietario';
};

const buildDocumentExpiringTemplate = ({
  daysRemaining,
  documentId,
  documentType,
  ownerType,
  ownerId,
  ownerVehicle = null,
  ownerDriver = null,
  expirationDate,
}) => {
  const type = documentType ?? 'documento';
  const owner = ownerTexts(ownerType, ownerId, ownerVehicle, ownerDriver);
  const expiration = expirationDate ?? 'fecha no disponible';
  const subject = `[FleetOps] Documento próximo a vencer: ${type} de ${owner.short}`;
  const message = `El documento ${type} (${documentId}) del ${ownerLabel(
    ownerType,
  )} ${owner.long} vence el ${expiration} (faltan ${daysRemaining} días).`;
  return { subject, message };
};

module.exports = { buildDocumentExpiringTemplate, ownerLabel, ownerTexts };
