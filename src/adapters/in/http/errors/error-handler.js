const { DomainError } = require('../../../../domain/errors');
const { formatBogotaIso } = require('../../../../application/shared/time');
const { safeErrorFields } = require('../../../../application/shared/safe-log-fields');

const STATUS_BY_CODE = Object.freeze({
  INVALID_DATA: 400,
  INVALID_PARAMETERS: 400,
  INVALID_STATE_TRANSITION: 400,
  NOTIFICATION_NOT_FOUND: 404,
  SERVICE_UNAVAILABLE: 503,
});

const MESSAGE_BY_CODE = Object.freeze({
  SERVICE_UNAVAILABLE: 'Servicio temporalmente no disponible',
  INTERNAL_ERROR: 'Error interno del servidor',
});

// F6-08: errores de cliente del parser del cuerpo (body-parser/http-errors). Se responde con un
// cuerpo genérico, sin el mensaje ni la traza del parser.
const CLIENT_ERROR_BY_STATUS = Object.freeze({
  413: {
    codigo: 'PAYLOAD_TOO_LARGE',
    mensaje: 'El cuerpo de la solicitud supera el tamaño permitido',
  },
  415: {
    codigo: 'UNSUPPORTED_MEDIA_TYPE',
    mensaje: 'Charset o codificación del contenido no soportados',
  },
});
const MALFORMED_REQUEST = Object.freeze({
  codigo: 'MALFORMED_REQUEST',
  mensaje: 'No fue posible leer el cuerpo de la solicitud',
});

const clientHttpStatusOf = (error) => {
  const status = error?.status ?? error?.statusCode;
  if (error?.expose === true && Number.isInteger(status) && status >= 400 && status < 500) {
    return status;
  }
  return null;
};

const buildErrorBody = ({ req, codigo, mensaje, errores }) => ({
  codigo,
  mensaje,
  timestamp: formatBogotaIso(new Date()),
  ruta: req.originalUrl,
  correlation_id: req.correlation_id,
  ...(errores && errores.length > 0 ? { errores } : {}),
});

const errorHandler = (logger) => (error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error?.type === 'entity.parse.failed' || error instanceof SyntaxError) {
    res.status(400).json(
      buildErrorBody({
        req,
        codigo: 'MALFORMED_JSON',
        mensaje: 'El cuerpo de la solicitud no contiene JSON válido',
      }),
    );
    return;
  }

  const clientStatus = clientHttpStatusOf(error);
  if (clientStatus !== null) {
    const known = CLIENT_ERROR_BY_STATUS[clientStatus];
    res.status(known ? clientStatus : 400).json(
      buildErrorBody({
        req,
        ...(known ?? MALFORMED_REQUEST),
      }),
    );
    return;
  }

  if (error instanceof DomainError) {
    const status = STATUS_BY_CODE[error.code] ?? 400;
    if (status >= 500) {
      logger?.error(safeErrorFields(error), 'Error de dominio no disponible');
    }
    res.status(status).json(
      buildErrorBody({
        req,
        codigo: error.code,
        mensaje: MESSAGE_BY_CODE[error.code] ?? error.message,
        errores: error.errors,
      }),
    );
    return;
  }

  logger?.error(safeErrorFields(error), 'Error no controlado');
  res.status(500).json(
    buildErrorBody({
      req,
      codigo: 'INTERNAL_ERROR',
      mensaje: MESSAGE_BY_CODE.INTERNAL_ERROR,
    }),
  );
};

const notFoundHandler = (req, res) => {
  res.status(404).json(
    buildErrorBody({
      req,
      codigo: 'NOT_FOUND',
      mensaje: 'Ruta no encontrada',
    }),
  );
};

module.exports = { errorHandler, notFoundHandler, buildErrorBody };
