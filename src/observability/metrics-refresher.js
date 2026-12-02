const { GetQueueAttributesCommand } = require('@aws-sdk/client-sqs');
const { safeErrorFields } = require('../application/shared/safe-log-fields');

const DEFAULT_REFRESH_INTERVAL_MS = 15000;
const DEFAULT_QUERY_TIMEOUT_MS = 2000;
// AWS SQS no expone ApproximateAgeOfOldestMessage como atributo de GetQueueAttributes
// (es una métrica de CloudWatch). Se solicita "All" y se usa si el broker lo incluye;
// si no, la antigüedad reportada es 0 y /metrics se mantiene estable.
const QUEUE_ATTRIBUTE_NAMES = ['All'];

const withTimeout = async (promise, timeoutMs) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('metrics query timeout')), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
};

const toNumberOrZero = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const createMetricsRefresher = ({
  sqsClient,
  queueUrl = null,
  dlqUrl = null,
  outboxRepository = null,
  metrics,
  logger,
  intervalMs = DEFAULT_REFRESH_INTERVAL_MS,
  timeoutMs = DEFAULT_QUERY_TIMEOUT_MS,
}) => {
  let timer = null;
  let running = false;
  let currentRefresh = null;

  const readQueue = async (targetUrl) => {
    const response = await withTimeout(
      sqsClient.send(
        new GetQueueAttributesCommand({
          QueueUrl: targetUrl,
          AttributeNames: QUEUE_ATTRIBUTE_NAMES,
        }),
      ),
      timeoutMs,
    );
    const attributes = response?.Attributes ?? {};
    return {
      depth: toNumberOrZero(attributes.ApproximateNumberOfMessages),
      oldestAgeSeconds: toNumberOrZero(attributes.ApproximateAgeOfOldestMessage),
    };
  };

  const refreshQueue = async ({ queue, url, depthGauge, warning }) => {
    try {
      const { depth, oldestAgeSeconds } = await readQueue(url);
      depthGauge?.set(depth);
      metrics?.oldestMessageAge?.set({ queue }, oldestAgeSeconds);
    } catch (error) {
      logger?.warn({ queue, ...safeErrorFields(error) }, warning);
    }
  };

  const refreshOutbox = async () => {
    if (typeof outboxRepository?.countByStatus !== 'function') {
      return;
    }
    try {
      const pending = await withTimeout(outboxRepository.countByStatus('PENDING'), timeoutMs);
      metrics?.outboxPending?.set(toNumberOrZero(pending));
    } catch (error) {
      logger?.warn(
        safeErrorFields(error),
        'No fue posible consultar outbox_pending; se conserva el último valor',
      );
    }
  };

  const execute = async () => {
    const jobs = [];
    if (sqsClient && queueUrl) {
      jobs.push(
        refreshQueue({
          queue: 'main',
          url: queueUrl,
          depthGauge: metrics?.queueDepth,
          warning: 'No fue posible consultar la cola principal; se conserva el último valor',
        }),
      );
    }
    if (sqsClient && dlqUrl) {
      jobs.push(
        refreshQueue({
          queue: 'dlq',
          url: dlqUrl,
          depthGauge: metrics?.dlqDepth,
          warning: 'No fue posible consultar la DLQ; se conserva el último valor',
        }),
      );
    }
    jobs.push(refreshOutbox());
    await Promise.all(jobs);
  };

  const tick = async () => {
    if (running) {
      return currentRefresh;
    }
    running = true;
    currentRefresh = execute().finally(() => {
      running = false;
    });
    return currentRefresh;
  };

  return {
    refresh: tick,
    start() {
      if (timer !== null) {
        return;
      }
      void tick();
      timer = setInterval(() => {
        void tick();
      }, intervalMs);
    },
    async stop() {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      if (currentRefresh) {
        await currentRefresh;
      }
    },
  };
};

module.exports = {
  createMetricsRefresher,
  DEFAULT_REFRESH_INTERVAL_MS,
  DEFAULT_QUERY_TIMEOUT_MS,
};
