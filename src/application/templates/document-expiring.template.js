const { vehicleLabel, vehicleDetail } = require('./vehicle-label');

// Solo los documentos de vehículo se enriquecen (placa); los de conductor conservan el id.
const ownerTexts = (ownerType, ownerId, ownerVehicle) => {
  const fallback = ownerId ?? 'propietario';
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
  expirationDate,
}) => {
  const type = documentType ?? 'documento';
  const owner = ownerTexts(ownerType, ownerId, ownerVehicle);
  const expiration = expirationDate ?? 'fecha no disponible';
  const subject = `[FleetOps] Documento próximo a vencer: ${type} de ${owner.short}`;
  const message = `El documento ${type} (${documentId}) del ${ownerLabel(
    ownerType,
  )} ${owner.long} vence el ${expiration} (faltan ${daysRemaining} días).`;
  return { subject, message };
};

module.exports = { buildDocumentExpiringTemplate, ownerLabel, ownerTexts };
