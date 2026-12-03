const { InvalidDataError } = require('../../domain/errors');

const createNotificationPlan = ({
  alert,
  notifications,
  recipientContacts = null,
  warnings = [],
}) => {
  if (!alert || typeof alert !== 'object') {
    throw new InvalidDataError('El plan requiere una alerta');
  }
  if (!Array.isArray(notifications) || notifications.length === 0) {
    throw new InvalidDataError('El plan requiere al menos una notificación');
  }
  const plan = { alert, notifications };
  if (recipientContacts) {
    plan.recipientContacts = recipientContacts;
  }
  if (Array.isArray(warnings) && warnings.length > 0) {
    plan.warnings = warnings;
  }
  return plan;
};

module.exports = { createNotificationPlan };
