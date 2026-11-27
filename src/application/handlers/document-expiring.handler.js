const { z } = require('zod');
const { Type, Severity, RecipientRole } = require('../../domain/enums');
const { normalizeRecipientEmail } = require('../../domain/value-objects/recipient-email');
const { createNotificationPlan } = require('../shared/notification-plan');
const { buildDocumentExpiringTemplate } = require('../templates/document-expiring.template');
const { parseEventData } = require('./event-data');
const {
  identifier,
  optionalIdentifier,
  optionalShortText,
  optionalIsoDate,
  optionalEmailText,
} = require('./event-fields');

const eventType = 'document_expiring_soon_event';
const documentExpiringSchema = z
  .object({
    document_id: identifier,
    document_type: optionalShortText,
    owner_type: optionalShortText,
    owner_id: optionalIdentifier,
    driver_id: optionalIdentifier,
    driver_email: optionalEmailText,
    expiration_date: optionalIsoDate('expiration_date debe ser ISO 8601'),
    threshold_days: z.coerce.number().int().optional(),
    days_remaining: z.coerce.number().int().min(0),
  })
  .passthrough();

const buildPlan = (envelope) => {
  const data = parseEventData(documentExpiringSchema, envelope.data, eventType);
  const template = buildDocumentExpiringTemplate({
    daysRemaining: data.days_remaining,
    documentId: data.document_id,
    documentType: data.document_type,
    ownerType: data.owner_type,
    ownerId: data.owner_id,
    expirationDate: data.expiration_date,
  });
  const notifications = [
    {
      recipient_role: RecipientRole.FLEET_ADMINISTRATOR,
      recipient_email: null,
      subject: template.subject,
      message: template.message,
      reference_id: data.document_id,
    },
  ];
  const warnings = [];
  let recipientContacts = null;

  if (data.owner_type === 'DRIVER') {
    const driverId = data.owner_id ?? data.driver_id ?? null;
    const driverEmail = data.driver_email ? normalizeRecipientEmail(data.driver_email) : null;
    if (driverId) {
      notifications.push({
        recipient_role: RecipientRole.DRIVER,
        recipient_user_id: driverId,
        recipient_email: driverEmail,
        subject: template.subject,
        message: template.message,
        reference_id: data.document_id,
      });
    } else {
      warnings.push('document_without_driver_id');
    }
    if (driverId && driverEmail) {
      recipientContacts = {
        driver_id: driverId,
        email: driverEmail,
        source: 'EVENT',
        event_type: eventType,
      };
    }
  } else if (data.owner_type !== 'VEHICLE') {
    warnings.push('document_with_unknown_owner_type');
  }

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

module.exports = { eventType, buildPlan, documentExpiringSchema };
