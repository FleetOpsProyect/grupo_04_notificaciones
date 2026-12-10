const { toDate, toTimestamp } = require('./driver-contact.mapper');

const text = (value) => (typeof value === 'string' && value !== '' ? value : null);
const flag = (value) => (typeof value === 'boolean' ? value : null);

// Sin correo, teléfono ni documento: el correo vive solo en driver_contacts.
const driverCatalogToDocument = (entry) => ({
  driver_id: entry.driver_id,
  full_name: entry.full_name ?? null,
  active: flag(entry.active),
  last_event_type: entry.last_event_type ?? null,
  last_event_id: entry.last_event_id ?? null,
  last_event_at: toTimestamp(entry.last_event_at ?? null),
  synced_at: toTimestamp(entry.synced_at ?? null),
  updated_at: toTimestamp(entry.updated_at ?? null),
});

const documentToDriverCatalog = (id, data) => ({
  driver_id: data.driver_id ?? id,
  full_name: text(data.full_name),
  active: flag(data.active),
  last_event_type: text(data.last_event_type),
  last_event_id: text(data.last_event_id),
  last_event_at: toDate(data.last_event_at),
  synced_at: toDate(data.synced_at),
  updated_at: toDate(data.updated_at),
});

module.exports = { driverCatalogToDocument, documentToDriverCatalog };
