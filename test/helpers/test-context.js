const { createInMemoryUnitOfWork } = require('./in-memory');
const {
  createEventHandlerRegistry,
} = require('../../src/application/handlers/event-handler.registry');
const {
  createProcessDomainEventUseCase,
} = require('../../src/application/use-cases/process-domain-event.use-case');
const {
  createCreateManualNotificationUseCase,
} = require('../../src/application/use-cases/create-manual-notification.use-case');
const {
  createGetNotificationStatusUseCase,
} = require('../../src/application/use-cases/get-notification-status.use-case');
const {
  createListNotificationsUseCase,
} = require('../../src/application/use-cases/list-notifications.use-case');
const {
  createGetNotificationUseCase,
} = require('../../src/application/use-cases/get-notification.use-case');
const {
  createAcknowledgeAlertUseCase,
} = require('../../src/application/use-cases/acknowledge-alert.use-case');
const {
  createDispatchPendingNotificationsUseCase,
} = require('../../src/application/use-cases/dispatch-pending-notifications.use-case');
const {
  createPublishOutboxEventsUseCase,
} = require('../../src/application/use-cases/publish-outbox-events.use-case');
const {
  createFirestoreRecipientDirectory,
} = require('../../src/adapters/out/firestore/firestore-recipient.directory');
const {
  createRemoteRecipientDirectory,
} = require('../../src/adapters/out/directory/remote-recipient.directory');
const { createReferenceResolver } = require('../../src/application/services/reference-resolver');

/**
 * Cliente de referencia falso (G7/G9/G2). Cada mapa: id → respuesta proyectada,
 * null (404) o un Error (fallo). Registra las llamadas para verificar que no hubo HTTP.
 */
const createFakeReferenceClient = ({ vehicles = {}, drivers = {}, assignments = {} } = {}) => {
  const calls = [];
  const answer = (kind, table, id) => {
    calls.push({ kind, id });
    const value = Object.prototype.hasOwnProperty.call(table, id) ? table[id] : null;
    if (value instanceof Error) {
      return Promise.reject(value);
    }
    return Promise.resolve(value);
  };
  return {
    calls,
    getVehicle: jest.fn((id) => answer('vehicle', vehicles, id)),
    getDriver: jest.fn((id) => answer('driver', drivers, id)),
    getAssignment: jest.fn((id) => answer('assignment', assignments, id)),
  };
};

const FIXED_NOW = new Date('2026-10-22T15:00:00.000Z');

const createFixedClock = (value = FIXED_NOW) => ({
  now: () => new Date(value.getTime()),
});

const createSilentLogger = () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
});

const createTestMetrics = () => ({
  notificationsCreated: { inc: jest.fn() },
  deliveryTotal: { inc: jest.fn() },
  eventsProcessed: { inc: jest.fn() },
  dlqMessages: { inc: jest.fn() },
  notificationsCreatedByEvent: { inc: jest.fn() },
  outboxDead: { inc: jest.fn() },
  manualNotificationsRejected: { inc: jest.fn() },
  referenceHttpRequests: { inc: jest.fn() },
  referenceCache: { inc: jest.fn() },
  referenceEnrichmentFallback: { inc: jest.fn() },
  recipientEmailResolution: { inc: jest.fn() },
  setCircuitBreakerState: jest.fn(),
});

const createTestContext = ({
  clock = createFixedClock(),
  emailSender = { send: jest.fn().mockResolvedValue({ provider_message_id: 'provider-1' }) },
  eventPublisher = { publish: jest.fn().mockResolvedValue() },
  metrics = createTestMetrics(),
  logger = createSilentLogger(),
  unitOfWork = createInMemoryUnitOfWork(),
  recipients = {
    FLEET_ADMINISTRATOR: 'admin@example.com',
    MAINTENANCE_TECHNICIAN: 'tecnico@example.com',
    MANAGEMENT: 'gerencia@example.com',
  },
  referenceClient = null,
  referenceOptions = {},
} = {}) => {
  let sequence = 0;
  const idGenerator = () => {
    sequence += 1;
    return `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
  };
  const registry = createEventHandlerRegistry();
  const repositories = unitOfWork.repositories;
  const recipientDirectory = createFirestoreRecipientDirectory({
    notificationRecipientRepository: repositories.notificationRecipients,
    driverContactRepository: repositories.driverContacts,
    fallbackRecipients: recipients,
    clock,
    logger,
    ttlMs: 0,
  });
  const referenceResolver = referenceClient
    ? createReferenceResolver({
        referenceClient,
        vehicleCatalogRepository: repositories.vehicleCatalog,
        driverCatalogRepository: repositories.driverCatalog,
        clock,
        metrics,
        logger,
        ...referenceOptions,
      })
    : null;
  const creationRecipientDirectory = referenceClient
    ? createRemoteRecipientDirectory({
        localDirectory: recipientDirectory,
        referenceClient,
        driverContactRepository: repositories.driverContacts,
        clock,
        metrics,
        logger,
        ...referenceOptions,
      })
    : recipientDirectory;

  const processDomainEvent = createProcessDomainEventUseCase({
    unitOfWork,
    registry,
    recipientDirectory: creationRecipientDirectory,
    driverContactRepository: repositories.driverContacts,
    referenceResolver,
    processedEventRepository: referenceResolver ? repositories.processedEvents : null,
    clock,
    metrics,
    logger,
    idGenerator,
  });
  const createManualNotification = createCreateManualNotificationUseCase({
    unitOfWork,
    recipientDirectory: creationRecipientDirectory,
    clock,
    metrics,
    logger,
    idGenerator,
  });
  const getNotificationStatus = createGetNotificationStatusUseCase({
    alertRepository: repositories.alerts,
    notificationRepository: repositories.notifications,
    clock,
  });
  const listNotifications = createListNotificationsUseCase({
    notificationRepository: repositories.notifications,
    recipientDirectory,
  });
  const getNotification = createGetNotificationUseCase({
    notificationRepository: repositories.notifications,
    recipientDirectory,
  });
  const acknowledgeAlert = createAcknowledgeAlertUseCase({ unitOfWork, clock });
  const dispatchPendingNotifications = createDispatchPendingNotificationsUseCase({
    notificationRepository: repositories.notifications,
    unitOfWork,
    recipientDirectory,
    emailSender,
    clock,
    metrics,
    logger,
    batchSize: 20,
    leaseMs: 60000,
    retryDelaysMs: [30000, 120000, 600000],
    maxAttempts: 4,
  });
  const publishOutboxEvents = createPublishOutboxEventsUseCase({
    outboxRepository: repositories.outboxEvents,
    eventPublisher,
    clock,
    logger,
    metrics,
    batchSize: 20,
    leaseMs: 30000,
    retryDelaysMs: [5000, 30000, 120000],
  });

  return {
    clock,
    emailSender,
    eventPublisher,
    metrics,
    logger,
    unitOfWork,
    state: unitOfWork.state,
    repositories,
    recipientDirectory,
    creationRecipientDirectory,
    referenceResolver,
    referenceClient,
    registry,
    useCases: {
      processDomainEvent,
      createManualNotification,
      getNotificationStatus,
      listNotifications,
      getNotification,
      acknowledgeAlert,
      dispatchPendingNotifications,
      publishOutboxEvents,
    },
  };
};

const eventEnvelope = (overrides = {}) => ({
  event_id: '11111111-1111-4111-8111-111111111111',
  event_type: 'severe_incident_reported_event',
  version: 1,
  occurred_at: '2026-10-22T14:55:00.000Z',
  source: 'incident-service',
  correlation_id: '22222222-2222-4222-8222-222222222222',
  data: {
    incident_id: 'INC-001',
    assignment_id: 'ASG-001',
    vehicle_id: 'VEH-001',
    driver_id: 'DRV-001',
    severity: 'severe',
    description: 'Choque',
    reported_at: '2026-10-22T14:50:00.000Z',
  },
  ...overrides,
});

module.exports = {
  FIXED_NOW,
  createFixedClock,
  createSilentLogger,
  createTestMetrics,
  createTestContext,
  createFakeReferenceClient,
  eventEnvelope,
};
