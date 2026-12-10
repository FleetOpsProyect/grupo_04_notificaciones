/**
 * Error tipado de las dependencias de referencia (Cognito, G7, G9, G2).
 * Nunca incluye el token, el secreto ni el cuerpo de la respuesta.
 */
class ReferenceDataError extends Error {
  constructor(message, { code = 'REFERENCE_ERROR', service = null, status = null } = {}) {
    super(message);
    this.name = 'ReferenceDataError';
    this.code = code;
    this.service = service;
    this.status = status;
  }
}

const ReferenceErrorCode = Object.freeze({
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  TIMEOUT: 'TIMEOUT',
  UPSTREAM_ERROR: 'UPSTREAM_ERROR',
  INVALID_RESPONSE: 'INVALID_RESPONSE',
  CIRCUIT_OPEN: 'CIRCUIT_OPEN',
  TOKEN_ERROR: 'TOKEN_ERROR',
  NETWORK_ERROR: 'NETWORK_ERROR',
});

const isAbortError = (error) => error?.name === 'TimeoutError' || error?.name === 'AbortError';

module.exports = { ReferenceDataError, ReferenceErrorCode, isAbortError };
