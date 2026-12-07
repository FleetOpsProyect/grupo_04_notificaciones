const {
  MAX_CURSOR_LENGTH,
  compareListOrder,
  decodeListCursor,
  encodeListCursor,
  isAfterCursor,
} = require('../../src/application/shared/list-cursor');
const {
  CURSOR_WITH_PAGE,
  INVALID_CURSOR,
  listQuerySchema,
  parseParameters,
} = require('../../src/adapters/in/http/schemas/notification.schemas');
const { InvalidParametersError } = require('../../src/domain/errors');

const CREATED_AT = new Date('2026-12-06T15:00:00.000Z');
const encodeRaw = (payload) => Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');

describe('cursor del listado (F6-02/F6-04)', () => {
  test('codifica y decodifica la posición del último elemento', () => {
    const cursor = encodeListCursor({ created_at: CREATED_AT, notification_id: 'notification-1' });

    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeListCursor(cursor)).toEqual({
      created_at: CREATED_AT,
      notification_id: 'notification-1',
    });
  });

  test.each([
    ['vacío', ''],
    ['no base64url', 'abc$%'],
    ['no JSON', Buffer.from('hola').toString('base64url')],
    ['arreglo', encodeRaw(['2026-12-06T15:00:00.000Z', 'n-1'])],
    ['fecha no canónica', encodeRaw({ t: '2026-12-06T10:00:00-05:00', id: 'n-1' })],
    ['fecha imposible', encodeRaw({ t: '2026-02-30T15:00:00.000Z', id: 'n-1' })],
    ['id con barra', encodeRaw({ t: '2026-12-06T15:00:00.000Z', id: 'a/b' })],
    ['id ausente', encodeRaw({ t: '2026-12-06T15:00:00.000Z' })],
    ['demasiado largo', 'a'.repeat(MAX_CURSOR_LENGTH + 1)],
  ])('rechaza un cursor %s', (_, value) => {
    expect(decodeListCursor(value)).toBeNull();
  });

  test('ordena por fecha descendente y desempata por notification_id descendente', () => {
    const older = { created_at: new Date('2026-12-06T14:00:00.000Z'), notification_id: 'z' };
    const sameDateLow = { created_at: CREATED_AT, notification_id: 'a' };
    const sameDateHigh = { created_at: CREATED_AT, notification_id: 'b' };

    expect([older, sameDateLow, sameDateHigh].sort(compareListOrder)).toEqual([
      sameDateHigh,
      sameDateLow,
      older,
    ]);
    expect(isAfterCursor(sameDateLow, sameDateHigh)).toBe(true);
    expect(isAfterCursor(sameDateHigh, sameDateHigh)).toBe(false);
    expect(isAfterCursor(sameDateHigh, sameDateLow)).toBe(false);
  });
});

describe('parámetro cursor del listado', () => {
  const parseError = (query) => {
    try {
      parseParameters(listQuerySchema, query);
    } catch (error) {
      return error;
    }
    return null;
  };

  test('acepta un cursor emitido por el servicio', () => {
    const cursor = encodeListCursor({ created_at: CREATED_AT, notification_id: 'n-1' });

    expect(parseParameters(listQuerySchema, { cursor, size: '5' })).toMatchObject({
      cursor,
      page: 0,
      size: 5,
    });
  });

  test('rechaza un cursor inválido con 400 INVALID_CURSOR', () => {
    const error = parseError({ cursor: 'no-es-un-cursor' });

    expect(error).toBeInstanceOf(InvalidParametersError);
    expect(error.errors).toContainEqual({ campo: 'cursor', codigo: INVALID_CURSOR });
  });

  test('rechaza combinar cursor con page', () => {
    const cursor = encodeListCursor({ created_at: CREATED_AT, notification_id: 'n-1' });
    const error = parseError({ cursor, page: '2' });

    expect(error).toBeInstanceOf(InvalidParametersError);
    expect(error.errors).toContainEqual({ campo: 'cursor', codigo: CURSOR_WITH_PAGE });
  });
});
