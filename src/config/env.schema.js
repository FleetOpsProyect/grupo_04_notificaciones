const { z } = require('zod');

const csv = (value) =>
  String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

const boolean = z.preprocess((value) => {
  if (typeof value === 'boolean') {
    return value;
  }
  return String(value).toLowerCase() === 'true' || String(value) === '1';
}, z.boolean());

const integer = (defaultValue, min = 0) =>
  z.preprocess(
    (value) => (value === undefined || value === '' ? defaultValue : Number(value)),
    z.number().int().min(min),
  );

const email = z.string().trim().email();
const optionalEmail = z.preprocess(
  (value) => (value === '' || value === undefined ? null : value),
  z.string().trim().email().nullable(),
);

const optionalText = z.preprocess(
  (value) => (value === '' || value === undefined ? undefined : value),
  z.string().trim().min(1).optional(),
);
// Las URL de referencia exigen https. Solo fuera de producción se acepta http hacia
// loopback (127.0.0.1/localhost), para la simulación local con un gateway falso.
const optionalReferenceUrl = z.preprocess(
  (value) => (value === '' || value === undefined ? undefined : value),
  z
    .string()
    .trim()
    .url()
    .refine((value) => /^https?:\/\//.test(value), { message: 'Debe usar https' })
    .optional(),
);

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const isAllowedReferenceUrl = (value, nodeEnv) => {
  if (!value || value.startsWith('https://')) {
    return true;
  }
  return nodeEnv !== 'production' && LOOPBACK_HOSTS.has(new URL(value).hostname);
};
const REFERENCE_URL_FIELDS = Object.freeze(['API_GATEWAY_URL', 'M2M_TOKEN_URL']);

const REFERENCE_REQUIRED_FIELDS = Object.freeze([
  'API_GATEWAY_URL',
  'M2M_TOKEN_URL',
  'M2M_CLIENT_ID',
  'M2M_CLIENT_SECRET',
]);

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: integer(3000, 1),
    SERVICE_NAME: z.string().trim().min(1).default('notification'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    TZ: z.string().trim().default('America/Bogota'),
    ENABLE_SWAGGER: boolean.default(false),

    FIREBASE_PROJECT_ID: z.string().trim().min(1).default('demo-fleetops'),
    GOOGLE_APPLICATION_CREDENTIALS: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.string().trim().optional(),
    ),
    FIRESTORE_EMULATOR_HOST: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.string().trim().optional(),
    ),

    AWS_REGION: z.string().trim().default('us-east-1'),
    AWS_ENDPOINT_URL: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.string().trim().optional(),
    ),
    AWS_ACCESS_KEY_ID: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.string().trim().optional(),
    ),
    AWS_SECRET_ACCESS_KEY: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.string().optional(),
    ),

    SQS_QUEUE_URL: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.string().trim().optional(),
    ),
    SQS_DLQ_URL: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.string().trim().optional(),
    ),
    SQS_WAIT_TIME_SECONDS: integer(20, 1),
    SQS_MAX_NUMBER_OF_MESSAGES: integer(10, 1),
    SQS_VISIBILITY_TIMEOUT_SECONDS: integer(30, 1),
    SQS_MAX_RECEIVE_COUNT: integer(4, 1),
    EVENT_SOURCE_ALLOWLIST: z.string().trim().default(''),

    SNS_NOTIFICATION_TOPIC_ARN: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.string().trim().optional(),
    ),

    EMAIL_PROVIDER: z.enum(['console', 'smtp']).default('console'),
    SMTP_HOST: z.string().trim().default('smtp.gmail.com'),
    SMTP_PORT: integer(587, 1),
    SMTP_SECURE: boolean.default(false),
    SMTP_REQUIRE_TLS: boolean.default(true),
    SMTP_USER: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.string().trim().optional(),
    ),
    SMTP_PASSWORD: z.preprocess(
      (value) =>
        value === undefined || value === '' ? undefined : String(value).replace(/\s+/g, ''),
      z.string().optional(),
    ),
    EMAIL_FROM: email.default('notificaciones@example.invalid'),
    EMAIL_TIMEOUT_MS: integer(10000, 1),
    EMAIL_RETRY_DELAYS_MS: z.string().default('30000,120000,600000'),
    EMAIL_MAX_ATTEMPTS: integer(4, 1),
    EMAIL_CB_FAILURE_THRESHOLD: integer(5, 1),
    EMAIL_CB_RESET_MS: integer(30000, 1),
    EMAIL_RECIPIENT_DOMAIN_ALLOWLIST: z.string().trim().default(''),

    DISPATCH_INTERVAL_MS: integer(10000, 1),
    DISPATCH_BATCH_SIZE: integer(20, 1),
    DISPATCH_LEASE_MS: integer(60000, 1),

    OUTBOX_POLL_INTERVAL_MS: integer(2000, 1),
    OUTBOX_BATCH_SIZE: integer(20, 1),
    OUTBOX_LEASE_MS: integer(30000, 1),
    OUTBOX_RETRY_DELAYS_MS: z.string().default('5000,30000,120000'),
    OUTBOX_MAX_ATTEMPTS: z.preprocess(
      (value) => (value === undefined || value === '' ? undefined : Number(value)),
      z.number().int().min(1).optional(),
    ),

    METRICS_REFRESH_INTERVAL_MS: integer(15000, 1),
    METRICS_QUERY_TIMEOUT_MS: integer(2000, 1),
    CLOUDWATCH_QUEUE_AGE_ENABLED: boolean.default(false),
    CLOUDWATCH_QUEUE_AGE_INTERVAL_MS: integer(60000, 1),

    CONSUMER_RETRY_DELAYS_MS: z.string().default('2000,10000,30000'),

    RECIPIENT_FLEET_ADMINISTRATOR: email.default('admin@example.invalid'),
    RECIPIENT_MAINTENANCE_TECHNICIAN: email.default('tecnico@example.invalid'),
    RECIPIENT_MANAGEMENT: optionalEmail.default('gerencia@example.invalid'),

    READINESS_TIMEOUT_MS: integer(3000, 1),
    SHUTDOWN_TIMEOUT_MS: integer(10000, 1),

    REFERENCE_ENRICHMENT_ENABLED: boolean.default(false),
    API_GATEWAY_URL: optionalReferenceUrl,
    M2M_TOKEN_URL: optionalReferenceUrl,
    M2M_CLIENT_ID: optionalText,
    M2M_CLIENT_SECRET: optionalText,
    REFERENCE_HTTP_TIMEOUT_MS: integer(1000, 1),
    REFERENCE_ENRICHMENT_BUDGET_MS: integer(2500, 1),
    REFERENCE_VEHICLE_CACHE_TTL_MS: integer(3600000, 1),
    REFERENCE_DRIVER_CACHE_TTL_MS: integer(900000, 1),
    REFERENCE_NEGATIVE_CACHE_TTL_MS: integer(60000, 1),
    REFERENCE_CB_FAILURE_THRESHOLD: integer(5, 1),
    REFERENCE_CB_RESET_MS: integer(30000, 1),
    REFERENCE_EVENTS_ENABLED: boolean.default(false),
  })
  .superRefine((value, context) => {
    for (const field of REFERENCE_URL_FIELDS) {
      if (!isAllowedReferenceUrl(value[field], value.NODE_ENV)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message: `${field} debe usar https`,
        });
      }
    }
    if (value.REFERENCE_ENRICHMENT_ENABLED) {
      for (const field of REFERENCE_REQUIRED_FIELDS) {
        if (!value[field]) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: [field],
            message: `${field} es obligatoria cuando REFERENCE_ENRICHMENT_ENABLED=true`,
          });
        }
      }
    }
    if (value.EMAIL_PROVIDER === 'smtp' && (!value.SMTP_USER || !value.SMTP_PASSWORD)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SMTP_USER'],
        message: 'SMTP_USER y SMTP_PASSWORD son obligatorias cuando EMAIL_PROVIDER=smtp',
      });
    }
  });

const loadConfig = (environment = process.env) => {
  const parsed = envSchema.safeParse(environment);
  if (!parsed.success) {
    const errors = parsed.error.issues.map((issue) => ({
      campo: issue.path.join('.') || 'env',
      codigo: issue.code,
    }));
    const error = new Error('Configuración de entorno inválida');
    error.name = 'EnvironmentValidationError';
    error.errors = errors;
    throw error;
  }

  const value = parsed.data;
  const retryDelays = csv(value.EMAIL_RETRY_DELAYS_MS).map(Number);
  const consumerRetryDelays = csv(value.CONSUMER_RETRY_DELAYS_MS).map(Number);
  const outboxRetryDelays = csv(value.OUTBOX_RETRY_DELAYS_MS).map(Number);
  const sourceAllowlist = csv(value.EVENT_SOURCE_ALLOWLIST).map((item) => item.toLowerCase());
  const recipientDomainAllowlist = csv(value.EMAIL_RECIPIENT_DOMAIN_ALLOWLIST).map((item) =>
    item.toLowerCase(),
  );
  if (retryDelays.some((item) => !Number.isFinite(item) || item < 0)) {
    throw new Error('EMAIL_RETRY_DELAYS_MS contiene valores inválidos');
  }
  if (consumerRetryDelays.some((item) => !Number.isFinite(item) || item < 0)) {
    throw new Error('CONSUMER_RETRY_DELAYS_MS contiene valores inválidos');
  }
  if (outboxRetryDelays.some((item) => !Number.isFinite(item) || item < 0)) {
    throw new Error('OUTBOX_RETRY_DELAYS_MS contiene valores inválidos');
  }
  const outboxMaxAttempts = value.OUTBOX_MAX_ATTEMPTS ?? outboxRetryDelays.length + 1;

  return Object.freeze({
    nodeEnv: value.NODE_ENV,
    port: value.PORT,
    serviceName: value.SERVICE_NAME,
    logLevel: value.LOG_LEVEL,
    timezone: value.TZ,
    enableSwagger: value.ENABLE_SWAGGER,
    aws: Object.freeze({
      region: value.AWS_REGION,
      endpoint: value.AWS_ENDPOINT_URL ?? null,
      credentials:
        value.AWS_ACCESS_KEY_ID && value.AWS_SECRET_ACCESS_KEY
          ? Object.freeze({
              accessKeyId: value.AWS_ACCESS_KEY_ID,
              secretAccessKey: value.AWS_SECRET_ACCESS_KEY,
            })
          : null,
    }),
    sqs: Object.freeze({
      queueUrl: value.SQS_QUEUE_URL ?? null,
      dlqUrl: value.SQS_DLQ_URL ?? null,
      waitTimeSeconds: value.SQS_WAIT_TIME_SECONDS,
      maxNumberOfMessages: value.SQS_MAX_NUMBER_OF_MESSAGES,
      visibilityTimeoutSeconds: value.SQS_VISIBILITY_TIMEOUT_SECONDS,
      maxReceiveCount: value.SQS_MAX_RECEIVE_COUNT,
      consumerRetryDelaysMs: Object.freeze(consumerRetryDelays),
      sourceAllowlist: Object.freeze(sourceAllowlist),
    }),
    sns: Object.freeze({
      notificationTopicArn: value.SNS_NOTIFICATION_TOPIC_ARN ?? null,
    }),
    firestore: Object.freeze({
      projectId: value.FIREBASE_PROJECT_ID,
      credentialsPath: value.GOOGLE_APPLICATION_CREDENTIALS ?? null,
      emulatorHost: value.FIRESTORE_EMULATOR_HOST ?? null,
    }),
    email: Object.freeze({
      provider: value.EMAIL_PROVIDER,
      smtp: Object.freeze({
        host: value.SMTP_HOST,
        port: value.SMTP_PORT,
        secure: value.SMTP_SECURE,
        requireTls: value.SMTP_REQUIRE_TLS,
        user: value.SMTP_USER ?? null,
        password: value.SMTP_PASSWORD ?? null,
      }),
      from: value.EMAIL_FROM,
      timeoutMs: value.EMAIL_TIMEOUT_MS,
      retryDelaysMs: Object.freeze(retryDelays),
      maxAttempts: value.EMAIL_MAX_ATTEMPTS,
      circuitBreakerThreshold: value.EMAIL_CB_FAILURE_THRESHOLD,
      circuitBreakerResetMs: value.EMAIL_CB_RESET_MS,
      recipientDomainAllowlist: Object.freeze(recipientDomainAllowlist),
    }),
    dispatch: Object.freeze({
      intervalMs: value.DISPATCH_INTERVAL_MS,
      batchSize: value.DISPATCH_BATCH_SIZE,
      leaseMs: value.DISPATCH_LEASE_MS,
    }),
    outbox: Object.freeze({
      intervalMs: value.OUTBOX_POLL_INTERVAL_MS,
      batchSize: value.OUTBOX_BATCH_SIZE,
      leaseMs: value.OUTBOX_LEASE_MS,
      retryDelaysMs: Object.freeze(outboxRetryDelays),
      maxAttempts: outboxMaxAttempts,
    }),
    metrics: Object.freeze({
      refreshIntervalMs: value.METRICS_REFRESH_INTERVAL_MS,
      queryTimeoutMs: value.METRICS_QUERY_TIMEOUT_MS,
      cloudWatchQueueAge: Object.freeze({
        enabled: value.CLOUDWATCH_QUEUE_AGE_ENABLED,
        intervalMs: value.CLOUDWATCH_QUEUE_AGE_INTERVAL_MS,
      }),
    }),
    recipients: Object.freeze({
      FLEET_ADMINISTRATOR: value.RECIPIENT_FLEET_ADMINISTRATOR,
      MAINTENANCE_TECHNICIAN: value.RECIPIENT_MAINTENANCE_TECHNICIAN,
      MANAGEMENT: value.RECIPIENT_MANAGEMENT,
    }),
    health: Object.freeze({
      readinessTimeoutMs: value.READINESS_TIMEOUT_MS,
      shutdownTimeoutMs: value.SHUTDOWN_TIMEOUT_MS,
    }),
    reference: Object.freeze({
      enabled: value.REFERENCE_ENRICHMENT_ENABLED,
      apiGatewayUrl: value.API_GATEWAY_URL ? value.API_GATEWAY_URL.replace(/\/+$/, '') : null,
      tokenUrl: value.M2M_TOKEN_URL ?? null,
      clientId: value.M2M_CLIENT_ID ?? null,
      clientSecret: value.M2M_CLIENT_SECRET ?? null,
      httpTimeoutMs: value.REFERENCE_HTTP_TIMEOUT_MS,
      enrichmentBudgetMs: value.REFERENCE_ENRICHMENT_BUDGET_MS,
      vehicleCacheTtlMs: value.REFERENCE_VEHICLE_CACHE_TTL_MS,
      driverCacheTtlMs: value.REFERENCE_DRIVER_CACHE_TTL_MS,
      negativeCacheTtlMs: value.REFERENCE_NEGATIVE_CACHE_TTL_MS,
      circuitBreakerThreshold: value.REFERENCE_CB_FAILURE_THRESHOLD,
      circuitBreakerResetMs: value.REFERENCE_CB_RESET_MS,
    }),
    referenceEvents: Object.freeze({
      enabled: value.REFERENCE_EVENTS_ENABLED,
    }),
  });
};

module.exports = { envSchema, loadConfig };
