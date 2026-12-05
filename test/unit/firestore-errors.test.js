const {
  guardFirestore,
  toFirestoreDomainError,
} = require('../../src/adapters/out/firestore/firestore-errors');
const {
  createFirestoreUnitOfWork,
} = require('../../src/adapters/out/firestore/firestore.unit-of-work');
const {
  createNotificationFirestoreRepository,
} = require('../../src/adapters/out/firestore/notification.firestore.repository');
const {
  createDriverContactFirestoreRepository,
} = require('../../src/adapters/out/firestore/driver-contact.firestore.repository');
const {
  InvalidDataError,
  NotificationNotFoundError,
  ServiceUnavailableError,
} = require('../../src/domain/errors');

const grpcError = (code, message = 'detalle interno de Firestore') =>
  Object.assign(new Error(message), { code });

describe('clasificación de errores de Firestore (F6-08)', () => {
  test.each([3, 'invalid-argument', 'INVALID_ARGUMENT'])(
    'traduce INVALID_ARGUMENT (%s) a InvalidDataError genérico',
    (code) => {
      const source = grpcError(code);
      const error = toFirestoreDomainError(source);

      expect(error).toBeInstanceOf(InvalidDataError);
      expect(error.code).toBe('INVALID_DATA');
      expect(error.message).not.toContain('detalle interno');
      expect(error.cause).toBe(source);
    },
  );

  test.each([14, 4, 'unavailable', undefined])(
    'reserva ServiceUnavailableError para fallos de disponibilidad (%s)',
    (code) => {
      const source = grpcError(code);
      const error = toFirestoreDomainError(source);

      expect(error).toBeInstanceOf(ServiceUnavailableError);
      expect(error.cause).toBe(source);
    },
  );

  test('conserva los errores de dominio', () => {
    const domainError = new NotificationNotFoundError('id-1');
    expect(toFirestoreDomainError(domainError)).toBe(domainError);
  });

  test('guardFirestore devuelve el resultado o lanza el error clasificado', async () => {
    await expect(guardFirestore(async () => 'ok')).resolves.toBe('ok');
    await expect(
      guardFirestore(async () => {
        throw grpcError(3);
      }),
    ).rejects.toBeInstanceOf(InvalidDataError);
  });

  test('la unidad de trabajo distingue dato inválido de Firestore caído', async () => {
    const invalidDb = { runTransaction: jest.fn().mockRejectedValue(grpcError(3)) };
    await expect(createFirestoreUnitOfWork(invalidDb).run(jest.fn())).rejects.toBeInstanceOf(
      InvalidDataError,
    );

    const downDb = { runTransaction: jest.fn().mockRejectedValue(grpcError(14)) };
    await expect(createFirestoreUnitOfWork(downDb).run(jest.fn())).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
  });

  test('los repositorios aplican la misma clasificación', async () => {
    const countGet = jest.fn().mockRejectedValue(grpcError(3));
    const notifications = createNotificationFirestoreRepository({
      collection: jest.fn(() => ({ count: () => ({ get: countGet }) })),
    });
    await expect(notifications.countAll()).rejects.toBeInstanceOf(InvalidDataError);

    const contacts = createDriverContactFirestoreRepository({
      collection: jest.fn(() => ({
        doc: jest.fn(() => ({ get: jest.fn().mockRejectedValue(grpcError(14)) })),
      })),
    });
    await expect(contacts.findById('DRV-1')).rejects.toBeInstanceOf(ServiceUnavailableError);
  });
});
