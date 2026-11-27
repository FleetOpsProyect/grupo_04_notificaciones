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

const driverContactToDocument = (contact) => ({
  driver_id: contact.driver_id,
  email: contact.email,
  active: contact.active,
  source: contact.source,
  updated_at: toTimestamp(contact.updated_at),
  updated_by: contact.updated_by,
});

const documentToDriverContact = (id, data) => ({
  driver_id: data.driver_id ?? id,
  email: typeof data.email === 'string' ? data.email : null,
  active: data.active === true,
  source: data.source ?? null,
  updated_at: toDate(data.updated_at),
  updated_by: data.updated_by ?? null,
});

module.exports = { driverContactToDocument, documentToDriverContact, toDate, toTimestamp };
