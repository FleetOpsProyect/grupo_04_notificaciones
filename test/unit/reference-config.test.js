const { loadConfig } = require('../../src/config/env.schema');

const enabledEnv = {
  REFERENCE_ENRICHMENT_ENABLED: 'true',
  API_GATEWAY_URL: 'https://gateway.example.invalid/prod/',
  M2M_TOKEN_URL: 'https://auth.example.invalid/oauth2/token',
  M2M_CLIENT_ID: 'client-id',
  M2M_CLIENT_SECRET: 'client-secret',
};

describe('configuración del enriquecimiento de referencias', () => {
  test('apagado por defecto y sin exigir credenciales', () => {
    const config = loadConfig({});
    expect(config.reference).toEqual({
      enabled: false,
      apiGatewayUrl: null,
      tokenUrl: null,
      clientId: null,
      clientSecret: null,
      httpTimeoutMs: 1000,
      enrichmentBudgetMs: 2500,
      vehicleCacheTtlMs: 3600000,
      driverCacheTtlMs: 900000,
      negativeCacheTtlMs: 60000,
      circuitBreakerThreshold: 5,
      circuitBreakerResetMs: 30000,
    });
  });

  test('encendido con credenciales completas normaliza la URL del gateway', () => {
    const config = loadConfig(enabledEnv);
    expect(config.reference.enabled).toBe(true);
    expect(config.reference.apiGatewayUrl).toBe('https://gateway.example.invalid/prod');
    expect(config.reference.clientSecret).toBe('client-secret');
  });

  test.each(['API_GATEWAY_URL', 'M2M_TOKEN_URL', 'M2M_CLIENT_ID', 'M2M_CLIENT_SECRET'])(
    'encendido sin %s falla al arrancar sin exponer valores',
    (field) => {
      let error;
      try {
        loadConfig({ ...enabledEnv, [field]: '' });
      } catch (caught) {
        error = caught;
      }
      expect(error?.name).toBe('EnvironmentValidationError');
      expect(error.errors).toEqual(expect.arrayContaining([{ campo: field, codigo: 'custom' }]));
      expect(JSON.stringify(error.errors)).not.toContain('client-secret');
    },
  );

  test('rechaza URLs sin https', () => {
    expect(() =>
      loadConfig({ ...enabledEnv, API_GATEWAY_URL: 'http://gateway.example.invalid' }),
    ).toThrow('Configuración de entorno inválida');
  });

  test('acepta http hacia loopback solo fuera de producción (simulación local)', () => {
    const local = {
      ...enabledEnv,
      API_GATEWAY_URL: 'http://127.0.0.1:4010',
      M2M_TOKEN_URL: 'http://localhost:4010/oauth2/token',
    };
    expect(loadConfig({ ...local, NODE_ENV: 'development' }).reference.apiGatewayUrl).toBe(
      'http://127.0.0.1:4010',
    );
    expect(() => loadConfig({ ...local, NODE_ENV: 'production' })).toThrow(
      'Configuración de entorno inválida',
    );
    expect(() =>
      loadConfig({ ...enabledEnv, NODE_ENV: 'development', M2M_TOKEN_URL: 'ftp://localhost/x' }),
    ).toThrow('Configuración de entorno inválida');
  });
});
