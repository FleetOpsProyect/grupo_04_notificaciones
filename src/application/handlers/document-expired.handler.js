const { z } = require('zod');
const { Type, Severity } = require('../../domain/enums');
const { createNotificationPlan } = require('../shared/notification-plan');
const { buildDocumentExpiredTemplate } = require('../templates/document-expired.template');
const { buildDocumentNotifications } = require('./document-notifications');
const { parseEventData } = require('./event-data');
const {
  identifier,
  optionalIdentifier,
  shortText,
  isoDateStrict,
  optionalEmailText,
} = require('./event-fields');

const eventType = 'document_expired_event';
const documentExpiredSchema = z
  .object({
    document_id: identifier,
    document_type: shortText,
    owner_type: shortText,
    owner_id: identifier,
    driver_id: optionalIdentifier,
    driver_email: optionalEmailText,
    expiration_date: isoDateStrict('expiration_date debe ser ISO 8601'),
  })
  .passthrough();

const references = (envelope) => {
  const data = parseEventData(documentExpiredSchema, envelope.data, eventType);
  return {
    vehicle_id: data.owner_type === 'VEHICLE' ? data.owner_id : null,
    driver_id: data.owner_type === 'DRIVER' ? data.owner_id : null,
  };
};

const buildPlan = (envelope, context = {}) => {
  const data = parseEventData(documentExpiredSchema, envelope.data, eventType);
  const template = buildDocumentExpiredTemplate({
    documentId: data.document_id,
    documentType: data.document_type,
    ownerType: data.owner_type,
    ownerId: data.owner_id,
    ownerVehicle: data.owner_type === 'VEHICLE' ? (context.display?.vehicle ?? null) : null,
    ownerDriver: data.owner_type === 'DRIVER' ? (context.display?.driver ?? null) : null,
    expirationDate: data.expiration_date,
  });
  const { notifications, recipientContacts, warnings } = buildDocumentNotifications({
    template,
    documentId: data.document_id,
    data,
    eventType,
  });

  return createNotificationPlan({
    alert: {
      source_event_type: eventType,
      event_id: envelope.event_id,
      type: Type.DOCUMENT,
      severity: Severity.CRITICAL,
      reference_id: data.document_id,
    },
    notifications,
    recipientContacts,
    warnings,
  });
};

module.exports = { eventType, buildPlan, references, documentExpiredSchema };
