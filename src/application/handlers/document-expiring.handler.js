const { z } = require('zod');
const { Type, Severity } = require('../../domain/enums');
const { createNotificationPlan } = require('../shared/notification-plan');
const { buildDocumentExpiringTemplate } = require('../templates/document-expiring.template');
const { buildDocumentNotifications } = require('./document-notifications');
const { parseEventData } = require('./event-data');
const {
  identifier,
  optionalIdentifier,
  shortText,
  isoDateStrict,
  optionalEmailText,
  requiredInteger,
  requiredNonNegativeInteger,
} = require('./event-fields');

const eventType = 'document_expiring_soon_event';
const documentExpiringSchema = z
  .object({
    document_id: identifier,
    document_type: shortText,
    owner_type: shortText,
    owner_id: identifier,
    driver_id: optionalIdentifier,
    driver_email: optionalEmailText,
    expiration_date: isoDateStrict('expiration_date debe ser ISO 8601'),
    threshold_days: requiredInteger,
    days_remaining: requiredNonNegativeInteger,
  })
  .passthrough();

const references = (envelope) => {
  const data = parseEventData(documentExpiringSchema, envelope.data, eventType);
  return {
    vehicle_id: data.owner_type === 'VEHICLE' ? data.owner_id : null,
    driver_id: data.owner_type === 'DRIVER' ? data.owner_id : null,
  };
};

const buildPlan = (envelope, context = {}) => {
  const data = parseEventData(documentExpiringSchema, envelope.data, eventType);
  const template = buildDocumentExpiringTemplate({
    daysRemaining: data.days_remaining,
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
      severity: Severity.WARNING,
      reference_id: data.document_id,
    },
    notifications,
    recipientContacts,
    warnings,
  });
};

module.exports = { eventType, buildPlan, references, documentExpiringSchema };
