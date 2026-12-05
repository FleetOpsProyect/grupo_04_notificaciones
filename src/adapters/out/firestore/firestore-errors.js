const {
  DomainError,
  InvalidDataError,
  ServiceUnavailableError,
} = require('../../../domain/errors');

// gRPC INVALID_ARGUMENT (3) y sus variantes textuales según el cliente de Firestore.
const INVALID_ARGUMENT_CODES = new Set([3, 'invalid-argument', 'INVALID_ARGUMENT']);

const isInvalidArgumentError = (error) => INVALID_ARGUMENT_CODES.has(error?.code);

/**
 * F6-08: un dato rechazado por Firestore es un error de cliente (400), no una caída de la
 * dependencia (503). ServiceUnavailableError queda reservado para fallos de disponibilidad.
 * El mensaje es genérico; el error original se conserva en `cause` para diagnóstico.
 */
const toFirestoreDomainError = (error) => {
  if (error instanceof DomainError) {
    return error;
  }
  const classified = isInvalidArgumentError(error)
    ? new InvalidDataError('Datos inválidos')
    : new ServiceUnavailableError('Firestore no está disponible');
  classified.cause = error;
  return classified;
};

const guardFirestore = async (operation) => {
  try {
    return await operation();
  } catch (error) {
    throw toFirestoreDomainError(error);
  }
};

module.exports = { guardFirestore, toFirestoreDomainError, isInvalidArgumentError };
