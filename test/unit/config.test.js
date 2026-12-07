const { loadConfig } = require('../../src/config/env.schema');
const { parseEventEnvelope } = require('../../src/adapters/in/shared/event-envelope');

describe('configuración', () => {
  test('aplica valores por defecto y normaliza listas', () => {
    const config = loadConfig({});
    expect(config.port).toBe(3000);
    expect(config.email.provider).toBe('console');
    expect(config.email.smtp).toMatchObject({
      host: 'smtp.gmail.com',
      port: 587,
      secure: false,
      requireTls: true,
      user: null,
      password: null,
    });
    expect(config.email.retryDelaysMs).toEqual([30000, 120000, 600000]);
    expect(config.sqs.consumerRetryDelaysMs).toEqual([2000, 10000, 30000]);
    expect(config.sqs.maxReceiveCount).toBe(4);
    expect(config.sqs.sourceAllowlist).toEqual([]);
    expect(config.sqs.queueUrl).toBeNull();
    expect(config.outbox.retryDelaysMs).toEqual([5000, 30000, 120000]);
    expect(config.outbox.maxAttempts).toBe(4);
    expect(config.metrics).toEqual({
      refreshIntervalMs: 15000,
      queryTimeoutMs: 2000,
      cloudWatchQueueAge: { enabled: false, intervalMs: 60000 },
    });
    expect(config.recipients.MANAGEMENT).toBe('gerencia@example.invalid');
    expect(config.enableSwagger).toBe(false);
  });

  test('habilita la edad del mensaje más antiguo desde CloudWatch solo por variable', () => {
    const config = loadConfig({
      CLOUDWATCH_QUEUE_AGE_ENABLED: 'true',
      CLOUDWATCH_QUEUE_AGE_INTERVAL_MS: '120000',
    });
    expect(config.metrics.cloudWatchQueueAge).toEqual({ enabled: true, intervalMs: 120000 });
    expect(() => loadConfig({ CLOUDWATCH_QUEUE_AGE_INTERVAL_MS: '0' })).toThrow();
  });

  test('deriva OUTBOX_MAX_ATTEMPTS de los retardos y permite sobrescribirlo', () => {
    expect(loadConfig({ OUTBOX_RETRY_DELAYS_MS: '1000,2000' }).outbox.maxAttempts).toBe(3);
    expect(loadConfig({ OUTBOX_MAX_ATTEMPTS: '6' }).outbox.maxAttempts).toBe(6);
    expect(() => loadConfig({ OUTBOX_MAX_ATTEMPTS: '0' })).toThrow(
      'Configuración de entorno inválida',
    );
  });

  test('exige credenciales SMTP cuando el proveedor es smtp', () => {
    expect(() => loadConfig({ EMAIL_PROVIDER: 'smtp' })).toThrow(
      'Configuración de entorno inválida',
    );
    expect(() =>
      loadConfig({
        EMAIL_PROVIDER: 'smtp',
        SMTP_USER: 'fleetops.notificaciones@gmail.com',
      }),
    ).toThrow('Configuración de entorno inválida');
    const config = loadConfig({
      EMAIL_PROVIDER: 'smtp',
      SMTP_USER: 'fleetops.notificaciones@gmail.com',
      SMTP_PASSWORD: 'abcd efgh ijkl mnop',
    });
    expect(config.email.smtp).toMatchObject({
      host: 'smtp.gmail.com',
      port: 587,
      user: 'fleetops.notificaciones@gmail.com',
      password: 'abcdefghijklmnop',
    });
  });

  test('rechaza proveedores de correo no soportados', () => {
    expect(() => loadConfig({ EMAIL_PROVIDER: 'resend' })).toThrow(
      'Configuración de entorno inválida',
    );
  });

  test('normaliza la allowlist de dominios de correo y la deja vacía por defecto', () => {
    expect(loadConfig({}).email.recipientDomainAllowlist).toEqual([]);
    const config = loadConfig({
      EMAIL_RECIPIENT_DOMAIN_ALLOWLIST: ' Example.Invalid , flota.example.invalid ,, ',
    });
    expect(config.email.recipientDomainAllowlist).toEqual([
      'example.invalid',
      'flota.example.invalid',
    ]);
  });

  test('normaliza la allowlist de source', () => {
    const config = loadConfig({ EVENT_SOURCE_ALLOWLIST: ' Incident , Fuel ,, ' });
    expect(config.sqs.sourceAllowlist).toEqual(['incident', 'fuel']);
  });

  test('rechaza retardos inválidos', () => {
    expect(() => loadConfig({ EMAIL_RETRY_DELAYS_MS: 'abc' })).toThrow(
      'EMAIL_RETRY_DELAYS_MS contiene valores inválidos',
    );
    expect(() => loadConfig({ CONSUMER_RETRY_DELAYS_MS: '-1' })).toThrow(
      'CONSUMER_RETRY_DELAYS_MS contiene valores inválidos',
    );
  });
});

describe('sobre de evento estándar', () => {
  const validEnvelope = {
    event_id: '11111111-1111-4111-8111-111111111111',
    event_type: 'severe_incident_reported_event',
    version: 1,
    occurred_at: '2026-10-22T14:55:00.000Z',
    source: 'incident-service',
    correlation_id: '22222222-2222-4222-8222-222222222222',
    data: { incident_id: 'INC-1' },
    desconocido: 'ignorado',
  };

  test('parsea un sobre válido y genera correlation_id si falta', () => {
    const envelope = parseEventEnvelope(Buffer.from(JSON.stringify(validEnvelope)));
    expect(envelope.event_type).toBe('severe_incident_reported_event');
    expect(envelope.desconocido).toBeUndefined();
    const withoutCorrelation = parseEventEnvelope(
      Buffer.from(JSON.stringify({ ...validEnvelope, correlation_id: undefined })),
    );
    expect(withoutCorrelation.correlation_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  test('rechaza JSON inválido, UUID inválido y datos ausentes', () => {
    expect(() => parseEventEnvelope(Buffer.from('{'))).toThrow('JSON válido');
    expect(() =>
      parseEventEnvelope(Buffer.from(JSON.stringify({ ...validEnvelope, event_id: 'no-uuid' }))),
    ).toThrow('Sobre de evento inválido');
    expect(() =>
      parseEventEnvelope(Buffer.from(JSON.stringify({ ...validEnvelope, data: null }))),
    ).toThrow('Sobre de evento inválido');
    expect(() =>
      parseEventEnvelope(Buffer.from(JSON.stringify({ ...validEnvelope, version: '2' }))),
    ).not.toThrow();
  });

  test('rechaza campos del sobre que exceden la longitud máxima', () => {
    expect(() =>
      parseEventEnvelope(
        Buffer.from(JSON.stringify({ ...validEnvelope, event_type: 'x'.repeat(101) })),
      ),
    ).toThrow('Sobre de evento inválido');
    expect(() =>
      parseEventEnvelope(
        Buffer.from(JSON.stringify({ ...validEnvelope, source: 'x'.repeat(101) })),
      ),
    ).toThrow('Sobre de evento inválido');
  });

  test('rechaza event_type del atributo distinto al del sobre', () => {
    expect(() =>
      parseEventEnvelope(Buffer.from(JSON.stringify(validEnvelope)), {
        attributeEventType: 'minor_incident_reported_event',
      }),
    ).toThrow('no coincide');
  });

  test('aplica la allowlist de source solo cuando tiene valores', () => {
    const body = Buffer.from(JSON.stringify(validEnvelope));
    expect(() => parseEventEnvelope(body, { sourceAllowlist: [] })).not.toThrow();
    expect(() => parseEventEnvelope(body, { sourceAllowlist: ['INCIDENT-SERVICE'] })).not.toThrow();
    expect(() => parseEventEnvelope(body, { sourceAllowlist: ['fuel'] })).toThrow(
      'source no está permitido',
    );
  });
});
