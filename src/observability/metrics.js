const client = require('prom-client');

const createMetrics = ({ registry = new client.Registry() } = {}) => {
  client.collectDefaultMetrics({ register: registry });

  const notificationsCreated = new client.Counter({
    name: 'notifications_created_total',
    help: 'Alertas creadas por tipo y severidad',
    labelNames: ['type', 'severity'],
    registers: [registry],
  });
  const deliveryTotal = new client.Counter({
    name: 'notifications_delivery_total',
    help: 'Resultado de los intentos de envío',
    labelNames: ['result'],
    registers: [registry],
  });
  const eventsProcessed = new client.Counter({
    name: 'events_processed_total',
    help: 'Eventos procesados por tipo y resultado',
    labelNames: ['event_type', 'result'],
    registers: [registry],
  });
  const dlqMessages = new client.Counter({
    name: 'dlq_messages_total',
    help: 'Mensajes enviados a la DLQ',
    labelNames: ['reason'],
    registers: [registry],
  });
  const circuitBreakerState = new client.Gauge({
    name: 'notification_circuit_breaker_state',
    help: 'Estado actual del Circuit Breaker de correo',
    labelNames: ['state'],
    registers: [registry],
  });
  const httpRequests = new client.Counter({
    name: 'http_requests_total',
    help: 'Peticiones HTTP por método, ruta y estado',
    labelNames: ['method', 'route', 'status'],
    registers: [registry],
  });
  const httpDuration = new client.Histogram({
    name: 'http_request_duration_seconds',
    help: 'Duración de peticiones HTTP',
    labelNames: ['method', 'route', 'status'],
    buckets: [0.01, 0.05, 0.1, 0.3, 0.5, 1, 2, 5],
    registers: [registry],
  });
  const queueDepth = new client.Gauge({
    name: 'queue_depth',
    help: 'Mensajes aproximados disponibles en la cola principal',
    registers: [registry],
  });
  const dlqDepth = new client.Gauge({
    name: 'dlq_depth',
    help: 'Mensajes aproximados disponibles en la DLQ',
    registers: [registry],
  });
  const oldestMessageAge = new client.Gauge({
    name: 'oldest_message_age_seconds',
    help: 'Antigüedad del mensaje más antiguo por cola (CloudWatch si CLOUDWATCH_QUEUE_AGE_ENABLED=true; si no, mejor esfuerzo con 0)',
    labelNames: ['queue'],
    registers: [registry],
  });
  const outboxPending = new client.Gauge({
    name: 'outbox_pending',
    help: 'Eventos de outbox en estado PENDING',
    registers: [registry],
  });
  const notificationsCreatedByEvent = new client.Counter({
    name: 'notifications_created_by_event_total',
    help: 'Notificaciones creadas a partir de eventos de dominio por tipo de evento',
    labelNames: ['event_type'],
    registers: [registry],
  });
  const outboxDead = new client.Counter({
    name: 'outbox_dead_total',
    help: 'Eventos de outbox agotados y marcados como DEAD por tipo de evento',
    labelNames: ['event_type'],
    registers: [registry],
  });

  const manualNotificationsRejected = new client.Counter({
    name: 'manual_notifications_rejected_total',
    help: 'Notificaciones manuales rechazadas por motivo de destinatario (detección de enumeración)',
    labelNames: ['reason'],
    registers: [registry],
  });

  const referenceHttpRequests = new client.Counter({
    name: 'reference_http_requests_total',
    help: 'Consultas HTTP de referencia (G7/G9/G2) por servicio y resultado',
    labelNames: ['service', 'result'],
    registers: [registry],
  });
  const referenceCache = new client.Counter({
    name: 'reference_cache_total',
    help: 'Resultado de la caché de referencia por tipo (hit, miss, stale, negative)',
    labelNames: ['type', 'result'],
    registers: [registry],
  });
  const referenceEnrichmentFallback = new client.Counter({
    name: 'reference_enrichment_fallback_total',
    help: 'Enriquecimientos que usaron el dato original (UUID o correo actual) por motivo',
    labelNames: ['reason'],
    registers: [registry],
  });
  const recipientEmailResolution = new client.Counter({
    name: 'recipient_email_resolution_total',
    help: 'Origen del correo resuelto para notificaciones de conductor',
    labelNames: ['source'],
    registers: [registry],
  });
  const referenceCircuitBreakerState = new client.Gauge({
    name: 'reference_circuit_breaker_state',
    help: 'Estado del Circuit Breaker por servicio de referencia',
    labelNames: ['service', 'state'],
    registers: [registry],
  });

  const referenceEventsProcessed = new client.Counter({
    name: 'reference_events_processed_total',
    help: 'Eventos de referencia de G9 procesados por tipo y resultado (PROCESSED, DUPLICATE, STALE)',
    labelNames: ['event_type', 'result'],
    registers: [registry],
  });

  const setReferenceCircuitBreakerState = (service, state) => {
    for (const value of ['closed', 'halfOpen', 'open']) {
      referenceCircuitBreakerState.set({ service, state: value }, value === state ? 1 : 0);
    }
  };

  const setCircuitBreakerState = (state) => {
    for (const value of ['closed', 'halfOpen', 'open']) {
      circuitBreakerState.set({ state: value }, value === state ? 1 : 0);
    }
  };

  const middleware = (req, res, next) => {
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const route = req.route ? `${req.baseUrl}${req.route.path}` : 'UNKNOWN';
      const labels = { method: req.method, route, status: String(res.statusCode) };
      httpRequests.inc(labels);
      httpDuration.observe(labels, Number(process.hrtime.bigint() - started) / 1e9);
    });
    next();
  };

  return {
    registry,
    notificationsCreated,
    deliveryTotal,
    eventsProcessed,
    dlqMessages,
    circuitBreakerState,
    setCircuitBreakerState,
    queueDepth,
    dlqDepth,
    oldestMessageAge,
    outboxPending,
    notificationsCreatedByEvent,
    outboxDead,
    manualNotificationsRejected,
    referenceHttpRequests,
    referenceCache,
    referenceEnrichmentFallback,
    recipientEmailResolution,
    referenceCircuitBreakerState,
    setReferenceCircuitBreakerState,
    referenceEventsProcessed,
    middleware,
    contentType: registry.contentType,
    render: () => registry.metrics(),
  };
};

module.exports = { createMetrics };
