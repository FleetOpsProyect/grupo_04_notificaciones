const { toDate, toTimestamp } = require('./driver-contact.mapper');

const text = (value) => (typeof value === 'string' && value !== '' ? value : null);

const vehicleCatalogToDocument = (entry) => ({
  vehicle_id: entry.vehicle_id,
  plate: entry.plate ?? null,
  brand: entry.brand ?? null,
  model: entry.model ?? null,
  status: entry.status ?? null,
  deleted: entry.deleted === true,
  source: entry.source ?? 'HTTP',
  fetched_at: toTimestamp(entry.fetched_at ?? null),
  updated_at: toTimestamp(entry.updated_at ?? null),
});

const documentToVehicleCatalog = (id, data) => ({
  vehicle_id: data.vehicle_id ?? id,
  plate: text(data.plate),
  brand: text(data.brand),
  model: text(data.model),
  status: text(data.status),
  deleted: data.deleted === true,
  source: data.source ?? null,
  fetched_at: toDate(data.fetched_at),
  updated_at: toDate(data.updated_at),
});

module.exports = { vehicleCatalogToDocument, documentToVehicleCatalog };
