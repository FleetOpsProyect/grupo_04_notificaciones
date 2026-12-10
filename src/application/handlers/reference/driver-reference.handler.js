const { z } = require('zod');
const { identifier, mediumText } = require('../event-fields');
const { parseEventData } = require('../event-data');
const {
  isValidRecipientEmail,
  normalizeRecipientEmail,
} = require('../../../domain/value-objects/recipient-email');

/**
 * Eventos de referencia de G9 (topic fleetops_driver_events). No generan avisos: solo
 * actualizan driver_catalog y driver_contacts.
 *
 * Estado que implica cada evento (G9 no envía un status detallado):
 * - activated → active=true; blocked → active=false (sin motivo: documentos o médico);
 * - updated → no cambia el estado conocido (null).
 */
const DRIVER_EVENT_ACTIVE = Object.freeze({
  driver_activated_event: true,
  driver_blocked_event: false,
  driver_updated_event: null,
});

const DRIVER_REFERENCE_EVENT_TYPES = Object.freeze(Object.keys(DRIVER_EVENT_ACTIVE));

// `email` es opcional: el catálogo v10 no lo documenta y G9 lo agregó después. Un correo con
// formato inválido se descarta (no se guarda) en lugar de rechazar el evento.
const dataSchema = z
  .object({
    driver_id: identifier,
    full_name: mediumText,
    email: z.unknown().optional(),
  })
  .passthrough();

const normalizeOptionalEmail = (value) =>
  isValidRecipientEmail(value) ? normalizeRecipientEmail(value) : null;

const createDriverReferenceHandler = (eventType) => ({
  eventType,
  buildPlan(envelope) {
    const data = parseEventData(dataSchema, envelope.data, eventType);
    return {
      kind: 'driver',
      driver_id: data.driver_id,
      full_name: data.full_name,
      email: normalizeOptionalEmail(data.email),
      email_present: data.email !== undefined && data.email !== null && data.email !== '',
      active: DRIVER_EVENT_ACTIVE[eventType],
      event_type: eventType,
      event_id: envelope.event_id,
      occurred_at: new Date(envelope.occurred_at),
    };
  },
});

const DRIVER_REFERENCE_HANDLERS = Object.freeze(
  DRIVER_REFERENCE_EVENT_TYPES.map((eventType) => createDriverReferenceHandler(eventType)),
);

module.exports = {
  DRIVER_REFERENCE_HANDLERS,
  DRIVER_REFERENCE_EVENT_TYPES,
  DRIVER_EVENT_ACTIVE,
  createDriverReferenceHandler,
};
