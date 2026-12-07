const { z } = require('zod');
const {
  ACKNOWLEDGEMENT_STATUS_VALUES,
  DELIVERY_STATUS_VALUES,
  SEVERITY_VALUES,
  TYPE_VALUES,
} = require('../../../../domain/enums');
const { InvalidDataError, InvalidParametersError } = require('../../../../domain/errors');
const { isIsoDateTime } = require('../../../../application/shared/time');
const { decodeListCursor } = require('../../../../application/shared/list-cursor');

// F6-08: un surrogate UTF-16 no emparejado no se puede codificar en UTF-8 y Firestore lo rechazaba
// como fallo de dependencia (503). Se valida antes de llegar al repositorio.
const INVALID_UNICODE = 'INVALID_UNICODE';
const wellFormed = (schema) =>
  schema.refine((value) => value.isWellFormed(), {
    message: 'El texto contiene caracteres UTF-16 no válidos',
    params: { codigo: INVALID_UNICODE },
  });

const manualNotificationSchema = z.object({
  type: z.enum(TYPE_VALUES),
  severity: z.enum(SEVERITY_VALUES),
  recipient_role: z.enum(['FLEET_ADMINISTRATOR', 'MAINTENANCE_TECHNICIAN', 'MANAGEMENT', 'DRIVER']),
  recipient_user_id: wellFormed(z.string().trim().min(1).max(128)).optional(),
  // Se conserva solo para rechazarlo de forma explícita en el caso de uso (STRIX-02/F6-01).
  recipient_email: z.unknown().optional(),
  message: wellFormed(z.string().trim().min(1).max(500)),
  reference_id: wellFormed(
    z.string().trim().min(1).max(50).regex(/^\S+$/, 'reference_id no debe contener espacios'),
  ).optional(),
});

const notificationIdSchema = z.object({
  id: z.string().uuid(),
});

const dateFilter = z
  .string()
  .refine(isIsoDateTime, 'La fecha debe ser ISO 8601 date-time con hora y offset');

const MAX_LIST_OFFSET = 10000;
const INVALID_CURSOR = 'INVALID_CURSOR';
const CURSOR_WITH_PAGE = 'CURSOR_WITH_PAGE';

const listQuerySchema = z
  .object({
    recipient_role: z
      .enum(['FLEET_ADMINISTRATOR', 'MAINTENANCE_TECHNICIAN', 'MANAGEMENT', 'EMPLOYEE', 'DRIVER'])
      .optional(),
    type: z.enum(TYPE_VALUES).optional(),
    severity: z.enum(SEVERITY_VALUES).optional(),
    delivery_status: z.enum(DELIVERY_STATUS_VALUES).optional(),
    acknowledgement_status: z.enum(ACKNOWLEDGEMENT_STATUS_VALUES).optional(),
    reference_id: wellFormed(z.string().trim().min(1).max(50)).optional(),
    date_from: dateFilter.optional(),
    date_to: dateFilter.optional(),
    page: z.preprocess(
      (value) => (value === undefined || value === '' ? 0 : Number(value)),
      z.number().int().min(0),
    ),
    size: z.preprocess(
      (value) => (value === undefined || value === '' ? 20 : Number(value)),
      z.number().int().min(1).max(100),
    ),
    // F6-02/F6-04: paginación por cursor; `next_cursor` de la respuesta anterior.
    cursor: z
      .string()
      .refine((value) => decodeListCursor(value) !== null, {
        message: 'cursor no es válido',
        params: { codigo: INVALID_CURSOR },
      })
      .optional(),
  })
  .superRefine((value, context) => {
    if (value.cursor !== undefined && value.page !== 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['cursor'],
        message: 'cursor no se combina con page',
        params: { codigo: CURSOR_WITH_PAGE },
      });
    }
    if (value.page * value.size > MAX_LIST_OFFSET) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['page'],
        message: `page * size no puede superar ${MAX_LIST_OFFSET}`,
      });
    }
  });

const issuesToErrors = (error) =>
  error.issues.map((issue) => ({
    campo: issue.path.length > 0 ? issue.path.join('.') : 'body',
    codigo: issue.params?.codigo ?? issue.code,
  }));

const parseInput = (schema, value, { ErrorClass = InvalidDataError, message } = {}) => {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ErrorClass(message ?? 'Datos inválidos', issuesToErrors(result.error));
  }
  return result.data;
};

const parseBody = (schema, value, message = 'Datos inválidos') =>
  parseInput(schema, value, { ErrorClass: InvalidDataError, message });

const parseParameters = (schema, value, message = 'Parámetros inválidos') =>
  parseInput(schema, value, { ErrorClass: InvalidParametersError, message });

module.exports = {
  manualNotificationSchema,
  notificationIdSchema,
  listQuerySchema,
  MAX_LIST_OFFSET,
  INVALID_CURSOR,
  CURSOR_WITH_PAGE,
  parseBody,
  parseParameters,
};
