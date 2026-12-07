const { createMetricsRefresher } = require('../../src/observability/metrics-refresher');

const createFakeMetrics = () => ({
  queueDepth: { set: jest.fn() },
  dlqDepth: { set: jest.fn() },
  oldestMessageAge: { set: jest.fn() },
  outboxPending: { set: jest.fn() },
});

const createLogger = () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn() });

describe('MetricsRefresher', () => {
  test('actualiza los gauges con atributos reales de cola, DLQ y outbox', async () => {
    const send = jest.fn(async (command) => {
      if (command.input.QueueUrl === 'main-queue') {
        return {
          Attributes: {
            ApproximateNumberOfMessages: '5',
            ApproximateAgeOfOldestMessage: '42',
          },
        };
      }
      return {
        Attributes: {
          ApproximateNumberOfMessages: '2',
          ApproximateAgeOfOldestMessage: '7',
        },
      };
    });
    const metrics = createFakeMetrics();
    const outboxRepository = { countByStatus: jest.fn().mockResolvedValue(9) };
    const refresher = createMetricsRefresher({
      sqsClient: { send },
      queueUrl: 'main-queue',
      dlqUrl: 'dlq-queue',
      outboxRepository,
      metrics,
      logger: createLogger(),
      intervalMs: 1000,
      timeoutMs: 100,
    });

    await refresher.refresh();

    expect(metrics.queueDepth.set).toHaveBeenCalledWith(5);
    expect(metrics.dlqDepth.set).toHaveBeenCalledWith(2);
    expect(metrics.oldestMessageAge.set).toHaveBeenCalledWith({ queue: 'main' }, 42);
    expect(metrics.oldestMessageAge.set).toHaveBeenCalledWith({ queue: 'dlq' }, 7);
    expect(metrics.outboxPending.set).toHaveBeenCalledWith(9);
    expect(outboxRepository.countByStatus).toHaveBeenCalledWith('PENDING');
  });

  test('reporta 0 segundos si el broker no expone la antigüedad del mensaje', async () => {
    const send = jest.fn().mockResolvedValue({
      Attributes: { ApproximateNumberOfMessages: '1' },
    });
    const metrics = createFakeMetrics();
    const refresher = createMetricsRefresher({
      sqsClient: { send },
      queueUrl: 'main-queue',
      dlqUrl: null,
      outboxRepository: { countByStatus: jest.fn().mockResolvedValue(0) },
      metrics,
      logger: createLogger(),
      intervalMs: 1000,
      timeoutMs: 100,
    });

    await refresher.refresh();

    expect(metrics.queueDepth.set).toHaveBeenCalledWith(1);
    expect(metrics.oldestMessageAge.set).toHaveBeenCalledWith({ queue: 'main' }, 0);
  });

  test('conserva el último valor y registra warning cuando SQS falla', async () => {
    const send = jest.fn().mockRejectedValue(new Error('SQS caído'));
    const metrics = createFakeMetrics();
    const logger = createLogger();
    const refresher = createMetricsRefresher({
      sqsClient: { send },
      queueUrl: 'main-queue',
      dlqUrl: 'dlq-queue',
      outboxRepository: { countByStatus: jest.fn().mockResolvedValue(1) },
      metrics,
      logger,
      intervalMs: 1000,
      timeoutMs: 100,
    });

    await expect(refresher.refresh()).resolves.toBeUndefined();

    expect(metrics.queueDepth.set).not.toHaveBeenCalled();
    expect(metrics.dlqDepth.set).not.toHaveBeenCalled();
    expect(metrics.oldestMessageAge.set).not.toHaveBeenCalled();
    expect(metrics.outboxPending.set).toHaveBeenCalledWith(1);
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  test('conserva el último valor y registra warning cuando el conteo de Firestore falla', async () => {
    const metrics = createFakeMetrics();
    const logger = createLogger();
    const outboxRepository = {
      countByStatus: jest.fn().mockRejectedValue(new Error('Firestore caído')),
    };
    const refresher = createMetricsRefresher({
      sqsClient: { send: jest.fn() },
      queueUrl: null,
      dlqUrl: null,
      outboxRepository,
      metrics,
      logger,
      intervalMs: 1000,
      timeoutMs: 100,
    });

    await expect(refresher.refresh()).resolves.toBeUndefined();

    expect(metrics.outboxPending.set).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ error_message: 'Firestore caído' }),
      expect.stringContaining('outbox_pending'),
    );
  });

  test('aplica timeout a consultas lentas sin lanzar', async () => {
    const metrics = createFakeMetrics();
    const logger = createLogger();
    const refresher = createMetricsRefresher({
      sqsClient: { send: jest.fn(() => new Promise(() => {})) },
      queueUrl: 'main-queue',
      dlqUrl: null,
      outboxRepository: { countByStatus: () => new Promise(() => {}) },
      metrics,
      logger,
      intervalMs: 1000,
      timeoutMs: 5,
    });

    await expect(refresher.refresh()).resolves.toBeUndefined();

    expect(metrics.queueDepth.set).not.toHaveBeenCalled();
    expect(metrics.outboxPending.set).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  describe('con lector de CloudWatch', () => {
    const sqsSend = () =>
      jest.fn().mockResolvedValue({
        Attributes: { ApproximateNumberOfMessages: '3', ApproximateAgeOfOldestMessage: '99' },
      });

    test('toma la edad de CloudWatch y no la de GetQueueAttributes', async () => {
      const metrics = createFakeMetrics();
      const oldestAgeReader = jest.fn(async (url) => (url === 'main-queue' ? 640 : 5));
      const refresher = createMetricsRefresher({
        sqsClient: { send: sqsSend() },
        queueUrl: 'main-queue',
        dlqUrl: 'dlq-queue',
        outboxRepository: null,
        metrics,
        logger: createLogger(),
        oldestAgeReader,
        intervalMs: 1000,
        timeoutMs: 100,
      });

      await refresher.refresh();

      expect(metrics.queueDepth.set).toHaveBeenCalledWith(3);
      expect(oldestAgeReader).toHaveBeenCalledWith('main-queue');
      expect(oldestAgeReader).toHaveBeenCalledWith('dlq-queue');
      expect(metrics.oldestMessageAge.set).toHaveBeenCalledWith({ queue: 'main' }, 640);
      expect(metrics.oldestMessageAge.set).toHaveBeenCalledWith({ queue: 'dlq' }, 5);
      expect(metrics.oldestMessageAge.set).not.toHaveBeenCalledWith({ queue: 'main' }, 99);
    });

    test('consulta CloudWatch como máximo una vez por intervalo', async () => {
      let now = 0;
      const oldestAgeReader = jest.fn().mockResolvedValue(10);
      const refresher = createMetricsRefresher({
        sqsClient: { send: sqsSend() },
        queueUrl: 'main-queue',
        dlqUrl: null,
        outboxRepository: null,
        metrics: createFakeMetrics(),
        logger: createLogger(),
        oldestAgeReader,
        oldestAgeIntervalMs: 60000,
        now: () => now,
        intervalMs: 1000,
        timeoutMs: 100,
      });

      await refresher.refresh();
      now = 15000;
      await refresher.refresh();
      expect(oldestAgeReader).toHaveBeenCalledTimes(1);

      now = 60000;
      await refresher.refresh();
      expect(oldestAgeReader).toHaveBeenCalledTimes(2);
    });

    test('conserva el último valor si CloudWatch no tiene datos o falla', async () => {
      const metrics = createFakeMetrics();
      const logger = createLogger();
      const oldestAgeReader = jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockRejectedValueOnce(new Error('AccessDenied'));
      const refresher = createMetricsRefresher({
        sqsClient: { send: sqsSend() },
        queueUrl: 'main-queue',
        dlqUrl: 'dlq-queue',
        outboxRepository: null,
        metrics,
        logger,
        oldestAgeReader,
        intervalMs: 1000,
        timeoutMs: 100,
      });

      await expect(refresher.refresh()).resolves.toBeUndefined();

      expect(metrics.oldestMessageAge.set).not.toHaveBeenCalled();
      expect(metrics.queueDepth.set).toHaveBeenCalledWith(3);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ error_message: 'AccessDenied' }),
        expect.stringContaining('CloudWatch'),
      );
    });
  });

  test('inicia y detiene el refresco periódico sin solapar', async () => {
    jest.useFakeTimers();
    const send = jest.fn().mockResolvedValue({
      Attributes: { ApproximateNumberOfMessages: '1', ApproximateAgeOfOldestMessage: '1' },
    });
    const metrics = createFakeMetrics();
    const refresher = createMetricsRefresher({
      sqsClient: { send },
      queueUrl: 'main-queue',
      dlqUrl: null,
      outboxRepository: { countByStatus: jest.fn().mockResolvedValue(0) },
      metrics,
      logger: createLogger(),
      intervalMs: 1000,
      timeoutMs: 100,
    });

    refresher.start();
    await jest.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(2);

    refresher.start();
    await refresher.stop();
    await jest.advanceTimersByTimeAsync(3000);
    expect(send).toHaveBeenCalledTimes(2);
    jest.useRealTimers();
  });
});
