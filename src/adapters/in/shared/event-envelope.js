const { randomUUID } = require('node:crypto');
const { z } = require('zod');
const { InvalidDataError } = require('../../../domain/errors');

const CLOUDEVENTS_SPEC_VERSION = '1.0';
const CLOUDEVENT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const RESERVED_FIRESTORE_ID = /^__.*__$/;

const eventEnvelopeSchema = z.object({
  event_id: z.string().uuid(),
  event_type: z.string().min(1).max(100),
  version: z.union([z.number(), z.string().max(20)]).optional(),
  occurred_at: z.string().refine((value) => !Number.isNaN(Date.parse(value)), {
    message: 'occurred_at debe ser ISO 8601',
  }),
  source: z.string().min(1).max(100),
  correlation_id: z.string().min(1).max(100).optional(),
  data: z.object({}).passthrough(),
});

// El id se usa como ID de documento en processed_events/{event_id} de Firestore.
const cloudEventIdSchema = z
  .string()
  .regex(CLOUDEVENT_ID_PATTERN)
  .refine((value) => value !== '.' && value !== '..' && !RESERVED_FIRESTORE_ID.test(value), {
    message: 'id no es válido como identificador de evento',
  });

const cloudEventSchema = z
  .object({
    specversion: z.literal(CLOUDEVENTS_SPEC_VERSION),
    id: cloudEventIdSchema,
    type: z.string().min(1).max(100),
    source: z.string().min(1).max(100),
    time: z.string().refine((value) => !Number.isNaN(Date.parse(value)), {
      message: 'time debe ser ISO 8601',
    }),
    datacontenttype: z
      .string()
      .max(100)
      .refine((value) => value.toLowerCase().startsWith('application/json'), {
        message: 'datacontenttype debe ser application/json',
      })
      .optional(),
    correlationid: z.string().min(1).max(100).optional(),
    correlation_id: z.string().min(1).max(100).optional(),
    data: z.object({}).passthrough(),
  })
  .passthrough();

const parseJson = (rawValue) => {
  try {
    return JSON.parse(rawValue.toString('utf8'));
  } catch {
    throw new InvalidDataError('El evento no contiene JSON válido');
  }
};

const validateWith = (schema, value) => {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new InvalidDataError(
      'Sobre de evento inválido',
      result.error.issues.map((issue) => ({
        campo: issue.path.join('.') || 'evento',
        codigo: issue.code,
      })),
    );
  }
  return result.data;
};

const isCloudEvent = (value) =>
  value !== null && typeof value === 'object' && Object.hasOwn(value, 'specversion');

const normalizeCloudEvent = (event) => ({
  event_id: event.id,
  event_type: event.type,
  version: event.specversion,
  occurred_at: event.time,
  source: event.source,
  correlation_id: event.correlationid ?? event.correlation_id,
  data: event.data,
});

const parseLegacyEnvelope = (parsed) => validateWith(eventEnvelopeSchema, parsed);

const parseCloudEvent = (parsed) => normalizeCloudEvent(validateWith(cloudEventSchema, parsed));

const assertEnvelopeRules = (envelope, { attributeEventType, sourceAllowlist }) => {
  if (attributeEventType && attributeEventType !== envelope.event_type) {
    throw new InvalidDataError('event_type del atributo no coincide con el del sobre', [
      { campo: 'event_type', codigo: 'MISMATCH' },
    ]);
  }

  const allowedSources = sourceAllowlist.map((item) => String(item).trim().toLowerCase());
  if (allowedSources.length > 0 && !allowedSources.includes(envelope.source.trim().toLowerCase())) {
    throw new InvalidDataError('source no está permitido', [
      { campo: 'source', codigo: 'SOURCE_NOT_ALLOWED' },
    ]);
  }
};

const parseEventEnvelope = (rawValue, { attributeEventType = null, sourceAllowlist = [] } = {}) => {
  const parsed = parseJson(rawValue);
  const envelope = isCloudEvent(parsed) ? parseCloudEvent(parsed) : parseLegacyEnvelope(parsed);

  assertEnvelopeRules(envelope, { attributeEventType, sourceAllowlist });

  return {
    ...envelope,
    correlation_id: envelope.correlation_id ?? randomUUID(),
  };
};

module.exports = { eventEnvelopeSchema, parseEventEnvelope };
