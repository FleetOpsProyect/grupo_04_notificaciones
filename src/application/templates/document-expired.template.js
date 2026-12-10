const { ownerLabel, ownerTexts } = require('./document-expiring.template');

const buildDocumentExpiredTemplate = ({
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
  const subject = `[FleetOps] Documento VENCIDO: ${type} de ${owner.short}`;
  const message = `El documento ${type} (${documentId}) del ${ownerLabel(
    ownerType,
  )} ${owner.long} venció el ${expiration}. Registra su renovación para reactivarlo.`;
  return { subject, message };
};

module.exports = { buildDocumentExpiredTemplate };
