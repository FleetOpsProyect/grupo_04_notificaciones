const { RecipientEmailSource, RecipientRole } = require('../../../domain/enums');

const isUsableEmail = (value) => typeof value === 'string' && value.trim() !== '';

const createEnvRecipientDirectory = ({ recipients }) => {
  const resolveWithSource = async (role, notification = {}) => {
    if (isUsableEmail(notification?.recipient_email)) {
      return { email: notification.recipient_email, source: null };
    }
    if (role === RecipientRole.EMPLOYEE) {
      return { email: null, source: null };
    }
    const email = recipients[role] ?? null;
    return {
      email,
      source: isUsableEmail(email) ? RecipientEmailSource.ENV_FALLBACK : null,
    };
  };

  return {
    async resolve(role, notification = {}) {
      const resolution = await resolveWithSource(role, notification);
      return resolution.email;
    },
    resolveWithSource,
  };
};

module.exports = { createEnvRecipientDirectory };
