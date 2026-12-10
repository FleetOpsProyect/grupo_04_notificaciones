const { createLogger } = require('../observability/logger');
const { createMetrics } = require('../observability/metrics');
const { createMetricsRefresher } = require('../observability/metrics-refresher');
const { createReadiness } = require('../observability/readiness');
const { createFirestoreClient } = require('../adapters/out/firestore/firestore.client');
const { createFirestoreUnitOfWork } = require('../adapters/out/firestore/firestore.unit-of-work');
const {
  createAlertFirestoreRepository,
} = require('../adapters/out/firestore/alert.firestore.repository');
const {
  createNotificationFirestoreRepository,
} = require('../adapters/out/firestore/notification.firestore.repository');
const {
  createNotificationRecipientFirestoreRepository,
} = require('../adapters/out/firestore/notification-recipient.firestore.repository');
const {
  createDriverContactFirestoreRepository,
} = require('../adapters/out/firestore/driver-contact.firestore.repository');
const {
  createOutboxEventFirestoreRepository,
} = require('../adapters/out/firestore/outbox-event.firestore.repository');
const {
  createProcessedEventFirestoreRepository,
} = require('../adapters/out/firestore/processed-event.firestore.repository');
const {
  createVehicleCatalogFirestoreRepository,
} = require('../adapters/out/firestore/vehicle-catalog.firestore.repository');
const {
  createDriverCatalogFirestoreRepository,
} = require('../adapters/out/firestore/driver-catalog.firestore.repository');
const {
  createReferenceFirestoreUnitOfWork,
} = require('../adapters/out/firestore/reference.unit-of-work');
const { createM2mTokenProvider } = require('../adapters/out/http/m2m-token.provider');
const { createReferenceDataClient } = require('../adapters/out/http/reference-data.client');
const { createReferenceResolver } = require('../application/services/reference-resolver');
const {
  createRemoteRecipientDirectory,
} = require('../adapters/out/directory/remote-recipient.directory');
const { createConsoleEmailSender } = require('../adapters/out/email/console-email-sender');
const { createSmtpEmailSender } = require('../adapters/out/email/smtp-email-sender');
const {
  createResilientEmailSender,
} = require('../adapters/out/email/resilient-email-sender.decorator');
const {
  createRecipientPolicyEmailSender,
} = require('../adapters/out/email/recipient-policy-email-sender.decorator');
const {
  createFirestoreRecipientDirectory,
} = require('../adapters/out/firestore/firestore-recipient.directory');
const { GetQueueAttributesCommand } = require('@aws-sdk/client-sqs');
const { createSqsClient } = require('../adapters/out/sqs/sqs.client');
const { createCloudWatchClient } = require('../adapters/out/cloudwatch/cloudwatch.client');
const {
  createCloudWatchOldestAgeReader,
} = require('../adapters/out/cloudwatch/cloudwatch-oldest-age.reader');
const { createSnsClient } = require('../adapters/out/sns/sns.client');
const { createSqsDeadLetterPublisher } = require('../adapters/out/sqs/sqs-dead-letter.publisher');
const { createSnsEventPublisher } = require('../adapters/out/sns/sns-event.publisher');
const { createSqsEventConsumer } = require('../adapters/in/sqs/sqs-event.consumer');
const { createDispatchScheduler } = require('../adapters/in/scheduler/dispatch.scheduler');
const { createOutboxScheduler } = require('../adapters/in/scheduler/outbox.scheduler');
const { createEventHandlerRegistry } = require('../application/handlers/event-handler.registry');
const {
  createProcessDomainEventUseCase,
} = require('../application/use-cases/process-domain-event.use-case');
const {
  createProcessReferenceEventUseCase,
} = require('../application/use-cases/process-reference-event.use-case');
const { createEventRouter } = require('../application/use-cases/route-event.use-case');
const {
  createReferenceHandlerRegistry,
} = require('../application/handlers/reference/reference-handler.registry');
const {
  createCreateManualNotificationUseCase,
} = require('../application/use-cases/create-manual-notification.use-case');
const {
  createGetNotificationStatusUseCase,
} = require('../application/use-cases/get-notification-status.use-case');
const {
  createListNotificationsUseCase,
} = require('../application/use-cases/list-notifications.use-case');
const {
  createGetNotificationUseCase,
} = require('../application/use-cases/get-notification.use-case');
const {
  createAcknowledgeAlertUseCase,
} = require('../application/use-cases/acknowledge-alert.use-case');
const {
  createDispatchPendingNotificationsUseCase,
} = require('../application/use-cases/dispatch-pending-notifications.use-case');
const {
  createPublishOutboxEventsUseCase,
} = require('../application/use-cases/publish-outbox-events.use-case');
const {
  createNotificationController,
} = require('../adapters/in/http/controllers/notification.controller');
const { createApp } = require('../adapters/in/http/app');
const { loadOpenApiDocument } = require('../adapters/in/http/openapi');

const systemClock = { now: () => new Date() };

// Con REFERENCE_ENRICHMENT_ENABLED=false no se instancia ningún cliente HTTP saliente.
const createReferenceComponents = ({ config, db, clock, metrics, logger }) => {
  const reference = config.reference;
  if (!reference?.enabled) {
    return { referenceClient: null, referenceResolver: null };
  }
  const tokenProvider = createM2mTokenProvider({
    tokenUrl: reference.tokenUrl,
    clientId: reference.clientId,
    clientSecret: reference.clientSecret,
    timeoutMs: reference.httpTimeoutMs,
    clock,
    logger,
  });
  const referenceClient = createReferenceDataClient({
    apiGatewayUrl: reference.apiGatewayUrl,
    tokenProvider,
    timeoutMs: reference.httpTimeoutMs,
    circuitBreakerThreshold: reference.circuitBreakerThreshold,
    circuitBreakerResetMs: reference.circuitBreakerResetMs,
    metrics,
    logger,
  });
  const referenceResolver = createReferenceResolver({
    referenceClient,
    vehicleCatalogRepository: createVehicleCatalogFirestoreRepository(db),
    driverCatalogRepository: createDriverCatalogFirestoreRepository(db),
    clock,
    metrics,
    logger,
    vehicleCacheTtlMs: reference.vehicleCacheTtlMs,
    negativeCacheTtlMs: reference.negativeCacheTtlMs,
    budgetMs: reference.enrichmentBudgetMs,
  });
  return { referenceClient, referenceResolver };
};

const createContainer = (config) => {
  const logger = createLogger({ level: config.logLevel, serviceName: config.serviceName });
  const metrics = createMetrics();
  const clock = systemClock;
  const firestore = createFirestoreClient(config);

  const alertRepository = createAlertFirestoreRepository(firestore.db);
  const notificationRepository = createNotificationFirestoreRepository(firestore.db, null, logger);
  const notificationRecipientRepository = createNotificationRecipientFirestoreRepository(
    firestore.db,
  );
  const driverContactRepository = createDriverContactFirestoreRepository(firestore.db);
  const outboxEventRepository = createOutboxEventFirestoreRepository(firestore.db);
  const unitOfWork = createFirestoreUnitOfWork(firestore.db);
  const registry = createEventHandlerRegistry();
  const { referenceClient, referenceResolver } = createReferenceComponents({
    config,
    db: firestore.db,
    clock,
    metrics,
    logger,
  });
  const recipientDirectory = createFirestoreRecipientDirectory({
    notificationRecipientRepository,
    driverContactRepository,
    fallbackRecipients: config.recipients,
    clock,
    logger,
  });
  // Creación (eventos y POST manual): si falta el correo del conductor se consulta G9.
  // Despacho, listado y detalle siguen con el directorio local.
  const creationRecipientDirectory = referenceClient
    ? createRemoteRecipientDirectory({
        localDirectory: recipientDirectory,
        referenceClient,
        driverContactRepository,
        clock,
        metrics,
        logger,
        driverCacheTtlMs: config.reference.driverCacheTtlMs,
        negativeCacheTtlMs: config.reference.negativeCacheTtlMs,
      })
    : recipientDirectory;

  let baseEmailSender;
  if (config.email.provider === 'smtp') {
    baseEmailSender = createSmtpEmailSender({
      host: config.email.smtp.host,
      port: config.email.smtp.port,
      secure: config.email.smtp.secure,
      requireTls: config.email.smtp.requireTls,
      user: config.email.smtp.user,
      pass: config.email.smtp.password,
      from: config.email.from,
      timeoutMs: config.email.timeoutMs,
    });
  } else {
    baseEmailSender = createConsoleEmailSender({ logger });
  }
  const resilientEmailSender = createResilientEmailSender({
    sender: baseEmailSender,
    timeoutMs: config.email.timeoutMs,
    circuitBreakerThreshold: config.email.circuitBreakerThreshold,
    circuitBreakerResetMs: config.email.circuitBreakerResetMs,
    metrics,
    logger,
  });
  // La política va por fuera del Circuit Breaker: un destino rechazado no cuenta como fallo
  // del proveedor ni consume intentos de envío.
  const emailSender = createRecipientPolicyEmailSender({
    sender: resilientEmailSender,
    allowedDomains: config.email.recipientDomainAllowlist ?? [],
  });

  const processDomainEvent = createProcessDomainEventUseCase({
    unitOfWork,
    registry,
    recipientDirectory: creationRecipientDirectory,
    driverContactRepository,
    referenceResolver,
    processedEventRepository: referenceResolver
      ? createProcessedEventFirestoreRepository(firestore.db)
      : null,
    clock,
    metrics,
    logger,
  });
  // Eventos de referencia de G9 por la misma notifications_queue (REFERENCE_EVENTS_ENABLED).
  const referenceEventsEnabled = config.referenceEvents?.enabled === true;
  const referenceRegistry = referenceEventsEnabled ? createReferenceHandlerRegistry() : null;
  const processReferenceEvent = referenceEventsEnabled
    ? createProcessReferenceEventUseCase({
        unitOfWork: createReferenceFirestoreUnitOfWork(firestore.db),
        registry: referenceRegistry,
        clock,
        metrics,
        logger,
      })
    : null;
  const processEvent = createEventRouter({
    processDomainEvent,
    processReferenceEvent,
    referenceRegistry,
  });
  const createManualNotification = createCreateManualNotificationUseCase({
    unitOfWork,
    recipientDirectory: creationRecipientDirectory,
    clock,
    metrics,
    logger,
  });
  const getNotificationStatus = createGetNotificationStatusUseCase({
    alertRepository,
    notificationRepository,
    clock,
  });
  const listNotifications = createListNotificationsUseCase({
    notificationRepository,
    recipientDirectory,
  });
  const getNotification = createGetNotificationUseCase({
    notificationRepository,
    recipientDirectory,
  });
  const acknowledgeAlert = createAcknowledgeAlertUseCase({ unitOfWork, clock });
  const dispatchPendingNotifications = createDispatchPendingNotificationsUseCase({
    notificationRepository,
    unitOfWork,
    recipientDirectory,
    emailSender,
    clock,
    metrics,
    logger,
    batchSize: config.dispatch.batchSize,
    leaseMs: config.dispatch.leaseMs,
    retryDelaysMs: config.email.retryDelaysMs,
    maxAttempts: config.email.maxAttempts,
  });

  const notificationController = createNotificationController({
    createManualNotification,
    getNotificationStatus,
    listNotifications,
    getNotification,
    acknowledgeAlert,
  });

  const sqsClient = createSqsClient({
    region: config.aws.region,
    endpoint: config.aws.endpoint,
    credentials: config.aws.credentials,
  });
  const snsClient = createSnsClient({
    region: config.aws.region,
    endpoint: config.aws.endpoint,
    credentials: config.aws.credentials,
  });

  const deadLetterPublisher = config.sqs.dlqUrl
    ? createSqsDeadLetterPublisher({
        sqsClient,
        dlqUrl: config.sqs.dlqUrl,
        clock,
      })
    : null;

  const eventPublisher = config.sns.notificationTopicArn
    ? createSnsEventPublisher({
        snsClient,
        topicArn: config.sns.notificationTopicArn,
      })
    : null;

  const sqsConsumer = createSqsEventConsumer({
    sqsClient,
    sqsConfig: config.sqs,
    queueUrl: config.sqs.queueUrl,
    processDomainEvent: processEvent,
    deadLetterPublisher,
    logger,
    metrics,
    sourceAllowlist: config.sqs.sourceAllowlist,
  });

  const publishOutboxEvents = createPublishOutboxEventsUseCase({
    outboxRepository: outboxEventRepository,
    eventPublisher,
    clock,
    logger,
    metrics,
    batchSize: config.outbox.batchSize,
    leaseMs: config.outbox.leaseMs,
    retryDelaysMs: config.outbox.retryDelaysMs,
    maxAttempts: config.outbox.maxAttempts,
    source: config.serviceName,
  });

  const outboxScheduler = createOutboxScheduler({
    publishOutbox: () => publishOutboxEvents(),
    intervalMs: config.outbox.intervalMs,
    logger,
  });

  const readiness = createReadiness({
    databaseCheck: () => firestore.databaseCheck(),
    brokerCheck: async () => {
      await sqsClient.send(
        new GetQueueAttributesCommand({
          QueueUrl: config.sqs.queueUrl,
          AttributeNames: ['ApproximateNumberOfMessages'],
        }),
      );
      return true;
    },
    emailProviderName: config.email.provider,
    timeoutMs: config.health.readinessTimeoutMs,
  });

  const cloudWatchQueueAge = config.metrics.cloudWatchQueueAge;
  const cloudWatchClient = cloudWatchQueueAge?.enabled
    ? createCloudWatchClient({
        region: config.aws.region,
        endpoint: config.aws.endpoint,
        credentials: config.aws.credentials,
      })
    : null;

  const metricsRefresher = createMetricsRefresher({
    sqsClient,
    queueUrl: config.sqs.queueUrl,
    dlqUrl: config.sqs.dlqUrl,
    outboxRepository: outboxEventRepository,
    metrics,
    logger,
    oldestAgeReader: cloudWatchClient
      ? createCloudWatchOldestAgeReader({ cloudWatchClient })
      : null,
    oldestAgeIntervalMs: cloudWatchQueueAge?.intervalMs,
    intervalMs: config.metrics.refreshIntervalMs,
    timeoutMs: config.metrics.queryTimeoutMs,
  });

  const app = createApp({
    notificationController,
    readiness,
    metrics,
    logger,
    enableSwagger: config.enableSwagger,
    openapiDocument: config.enableSwagger ? loadOpenApiDocument() : null,
  });

  const scheduler = createDispatchScheduler({
    dispatchPending: () => dispatchPendingNotifications(),
    intervalMs: config.dispatch.intervalMs,
    logger,
  });

  let started = false;
  let stopPromise = null;

  return {
    config,
    logger,
    metrics,
    clock,
    firestore,
    emailSender,
    unitOfWork,
    outboxEventRepository,
    notificationRecipientRepository,
    driverContactRepository,
    recipientDirectory,
    creationRecipientDirectory,
    referenceResolver,
    broker: {
      type: 'sqs',
      deadLetterPublisher,
      eventPublisher,
    },
    useCases: {
      processDomainEvent,
      processReferenceEvent,
      processEvent,
      createManualNotification,
      getNotificationStatus,
      listNotifications,
      getNotification,
      acknowledgeAlert,
      dispatchPendingNotifications,
      publishOutboxEvents,
    },
    app,
    scheduler,
    outboxScheduler,
    metricsRefresher,
    async start() {
      if (started) {
        return;
      }
      if (!config.sqs.queueUrl) {
        throw new Error('SQS_QUEUE_URL no configurado');
      }
      started = true;
      scheduler.start();
      if (eventPublisher) {
        outboxScheduler.start();
      }
      metricsRefresher.start();
      await sqsConsumer.start();
      logger.info(
        {
          email_provider: config.email.provider,
          broker_type: 'sqs',
          event_publisher_enabled: Boolean(eventPublisher),
          cloudwatch_queue_age_enabled: Boolean(cloudWatchClient),
          reference_enrichment_enabled: Boolean(referenceClient),
          reference_events_enabled: referenceEventsEnabled,
        },
        'Dependencias inicializadas',
      );
    },
    async stop() {
      if (stopPromise) {
        return stopPromise;
      }

      stopPromise = (async () => {
        const closers = [() => scheduler.stop(), () => outboxScheduler.stop()];
        if (sqsConsumer) {
          closers.push(() => sqsConsumer.stop());
        }
        closers.push(() => metricsRefresher.stop());
        closers.push(() => sqsClient.destroy());
        closers.push(() => snsClient.destroy());
        if (cloudWatchClient) {
          closers.push(() => cloudWatchClient.destroy());
        }
        if (referenceClient) {
          closers.push(() => {
            for (const breaker of referenceClient.breakers.values()) {
              breaker.shutdown();
            }
          });
        }
        closers.push(() => firestore.close());

        const results = await Promise.allSettled(closers.map((close) => close()));
        const failure = results.find((result) => result.status === 'rejected');
        if (failure) {
          throw failure.reason;
        }
      })();

      return stopPromise;
    },
  };
};

module.exports = { createContainer, systemClock };
