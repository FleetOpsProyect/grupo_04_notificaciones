const { createReferenceDataClient } = require('../../src/adapters/out/http/reference-data.client');
const { ReferenceDataError } = require('../../src/adapters/out/http/reference-data.errors');
const { runWithContext } = require('../../src/observability/request-context');
const { createMetrics } = require('../../src/observability/metrics');

const jsonResponse = (status, body = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  body: { cancel: jest.fn(async () => {}) },
});

const createTokenProvider = () => {
  let counter = 1;
  let current = 'token-1';
  return {
    getToken: jest.fn(async () => current),
    invalidate: jest.fn((token) => {
      if (token === current) {
        counter += 1;
        current = `token-${counter}`;
      }
    }),
  };
};

const createClient = ({ fetchImpl, tokenProvider = createTokenProvider(), ...rest } = {}) => ({
  tokenProvider,
  client: createReferenceDataClient({
    apiGatewayUrl: 'https://gateway.example.invalid/prod/',
    tokenProvider,
    timeoutMs: 50,
    circuitBreakerThreshold: 3,
    circuitBreakerResetMs: 60000,
    fetchImpl,
    ...rest,
  }),
});

const metricValue = async (metrics, name, labels) => {
  const metric = await metrics.registry.getSingleMetric(name).get();
  const entry = metric.values.find((value) =>
    Object.entries(labels).every(([key, expected]) => value.labels[key] === expected),
  );
  return entry?.value ?? 0;
};

describe('reference data client', () => {
  test('GET /vehicles/{id} con Bearer, Accept y X-Correlation-Id; proyecta campos', async () => {
    const fetchImpl = jest.fn(async () =>
      jsonResponse(200, {
        vehicle_id: 'veh-1',
        plate: 'ABC123',
        brand: 'Renault',
        model: 'Logan',
        status: 'ON_ROUTE',
        deleted: false,
        notes: 'no se usa',
      }),
    );
    const { client } = createClient({ fetchImpl });

    const vehicle = await runWithContext({ correlation_id: 'corr-1' }, () =>
      client.getVehicle('veh-1'),
    );

    expect(vehicle).toEqual({
      vehicle_id: 'veh-1',
      plate: 'ABC123',
      brand: 'Renault',
      model: 'Logan',
      status: 'ON_ROUTE',
      deleted: false,
    });
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://gateway.example.invalid/prod/vehicles/veh-1');
    expect(options.method).toBe('GET');
    expect(options.headers).toEqual({
      Authorization: 'Bearer token-1',
      Accept: 'application/json',
      'X-Correlation-Id': 'corr-1',
    });
    expect(options.headers).not.toHaveProperty('X-Gateway-Secret');
  });

  test('conductor: nunca expone phone ni document_number', async () => {
    const { client } = createClient({
      fetchImpl: async () =>
        jsonResponse(200, {
          id: 'drv-1',
          full_name: 'Conductor Demo',
          document_number: '0000000000',
          phone: '0000000000',
          email: 'driver@example.invalid',
          status: 'ACTIVE',
        }),
    });
    const driver = await client.getDriver('drv-1');
    expect(driver).toEqual({
      id: 'drv-1',
      full_name: 'Conductor Demo',
      email: 'driver@example.invalid',
      status: 'ACTIVE',
    });
  });

  test('asignación usa /assignment/{id} y codifica el id', async () => {
    const fetchImpl = jest.fn(async () =>
      jsonResponse(200, { id: 'a/1', vehicle_id: 'veh-9', driver_id: 'drv-1', status: 'X' }),
    );
    const { client } = createClient({ fetchImpl });
    const assignment = await client.getAssignment('a/1');
    expect(fetchImpl.mock.calls[0][0]).toBe(
      'https://gateway.example.invalid/prod/assignment/a%2F1',
    );
    expect(assignment).toEqual({ id: 'a/1', vehicle_id: 'veh-9', driver_id: 'drv-1', status: 'X' });
  });

  test('404 devuelve null y cuenta not_found', async () => {
    const metrics = createMetrics();
    const { client } = createClient({ fetchImpl: async () => jsonResponse(404), metrics });
    await expect(client.getVehicle('missing')).resolves.toBeNull();
    expect(
      await metricValue(metrics, 'reference_http_requests_total', {
        service: 'vehicles',
        result: 'not_found',
      }),
    ).toBe(1);
  });

  test('403 renueva el token y reintenta una sola vez', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(403))
      .mockResolvedValueOnce(jsonResponse(200, { vehicle_id: 'veh-1', plate: 'ABC123' }));
    const { client, tokenProvider } = createClient({ fetchImpl });

    const vehicle = await client.getVehicle('veh-1');
    expect(vehicle.plate).toBe('ABC123');
    expect(tokenProvider.invalidate).toHaveBeenCalledWith('token-1');
    expect(fetchImpl.mock.calls[1][1].headers.Authorization).toBe('Bearer token-2');
  });

  test('segundo 403 es FORBIDDEN sin reintentar en bucle', async () => {
    const metrics = createMetrics();
    const fetchImpl = jest.fn(async () => jsonResponse(403));
    const { client } = createClient({ fetchImpl, metrics });
    await expect(client.getDriver('drv-1')).rejects.toMatchObject({
      code: 'FORBIDDEN',
      service: 'drivers',
      status: 403,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(
      await metricValue(metrics, 'reference_http_requests_total', {
        service: 'drivers',
        result: 'forbidden',
      }),
    ).toBe(1);
  });

  test('401 es UNAUTHORIZED e invalida el token', async () => {
    const { client, tokenProvider } = createClient({ fetchImpl: async () => jsonResponse(401) });
    await expect(client.getVehicle('veh-1')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(tokenProvider.invalidate).toHaveBeenCalledWith('token-1');
  });

  test('5xx es UPSTREAM_ERROR y JSON inválido es INVALID_RESPONSE', async () => {
    const { client } = createClient({ fetchImpl: async () => jsonResponse(502) });
    await expect(client.getVehicle('veh-1')).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });

    const { client: broken } = createClient({
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('bad');
        },
      }),
    });
    await expect(broken.getVehicle('veh-1')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  test('timeout y error de red', async () => {
    const hanging = (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    const { client } = createClient({ fetchImpl: hanging });
    await expect(client.getVehicle('veh-1')).rejects.toMatchObject({ code: 'TIMEOUT' });

    const { client: network } = createClient({
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
    });
    await expect(network.getVehicle('veh-1')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });

  test('respeta el signal del llamador (presupuesto del evento)', async () => {
    const controller = new AbortController();
    const { client } = createClient({
      timeoutMs: 10000,
      fetchImpl: (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          if (signal.aborted) {
            reject(signal.reason);
            return;
          }
          signal.addEventListener('abort', () => reject(signal.reason));
        }),
    });
    const pending = client.getVehicle('veh-1', { signal: controller.signal });
    controller.abort(new DOMException('budget', 'TimeoutError'));
    await expect(pending).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  test('error del token se propaga tipado', async () => {
    const tokenProvider = {
      getToken: jest.fn(async () => {
        throw new ReferenceDataError('token', { code: 'UNAUTHORIZED', service: 'token' });
      }),
      invalidate: jest.fn(),
    };
    const fetchImpl = jest.fn();
    const { client } = createClient({ fetchImpl, tokenProvider });
    await expect(client.getVehicle('veh-1')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('el Circuit Breaker se abre por servicio y no afecta a los demás', async () => {
    const metrics = createMetrics();
    const fetchImpl = jest.fn(async (url) =>
      url.includes('/vehicles/')
        ? jsonResponse(503)
        : jsonResponse(200, { id: 'drv-1', email: 'driver@example.invalid' }),
    );
    const { client } = createClient({ fetchImpl, metrics });

    for (let index = 0; index < 3; index += 1) {
      await expect(client.getVehicle('veh-1')).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
    }
    await expect(client.getVehicle('veh-1')).rejects.toMatchObject({ code: 'CIRCUIT_OPEN' });
    expect(fetchImpl.mock.calls.filter(([url]) => url.includes('/vehicles/'))).toHaveLength(3);
    await expect(client.getDriver('drv-1')).resolves.toMatchObject({ id: 'drv-1' });
    expect(
      await metricValue(metrics, 'reference_circuit_breaker_state', {
        service: 'vehicles',
        state: 'open',
      }),
    ).toBe(1);
    for (const breaker of client.breakers.values()) {
      breaker.shutdown();
    }
  });

  test('un corte por presupuesto no abre el Circuit Breaker', async () => {
    const { client } = createClient({
      timeoutMs: 10000,
      fetchImpl: (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          if (signal.aborted) {
            reject(signal.reason);
            return;
          }
          signal.addEventListener('abort', () => reject(signal.reason));
        }),
    });
    for (let index = 0; index < 5; index += 1) {
      const controller = new AbortController();
      const pending = client.getVehicle('veh-1', { signal: controller.signal });
      controller.abort(new DOMException('budget', 'TimeoutError'));
      await expect(pending).rejects.toMatchObject({ code: 'TIMEOUT' });
    }
    expect(client.breakers.get('vehicles').opened).toBe(false);
  });
});
