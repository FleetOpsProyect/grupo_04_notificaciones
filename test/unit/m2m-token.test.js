const { createM2mTokenProvider } = require('../../src/adapters/out/http/m2m-token.provider');

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const createClock = (start = Date.parse('2026-12-09T15:00:00Z')) => {
  let now = start;
  return {
    now: () => new Date(now),
    advance: (ms) => {
      now += ms;
    },
  };
};

const createProvider = ({ fetchImpl, clock = createClock(), logger = null } = {}) =>
  createM2mTokenProvider({
    tokenUrl: 'https://auth.example.invalid/oauth2/token',
    clientId: 'client-id',
    clientSecret: 'client-secret',
    timeoutMs: 50,
    fetchImpl,
    clock,
    logger,
  });

describe('M2M token provider', () => {
  test('pide el token con client_credentials y Basic', async () => {
    const fetchImpl = jest.fn(async () =>
      jsonResponse(200, { access_token: 'token-1', expires_in: 3600 }),
    );
    const provider = createProvider({ fetchImpl });

    await expect(provider.getToken()).resolves.toBe('token-1');
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://auth.example.invalid/oauth2/token');
    expect(options.method).toBe('POST');
    expect(options.body).toBe('grant_type=client_credentials');
    expect(options.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    expect(options.headers.Authorization).toBe(
      `Basic ${Buffer.from('client-id:client-secret').toString('base64')}`,
    );
  });

  test('reutiliza el token hasta 5 minutos antes de expirar', async () => {
    const clock = createClock();
    let counter = 0;
    const fetchImpl = jest.fn(async () => {
      counter += 1;
      return jsonResponse(200, { access_token: `token-${counter}`, expires_in: 3600 });
    });
    const provider = createProvider({ fetchImpl, clock });

    expect(await provider.getToken()).toBe('token-1');
    clock.advance(54 * 60 * 1000);
    expect(await provider.getToken()).toBe('token-1');
    clock.advance(60 * 1000 + 1);
    expect(await provider.getToken()).toBe('token-2');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  test('con tokens cortos usa la mitad de su vida', async () => {
    const clock = createClock();
    const fetchImpl = jest.fn(async () =>
      jsonResponse(200, { access_token: 'short', expires_in: 120 }),
    );
    const provider = createProvider({ fetchImpl, clock });
    await provider.getToken();
    clock.advance(59 * 1000);
    await provider.getToken();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    clock.advance(2 * 1000);
    await provider.getToken();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  test('single-flight: llamadas concurrentes comparten una sola petición', async () => {
    let release;
    const fetchImpl = jest.fn(
      () =>
        new Promise((resolve) => {
          release = () => resolve(jsonResponse(200, { access_token: 'shared', expires_in: 3600 }));
        }),
    );
    const provider = createProvider({ fetchImpl });
    const pending = [provider.getToken(), provider.getToken(), provider.getToken()];
    release();
    await expect(Promise.all(pending)).resolves.toEqual(['shared', 'shared', 'shared']);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test('invalidate solo descarta el token vigente', async () => {
    let counter = 0;
    const fetchImpl = jest.fn(async () => {
      counter += 1;
      return jsonResponse(200, { access_token: `token-${counter}`, expires_in: 3600 });
    });
    const provider = createProvider({ fetchImpl });
    await provider.getToken();
    provider.invalidate('otro-token');
    expect(await provider.getToken()).toBe('token-1');
    provider.invalidate('token-1');
    expect(await provider.getToken()).toBe('token-2');
  });

  test('401 de Cognito produce UNAUTHORIZED y no expone el secreto', async () => {
    const logger = { error: jest.fn() };
    const provider = createProvider({
      fetchImpl: async () => jsonResponse(401, { error: 'invalid_client' }),
      logger,
    });
    const error = await provider.getToken().catch((caught) => caught);
    expect(error).toMatchObject({ name: 'ReferenceDataError', code: 'UNAUTHORIZED', status: 401 });
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('client-secret');
    expect(error.message).not.toContain('client-secret');
  });

  test('5xx produce TOKEN_ERROR y no queda cacheado', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(503, {}))
      .mockResolvedValueOnce(jsonResponse(200, { access_token: 'ok', expires_in: 3600 }));
    const provider = createProvider({ fetchImpl });
    await expect(provider.getToken()).rejects.toMatchObject({ code: 'TOKEN_ERROR' });
    await expect(provider.getToken()).resolves.toBe('ok');
  });

  test('respuesta sin access_token es INVALID_RESPONSE', async () => {
    const provider = createProvider({ fetchImpl: async () => jsonResponse(200, { foo: 1 }) });
    await expect(provider.getToken()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  test('cuerpo no JSON es INVALID_RESPONSE', async () => {
    const provider = createProvider({
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('bad json');
        },
      }),
    });
    await expect(provider.getToken()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  test('timeout y error de red', async () => {
    const timeout = createProvider({
      fetchImpl: (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          if (signal.aborted) {
            reject(signal.reason);
            return;
          }
          signal.addEventListener('abort', () => reject(signal.reason));
        }),
    });
    await expect(timeout.getToken()).rejects.toMatchObject({ code: 'TIMEOUT' });

    const network = createProvider({
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
    });
    await expect(network.getToken()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });
});
