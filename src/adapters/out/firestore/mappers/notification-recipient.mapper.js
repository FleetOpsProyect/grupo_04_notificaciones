const { Timestamp } = require('firebase-admin/firestore');

const toDate = (value) => {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return value;
  }
  return typeof value.toDate === 'function' ? value.toDate() : new Date(value);
};

const toTimestamp = (value) => (value === null ? null : Timestamp.fromDate(value));

const notificationRecipientToDocument = (recipient) => ({
  role: recipient.role,
  email: recipient.email,
  active: recipient.active,
  updated_at: toTimestamp(recipient.updated_at),
  updated_by: recipient.updated_by,
});

const documentToNotificationRecipient = (id, data) => ({
  role: data.role ?? id,
  email: typeof data.email === 'string' ? data.email : null,
  active: data.active === true,
  updated_at: toDate(data.updated_at),
  updated_by: data.updated_by ?? null,
});

module.exports = {
  notificationRecipientToDocument,
  documentToNotificationRecipient,
  toDate,
  toTimestamp,
};
