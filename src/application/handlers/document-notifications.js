const { RecipientRole } = require('../../domain/enums');
const { normalizeRecipientEmail } = require('../../domain/value-objects/recipient-email');

const buildDocumentNotifications = ({ template, documentId, data, eventType }) => {
  const notifications = [
    {
      recipient_role: RecipientRole.FLEET_ADMINISTRATOR,
      recipient_email: null,
      subject: template.subject,
      message: template.message,
      reference_id: documentId,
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
        reference_id: documentId,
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

  return { notifications, recipientContacts, warnings };
};

module.exports = { buildDocumentNotifications };
