const request = require('supertest');
const { config: baseConfig } = require('../../src/config/env');

const mockChain = {
  where: jest.fn(() => mockChain),
  orderBy: jest.fn(() => mockChain),
  limit: jest.fn(() => mockChain),
  offset: jest.fn(() => mockChain),
  get: jest.fn().mockResolvedValue({ docs: [] }),
  count: jest.fn(() => ({
    get: jest.fn().mockResolvedValue({ data: () => ({ count: 0 }) }),
  })),
  doc: jest.fn(() => mockChain),
  set: jest.fn().mockResolvedValue(),
  update: jest.fn().mockResolvedValue(),
  delete: jest.fn().mockResolvedValue(),
};

const mockFirestore = {
  db: {
    collection: jest.fn(() => mockChain),
    runTransaction: jest.fn(),
  },
  databaseCheck: jest.fn().mockResolvedValue(),
  close: jest.fn().mockResolvedValue(),
};

jest.mock('../../src/adapters/out/firestore/firestore.client', () => ({
  createFirestoreClient: jest.fn(() => mockFirestore),
}));
const mockSqsClient = { send: jest.fn().mockResolvedValue({}), destroy: jest.fn() };
const mockSnsClient = { send: jest.fn().mockResolvedValue({}), destroy: jest.fn() };
const mockConsumer = { start: jest.fn().mockResolvedValue(), stop: jest.fn().mockResolvedValue() };

jest.mock('../../src/adapters/out/sqs/sqs.client', () => ({
  createSqsClient: jest.fn(() => mockSqsClient),
}));
jest.mock('../../src/adapters/out/sns/sns.client', () => ({
  createSnsClient: jest.fn(() => mockSnsClient),
}));
jest.mock('../../src/adapters/in/sqs/sqs-event.consumer', () => ({
  createSqsEventConsumer: jest.fn(() => mockConsumer),
}));
const mockCloudWatchClient = {
  send: jest.fn().mockResolvedValue({ Datapoints: [] }),
  destroy: jest.fn(),
};
jest.mock('../../src/adapters/out/cloudwatch/cloudwatch.client', () => ({
  createCloudWatchClient: jest.fn(() => mockCloudWatchClient),
}));

const { createContainer } = require('../../src/config/composition-root');
const { createCloudWatchClient } = require('../../src/adapters/out/cloudwatch/cloudwatch.client');
const { createFirestoreClient } = require('../../src/adapters/out/firestore/firestore.client');
const { createSqsClient } = require('../../src/adapters/out/sqs/sqs.client');
const { createSqsEventConsumer } = require('../../src/adapters/in/sqs/sqs-event.consumer');

const buildConfig = (overrides = {}) => ({
  ...baseConfig,
  logLevel: 'silent',
  sqs: { ...baseConfig.sqs, queueUrl: 'http://localhost/queue', dlqUrl: null },
  sns: { notificationTopicArn: null },
  dispatch: { ...baseConfig.dispatch, intervalMs: 60000 },
  enableSwagger: false,
  ...overrides,
});

describe('Ciclo de vida del contenedor', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFirestore.databaseCheck.mockResolvedValue();
    mockFirestore.close.mockResolvedValue();
    mockChain.get.mockResolvedValue({ docs: [] });
  });

  test('arranca con SQS, responde readiness y cierra recursos', async () => {
    const container = createContainer(buildConfig());

    await container.start();
    await new Promise((resolve) => setImmediate(resolve));

    expect(createSqsClient).toHaveBeenCalled();
    expect(createSqsEventConsumer).toHaveBeenCalled();
    expect(mockConsumer.start).toHaveBeenCalled();

    const ready = await request(container.app).get('/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('READY');
    expect(ready.body.checks.database.status).toBe('UP');
    expect(ready.body.checks.broker).toEqual({ status: 'UP' });

    await container.stop();

    expect(mockFirestore.close).toHaveBeenCalledTimes(1);
  });

  test('arranca aunque Firestore no responda y reporta NOT_READY', async () => {
    mockFirestore.databaseCheck.mockRejectedValue(new Error('firestore caído'));
    const container = createContainer(buildConfig());

    await expect(container.start()).resolves.toBeUndefined();
    await new Promise((resolve) => setImmediate(resolve));

    const ready = await request(container.app).get('/ready');
    expect(ready.status).toBe(503);
    expect(ready.body.status).toBe('NOT_READY');
    expect(ready.body.checks.database.status).toBe('DOWN');
    expect(ready.body.checks.broker).toEqual({ status: 'UP' });

    await container.stop();
  });

  test('el remitente de correo aplica la política de destinatarios', async () => {
    const container = createContainer(buildConfig());

    await expect(
      container.emailSender.send({
        to: 'destino-elegido@example.invalid',
        subject: 'Asunto',
        text: 'Cuerpo',
        notificationId: 'notif-1',
        recipientEmailSource: 'MANUAL',
      }),
    ).rejects.toMatchObject({ code: 'RECIPIENT_NOT_ALLOWED', transient: false });

    await container.stop();
  });

  test('no usa CloudWatch si CLOUDWATCH_QUEUE_AGE_ENABLED está desactivado', async () => {
    const container = createContainer(buildConfig());

    await container.start();
    await container.metricsRefresher.refresh();
    await container.stop();

    expect(createCloudWatchClient).not.toHaveBeenCalled();
    expect(mockCloudWatchClient.send).not.toHaveBeenCalled();
  });

  test('consulta la edad del mensaje en CloudWatch cuando está habilitado', async () => {
    const container = createContainer(
      buildConfig({
        metrics: {
          ...baseConfig.metrics,
          cloudWatchQueueAge: { enabled: true, intervalMs: 60000 },
        },
      }),
    );

    await container.start();
    await container.metricsRefresher.refresh();
    await container.stop();

    expect(createCloudWatchClient).toHaveBeenCalledWith(
      expect.objectContaining({ region: baseConfig.aws.region }),
    );
    expect(mockCloudWatchClient.send).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          MetricName: 'ApproximateAgeOfOldestMessage',
          Dimensions: [{ Name: 'QueueName', Value: 'queue' }],
        }),
      }),
    );
    expect(mockCloudWatchClient.destroy).toHaveBeenCalledTimes(1);
  });

  test('no arranca dos veces y el cierre es idempotente', async () => {
    const container = createContainer(buildConfig());

    await container.start();
    await container.start();
    await container.stop();
    await container.stop();

    expect(createFirestoreClient).toHaveBeenCalledTimes(1);
    expect(mockFirestore.close).toHaveBeenCalledTimes(1);
    expect(mockConsumer.stop).toHaveBeenCalledTimes(1);
  });
  test('con el enriquecimiento apagado no instancia clientes HTTP', () => {
    const container = createContainer(buildConfig());
    expect(container.referenceResolver).toBeNull();
    expect(container.creationRecipientDirectory).toBe(container.recipientDirectory);
  });

  test('con el enriquecimiento encendido cablea resolver y directorio remoto', async () => {
    const container = createContainer(
      buildConfig({
        reference: {
          ...baseConfig.reference,
          enabled: true,
          apiGatewayUrl: 'https://gateway.example.invalid',
          tokenUrl: 'https://auth.example.invalid/oauth2/token',
          clientId: 'client-id',
          clientSecret: 'client-secret',
        },
      }),
    );
    expect(typeof container.referenceResolver.enrich).toBe('function');
    expect(container.creationRecipientDirectory).not.toBe(container.recipientDirectory);
    await container.start();
    await container.stop();
  });

  test('con REFERENCE_EVENTS_ENABLED apagado el consumidor usa processDomainEvent', () => {
    const container = createContainer(buildConfig());
    expect(container.useCases.processReferenceEvent).toBeNull();
    expect(container.useCases.processEvent).toBe(container.useCases.processDomainEvent);
    expect(createSqsEventConsumer).toHaveBeenCalledWith(
      expect.objectContaining({ processDomainEvent: container.useCases.processDomainEvent }),
    );
  });

  test('con REFERENCE_EVENTS_ENABLED encendido enruta G9 al flujo de referencia', async () => {
    const container = createContainer(buildConfig({ referenceEvents: { enabled: true } }));
    expect(typeof container.useCases.processReferenceEvent).toBe('function');
    expect(container.useCases.processEvent).not.toBe(container.useCases.processDomainEvent);
    expect(createSqsEventConsumer).toHaveBeenCalledWith(
      expect.objectContaining({ processDomainEvent: container.useCases.processEvent }),
    );
    mockFirestore.db.runTransaction.mockImplementationOnce(async (work) =>
      work({
        get: jest.fn(async () => ({ exists: false })),
        set: jest.fn(),
      }),
    );
    await expect(
      container.useCases.processEvent({
        event_id: '00000000-0000-4000-9000-000000000001',
        event_type: 'driver_activated_event',
        occurred_at: '2026-12-08T10:00:00Z',
        source: 'driver',
        correlation_id: 'corr-1',
        data: { driver_id: 'driver-1', full_name: 'Demo', email: 'demo@example.com' },
      }),
    ).resolves.toMatchObject({ status: 'processed', driver_id: 'driver-1' });
  });
});
