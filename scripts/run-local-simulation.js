const { spawn, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const {
  SQSClient,
  SendMessageCommand,
  ReceiveMessageCommand,
  DeleteMessageCommand,
  PurgeQueueCommand,
} = require('@aws-sdk/client-sqs');

const REPO_ROOT = path.resolve(__dirname, '..');
const SERVICE_PORT = 3100;
const SERVICE_BASE_URL = `http://127.0.0.1:${SERVICE_PORT}`;
const FIRESTORE_HOST = '127.0.0.1:8080';
const FIRESTORE_PROJECT_ID = 'demo-fleetops';
const LOCALSTACK_ENDPOINT = 'http://127.0.0.1:4566';
const LOCALSTACK_HEALTH_URL = `${LOCALSTACK_ENDPOINT}/_localstack/health`;
const AWS_REGION = 'us-east-1';
const LOCAL_FIRESTORE_HOSTS = new Set(['127.0.0.1:8080', 'localhost:8080', '[::1]:8080']);
const CONSOLE_EMAIL_MARKER = 'Correo simulado en consola';
const EXPECTED_NOTIFICATIONS = 11;
const EXPECTED_OUTBOX_CREATED = 11;
const EXPECTED_CRITICAL_DELTA = 2;
const EXPECTED_DLQ_REASONS = new Set(['INVALID_ENVELOPE', 'INVALID_EVENT_DATA']);
const IS_WINDOWS = process.platform === 'win32';

// Guarda lo que venga del shell antes de forzar el entorno local, para poder abortar
// si alguien configuró explícitamente un host de Firestore no local.
const INCOMING_FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST;
const INCOMING_FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID;

// Fuerza el entorno local del propio orquestador antes de cargar Firebase Admin.
process.env.FIRESTORE_EMULATOR_HOST = FIRESTORE_HOST;
process.env.FIREBASE_PROJECT_ID = FIRESTORE_PROJECT_ID;
process.env.GOOGLE_APPLICATION_CREDENTIALS = '';

const { buildScenarios } = require('./lib/event-scenarios');
const { SEED_TARGETS, seedDirectory } = require('./lib/firestore-seed-directory');
const { setupLocalStackResources } = require('./sqs-setup-localstack');
const { createFirestoreClient } = require('../src/adapters/out/firestore/firestore.client');
const {
  createSimulationGateway,
  referenceServiceEnv,
  runReferenceSimulation,
} = require('./lib/reference-simulation');

const EXPECTED_SCENARIOS = Object.freeze([
  {
    name: 'incident',
    referenceField: 'incident_id',
    count: 2,
    severity: 'CRITICAL',
    roles: ['FLEET_ADMINISTRATOR', 'MAINTENANCE_TECHNICIAN'],
  },
  {
    name: 'minor-incident',
    referenceField: 'incident_id',
    count: 1,
    severity: 'WARNING',
    roles: ['FLEET_ADMINISTRATOR'],
  },
  {
    name: 'assignment',
    referenceField: 'assignment_id',
    count: 1,
    severity: 'WARNING',
    roles: ['EMPLOYEE'],
  },
  {
    name: 'document-expiring-driver',
    referenceField: 'document_id',
    count: 2,
    severity: 'WARNING',
    roles: ['FLEET_ADMINISTRATOR', 'DRIVER'],
  },
  {
    name: 'document-expired-vehicle',
    referenceField: 'document_id',
    count: 1,
    severity: 'CRITICAL',
    roles: ['FLEET_ADMINISTRATOR'],
  },
  {
    name: 'maintenance',
    referenceField: 'maintenance_order_id',
    count: 2,
    severity: 'WARNING',
    roles: ['FLEET_ADMINISTRATOR', 'MAINTENANCE_TECHNICIAN'],
  },
  {
    name: 'fuel',
    referenceField: 'fuel_record_id',
    count: 2,
    severity: 'WARNING',
    roles: ['FLEET_ADMINISTRATOR', 'DRIVER'],
  },
]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const log = (message) => {
  process.stdout.write(`[simulate] ${message}\n`);
};

const printUsage = () => {
  process.stdout.write(
    [
      'Uso: node scripts/run-local-simulation.js [--keep] [--reference] [--help]',
      '',
      '  --keep        No detiene LocalStack ni el emulador de Firestore al terminar.',
      '  --reference   Activa REFERENCE_ENRICHMENT_ENABLED y REFERENCE_EVENTS_ENABLED con un',
      '                Cognito/API Gateway falso y verifica las Fases 1 y 2 y el backfill.',
      '  --help   Muestra esta ayuda.',
      '',
      'El servicio siempre se detiene al finalizar. Solo se detienen las',
      'infraestructuras que este orquestador haya levantado.',
      '',
    ].join('\n'),
  );
};

const parseArgs = (argv) => {
  const options = { keep: false, help: false, reference: false };
  for (const argument of argv) {
    if (argument === '--reference') {
      options.reference = true;
      continue;
    }
    if (argument === '--keep') {
      options.keep = true;
      continue;
    }
    if (argument === '--help' || argument === '-h') {
      options.help = true;
      continue;
    }
    throw new Error(`Argumento no reconocido: ${argument}`);
  }
  return options;
};

const assertLocalFirestore = () => {
  const configuredHost = String(INCOMING_FIRESTORE_HOST || '')
    .trim()
    .toLowerCase();
  if (configuredHost !== '' && !LOCAL_FIRESTORE_HOSTS.has(configuredHost)) {
    throw new Error(
      `Abortado: FIRESTORE_EMULATOR_HOST configurado no es local ("${configuredHost}"). ` +
        `La simulación solo admite ${[...LOCAL_FIRESTORE_HOSTS].join(', ')}.`,
    );
  }
  const configuredProject = String(INCOMING_FIREBASE_PROJECT_ID || '').trim();
  if (configuredProject !== '' && !configuredProject.startsWith('demo-')) {
    log(
      `Aviso: FIREBASE_PROJECT_ID entrante "${configuredProject}" no es demo-*; se fuerza "${FIRESTORE_PROJECT_ID}".`,
    );
  }
};

const fetchWithTimeout = async (url, timeoutMs = 2000) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

const isAvailable = async (url) => {
  try {
    await fetchWithTimeout(url);
    return true;
  } catch {
    return false;
  }
};

const waitFor = async (predicate, { label, timeoutMs = 30000, intervalMs = 500 }) => {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const result = await predicate();
      if (result) {
        return result;
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  const detail = lastError ? `: ${lastError.message}` : '';
  throw new Error(`Timeout esperando ${label}${detail}`);
};

const waitForHttp = (url, label, timeoutMs = 60000) =>
  waitFor(
    async () => {
      const response = await fetchWithTimeout(url, 2000);
      return response.ok;
    },
    { label, timeoutMs, intervalMs: 500 },
  );

const fetchJson = async (url) => {
  const response = await fetchWithTimeout(url, 5000);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} en ${url}`);
  }
  return response.json();
};

const killProcessTree = (child) => {
  if (!child || child.exitCode !== null) {
    return;
  }
  if (IS_WINDOWS) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    child.kill('SIGTERM');
  }
};

const createLineCollector = () => {
  let buffer = '';
  return {
    lines: [],
    push(chunk) {
      buffer += chunk;
      let index = buffer.indexOf('\n');
      while (index !== -1) {
        this.lines.push(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf('\n');
      }
    },
    tail(count = 20) {
      return this.lines.slice(-count);
    },
  };
};

const pipeLines = (stream, collector) => {
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => collector.push(chunk));
};

const startLocalStack = async () => {
  log('Levantando LocalStack con docker-compose.localstack.yml...');
  const result = spawnSync(
    'docker',
    ['compose', '-f', 'docker-compose.localstack.yml', 'up', '-d'],
    { cwd: REPO_ROOT, stdio: 'inherit' },
  );
  if (result.status !== 0) {
    throw new Error('No fue posible levantar LocalStack con docker compose.');
  }
  await waitFor(() => isAvailable(LOCALSTACK_HEALTH_URL), {
    label: 'LocalStack',
    timeoutMs: 90000,
    intervalMs: 1000,
  });
};

const stopLocalStack = () => {
  log('Deteniendo LocalStack...');
  spawnSync('docker', ['compose', '-f', 'docker-compose.localstack.yml', 'stop'], {
    cwd: REPO_ROOT,
    stdio: 'ignore',
  });
};

const ensureFirestoreEmulator = async () => {
  if (await isAvailable(`http://${FIRESTORE_HOST}/`)) {
    log('Firestore Emulator ya disponible; se reutiliza.');
    return null;
  }

  log('Levantando Firestore Emulator (npx firebase-tools@15.37.0)...');
  const firebaseArgs = [
    '-y',
    'firebase-tools@15.37.0',
    'emulators:start',
    '--only',
    'firestore',
    '--project',
    FIRESTORE_PROJECT_ID,
  ];
  const command = IS_WINDOWS ? 'cmd.exe' : 'npx';
  const args = IS_WINDOWS ? ['/c', 'npx', ...firebaseArgs] : firebaseArgs;
  const collector = createLineCollector();

  const child = spawn(command, args, {
    cwd: REPO_ROOT,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: !IS_WINDOWS,
  });
  pipeLines(child.stdout, collector);
  pipeLines(child.stderr, collector);

  try {
    await waitFor(() => isAvailable(`http://${FIRESTORE_HOST}/`), {
      label: 'Firestore Emulator',
      timeoutMs: 240000,
      intervalMs: 1000,
    });
  } catch (error) {
    killProcessTree(child);
    const detail = collector.tail(10).join(' | ');
    throw new Error(`${error.message}. Últimas líneas: ${detail}`, { cause: error });
  }

  return child;
};

const buildServiceEnv = ({ queueUrl, dlqUrl, topicArn, extraEnv = {} }) => {
  const passthrough = [
    'PATH',
    'Path',
    'PATHEXT',
    'SystemRoot',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'NUMBER_OF_PROCESSORS',
  ];
  const env = {};
  for (const key of passthrough) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }

  return Object.assign(env, {
    NODE_ENV: 'development',
    PORT: String(SERVICE_PORT),
    SERVICE_NAME: 'notification',
    LOG_LEVEL: 'info',
    TZ: 'America/Bogota',
    ENABLE_SWAGGER: 'false',
    FIREBASE_PROJECT_ID: FIRESTORE_PROJECT_ID,
    FIRESTORE_EMULATOR_HOST: FIRESTORE_HOST,
    GOOGLE_APPLICATION_CREDENTIALS: '',
    EMAIL_PROVIDER: 'console',
    EMAIL_FROM: 'notificaciones@example.invalid',
    SMTP_HOST: 'smtp.gmail.com',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_REQUIRE_TLS: 'true',
    SMTP_USER: '',
    SMTP_PASSWORD: '',
    EVENT_SOURCE_ALLOWLIST: '',
    RECIPIENT_FLEET_ADMINISTRATOR: 'admin@example.invalid',
    RECIPIENT_MAINTENANCE_TECHNICIAN: 'tecnico@example.invalid',
    RECIPIENT_MANAGEMENT: 'gerencia@example.invalid',
    AWS_ENDPOINT_URL: LOCALSTACK_ENDPOINT,
    AWS_REGION,
    AWS_ACCESS_KEY_ID: 'test',
    AWS_SECRET_ACCESS_KEY: 'test',
    SQS_QUEUE_URL: queueUrl,
    SQS_DLQ_URL: dlqUrl,
    SQS_WAIT_TIME_SECONDS: '1',
    SQS_MAX_NUMBER_OF_MESSAGES: '10',
    SQS_VISIBILITY_TIMEOUT_SECONDS: '30',
    SQS_MAX_RECEIVE_COUNT: '4',
    SNS_NOTIFICATION_TOPIC_ARN: topicArn,
    DISPATCH_INTERVAL_MS: '250',
    DISPATCH_BATCH_SIZE: '20',
    DISPATCH_LEASE_MS: '60000',
    OUTBOX_POLL_INTERVAL_MS: '250',
    OUTBOX_BATCH_SIZE: '20',
    OUTBOX_LEASE_MS: '30000',
    OUTBOX_RETRY_DELAYS_MS: '1000,1000,1000',
    CONSUMER_RETRY_DELAYS_MS: '1000,1000,1000',
    EMAIL_TIMEOUT_MS: '5000',
    EMAIL_RETRY_DELAYS_MS: '1000,1000,1000',
    EMAIL_MAX_ATTEMPTS: '4',
    EMAIL_CB_FAILURE_THRESHOLD: '5',
    EMAIL_CB_RESET_MS: '1000',
    READINESS_TIMEOUT_MS: '3000',
    SHUTDOWN_TIMEOUT_MS: '5000',
    ...extraEnv,
  });
};

const startService = ({ queueUrl, dlqUrl, topicArn, extraEnv, stdout, stderr }) => {
  log(`Iniciando servicio en el puerto ${SERVICE_PORT}...`);
  const child = spawn(process.execPath, ['src/main.js'], {
    cwd: REPO_ROOT,
    env: buildServiceEnv({ queueUrl, dlqUrl, topicArn, extraEnv }),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: !IS_WINDOWS,
  });
  pipeLines(child.stdout, stdout);
  pipeLines(child.stderr, stderr);
  return child;
};

const createLocalSqsClient = () =>
  new SQSClient({
    region: AWS_REGION,
    endpoint: LOCALSTACK_ENDPOINT,
    credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
  });

const drainQueue = async (sqsClient, queueUrl) => {
  for (;;) {
    const response = await sqsClient.send(
      new ReceiveMessageCommand({
        QueueUrl: queueUrl,
        MaxNumberOfMessages: 10,
        WaitTimeSeconds: 0,
      }),
    );
    const messages = response.Messages ?? [];
    if (messages.length === 0) {
      return;
    }
    for (const message of messages) {
      await sqsClient.send(
        new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: message.ReceiptHandle }),
      );
    }
  }
};

const purgeQueue = async (sqsClient, queueUrl, label) => {
  try {
    await sqsClient.send(new PurgeQueueCommand({ QueueUrl: queueUrl }));
  } catch (error) {
    log(`Aviso: no se pudo purgar ${label} (${error.name}); se drena manualmente.`);
  }
  await drainQueue(sqsClient, queueUrl);
};

const publishScenarios = async ({ sqsClient, queueUrl, scenarios }) => {
  const published = [];
  for (const [name, scenario] of Object.entries(scenarios)) {
    const body = scenario.raw ?? JSON.stringify(scenario.envelope);
    const eventId = scenario.envelope?.event_id ?? null;

    await sqsClient.send(
      new SendMessageCommand({
        QueueUrl: queueUrl,
        MessageBody: body,
        MessageAttributes: {
          event_type: {
            DataType: 'String',
            StringValue: scenario.envelope?.event_type ?? 'UNKNOWN',
          },
          scenario: { DataType: 'String', StringValue: name },
        },
      }),
    );

    published.push({ name, event_id: eventId });
    log(`Publicado escenario "${name}"${eventId ? ` (${eventId})` : ''}.`);
  }
  return published;
};

const listByReference = async (referenceId) =>
  fetchJson(
    `${SERVICE_BASE_URL}/notifications?reference_id=${encodeURIComponent(referenceId)}&size=100`,
  );

const waitForScenarioNotifications = async (scenarios) =>
  waitFor(
    async () => {
      const results = [];
      for (const expected of EXPECTED_SCENARIOS) {
        const referenceId = scenarios[expected.name].envelope.data[expected.referenceField];
        const listing = await listByReference(referenceId);
        const notifications = listing.content ?? [];
        if (notifications.length !== expected.count) {
          return null;
        }
        if (!notifications.every((notification) => notification.delivery_status === 'SENT')) {
          return null;
        }
        results.push({ expected, referenceId, notifications });
      }
      return results;
    },
    { label: 'notificaciones SENT por escenario', timeoutMs: 90000, intervalMs: 1000 },
  );

const waitForOutboxPublished = async (db, notificationIds) =>
  waitFor(
    async () => {
      const records = [];
      for (const notificationId of notificationIds) {
        const snapshot = await db
          .collection('outbox_events')
          .where('notification_id', '==', notificationId)
          .get();
        const created = snapshot.docs
          .map((document) => document.data())
          .filter((data) => data.event_type === 'notification_created_event');
        if (created.length !== 1 || created[0].status !== 'PUBLISHED') {
          return null;
        }
        records.push({ notification_id: notificationId, status: created[0].status });
      }
      return records;
    },
    { label: 'eventos de outbox PUBLISHED', timeoutMs: 60000, intervalMs: 1000 },
  );

const readDlqMessages = async (sqsClient, dlqUrl, { expectedCount, keep }) => {
  const found = [];
  const seen = new Set();
  const deadline = Date.now() + 30000;

  while (Date.now() < deadline && found.length < expectedCount) {
    const response = await sqsClient.send(
      new ReceiveMessageCommand({
        QueueUrl: dlqUrl,
        MaxNumberOfMessages: 10,
        WaitTimeSeconds: 1,
        MessageAttributeNames: ['All'],
      }),
    );
    const messages = response.Messages ?? [];
    for (const message of messages) {
      const messageId = message.MessageId ?? randomUUID();
      if (seen.has(messageId)) {
        continue;
      }
      seen.add(messageId);
      found.push(message);
      if (!keep) {
        await sqsClient.send(
          new DeleteMessageCommand({ QueueUrl: dlqUrl, ReceiptHandle: message.ReceiptHandle }),
        );
      }
    }
  }

  return found;
};

const summarizeScenario = ({ expected, referenceId, notifications }) => ({
  scenario: expected.name,
  reference_id: referenceId,
  expected: expected.count,
  actual: notifications.length,
  statuses: [...new Set(notifications.map((notification) => notification.delivery_status))],
  severities: [...new Set(notifications.map((notification) => notification.severity))],
  roles: notifications.map((notification) => notification.recipient_role).sort(),
});

const runAssertions = ({
  scenarioResults,
  outboxRecords,
  dlqMessages,
  consoleLines,
  baseline,
  after,
}) => {
  const failures = [];
  const check = (condition, message) => {
    if (!condition) {
      failures.push(message);
    }
  };

  let totalNotifications = 0;
  for (const { expected, notifications } of scenarioResults) {
    totalNotifications += notifications.length;
    const roles = notifications.map((notification) => notification.recipient_role).sort();
    const expectedRoles = [...expected.roles].sort();
    check(
      notifications.length === expected.count,
      `${expected.name}: se esperaban ${expected.count} notificaciones y llegaron ${notifications.length}.`,
    );
    check(
      notifications.every((notification) => notification.delivery_status === 'SENT'),
      `${expected.name}: hay notificaciones que no están SENT.`,
    );
    check(
      notifications.every((notification) => notification.severity === expected.severity),
      `${expected.name}: severidad distinta de ${expected.severity}.`,
    );
    check(
      JSON.stringify(roles) === JSON.stringify(expectedRoles),
      `${expected.name}: roles ${JSON.stringify(roles)} != ${JSON.stringify(expectedRoles)}.`,
    );
  }

  check(
    totalNotifications === EXPECTED_NOTIFICATIONS,
    `Se esperaban ${EXPECTED_NOTIFICATIONS} notificaciones y llegaron ${totalNotifications}.`,
  );
  check(
    outboxRecords.length === EXPECTED_OUTBOX_CREATED,
    `Se esperaban ${EXPECTED_OUTBOX_CREATED} eventos de outbox PUBLISHED y se verificaron ${outboxRecords.length}.`,
  );
  check(consoleLines >= EXPECTED_NOTIFICATIONS, `Líneas de correo simulado: ${consoleLines}.`);

  const dlqReasons = dlqMessages
    .map((message) => message.MessageAttributes?.error_reason?.StringValue)
    .filter(Boolean);
  check(
    dlqMessages.length === 2,
    `Se esperaban 2 mensajes en la DLQ y se encontraron ${dlqMessages.length}.`,
  );
  for (const reason of EXPECTED_DLQ_REASONS) {
    check(dlqReasons.includes(reason), `Falta el motivo ${reason} en la DLQ.`);
  }

  const criticalDelta = after.critical_alerts_pending - baseline.critical_alerts_pending;
  check(
    criticalDelta === EXPECTED_CRITICAL_DELTA,
    `critical_alerts_pending cambió ${criticalDelta}; se esperaba +${EXPECTED_CRITICAL_DELTA}.`,
  );

  return { failures, dlqReasons, criticalDelta, totalNotifications };
};

const printReport = ({
  baseline,
  after,
  scenarioResults,
  outboxRecords,
  dlqMessages,
  consoleLines,
  result,
}) => {
  process.stdout.write('\n=== Simulación local finalizada ===\n');
  process.stdout.write(
    `Estado antes:  ${JSON.stringify(baseline.deliveries)} critical_pending=${baseline.critical_alerts_pending}\n`,
  );
  process.stdout.write(
    `Estado después: ${JSON.stringify(after.deliveries)} critical_pending=${after.critical_alerts_pending}\n`,
  );

  process.stdout.write('\nEscenarios verificados:\n');
  for (const scenarioResult of scenarioResults) {
    process.stdout.write(`  ${JSON.stringify(summarizeScenario(scenarioResult))}\n`);
  }

  process.stdout.write(`\nNotificaciones SENT verificadas: ${result.totalNotifications}\n`);
  process.stdout.write(
    `Eventos notification_created_event en PUBLISHED: ${outboxRecords.length}\n`,
  );
  process.stdout.write(`Líneas "Correo simulado en consola": ${consoleLines}\n`);
  process.stdout.write(`DLQ (2 esperados):\n`);
  for (const message of dlqMessages) {
    process.stdout.write(
      `  message_id=${message.MessageId ?? 'n/a'} reason=${
        message.MessageAttributes?.error_reason?.StringValue ?? 'n/a'
      }\n`,
    );
  }
  process.stdout.write(`Delta critical_alerts_pending: ${result.criticalDelta}\n`);

  if (result.failures.length > 0) {
    process.stdout.write('\nFallaron las siguientes verificaciones:\n');
    for (const failure of result.failures) {
      process.stdout.write(`  - ${failure}\n`);
    }
  } else {
    process.stdout.write('\nTodas las verificaciones pasaron.\n');
  }
};

const main = async () => {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return;
  }

  assertLocalFirestore();

  const started = { localstack: false, firestore: false };
  let firestoreChild = null;
  let serviceChild = null;
  let firestoreClient = null;
  let sqsClient = null;
  let gateway = null;
  const serviceStdout = createLineCollector();
  const serviceStderr = createLineCollector();

  try {
    if (await isAvailable(LOCALSTACK_HEALTH_URL)) {
      log('LocalStack ya disponible; se reutiliza.');
    } else {
      // Se marca antes de esperar el health check para que el finally lo detenga
      // aunque el arranque falle a mitad de camino.
      started.localstack = true;
      await startLocalStack();
    }
    firestoreChild = await ensureFirestoreEmulator();
    started.firestore = firestoreChild !== null;

    const resources = await setupLocalStackResources({
      region: AWS_REGION,
      endpoint: LOCALSTACK_ENDPOINT,
    });
    log(
      `Recursos SQS/SNS listos: queue=${resources.queueUrl} dlq=${resources.dlqUrl} topic=${resources.topicArn}`,
    );

    firestoreClient = createFirestoreClient({
      firestore: {
        projectId: FIRESTORE_PROJECT_ID,
        emulatorHost: FIRESTORE_HOST,
        credentialsPath: null,
      },
    });

    const seedSummary = await seedDirectory({
      db: firestoreClient.db,
      target: SEED_TARGETS.EMULATOR,
    });
    log(
      `Directorio sembrado: ${seedSummary.notification_recipients.length} roles, ${seedSummary.driver_contacts.length} conductores.`,
    );

    sqsClient = createLocalSqsClient();
    await purgeQueue(sqsClient, resources.queueUrl, 'cola principal');
    await purgeQueue(sqsClient, resources.dlqUrl, 'DLQ');

    let extraEnv = {};
    if (options.reference) {
      gateway = createSimulationGateway();
      await gateway.start();
      extraEnv = referenceServiceEnv(gateway);
      log(`Gateway falso de referencia (Cognito/G7/G9/G2) en ${gateway.baseUrl}.`);
    }

    serviceChild = startService({
      queueUrl: resources.queueUrl,
      dlqUrl: resources.dlqUrl,
      topicArn: resources.topicArn,
      extraEnv,
      stdout: serviceStdout,
      stderr: serviceStderr,
    });

    await waitForHttp(`${SERVICE_BASE_URL}/health`, '/health');
    await waitForHttp(`${SERVICE_BASE_URL}/ready`, '/ready');
    log('Servicio listo (/health y /ready).');

    const baseline = await fetchJson(`${SERVICE_BASE_URL}/notifications/status`);
    log(
      `Línea base: ${JSON.stringify(baseline.deliveries)} critical_pending=${baseline.critical_alerts_pending}.`,
    );

    const scenarios = buildScenarios({ source: 'local-simulation' });
    await publishScenarios({
      sqsClient,
      queueUrl: resources.queueUrl,
      scenarios,
    });

    const scenarioResults = await waitForScenarioNotifications(scenarios);
    const notificationIds = scenarioResults.flatMap((scenarioResult) =>
      scenarioResult.notifications.map((notification) => notification.notification_id),
    );

    const outboxRecords = await waitForOutboxPublished(firestoreClient.db, notificationIds);
    const dlqMessages = await readDlqMessages(sqsClient, resources.dlqUrl, {
      expectedCount: 2,
      keep: options.keep,
    });
    const after = await fetchJson(`${SERVICE_BASE_URL}/notifications/status`);

    const consoleLines = serviceStdout.lines.filter((line) =>
      line.includes(CONSOLE_EMAIL_MARKER),
    ).length;

    const result = runAssertions({
      scenarioResults,
      outboxRecords,
      dlqMessages,
      consoleLines,
      baseline,
      after,
    });

    printReport({
      baseline,
      after,
      scenarioResults,
      outboxRecords,
      dlqMessages,
      consoleLines,
      result,
    });

    if (options.reference) {
      log('Fase de referencia: enriquecimiento, eventos de G9 y backfill...');
      const reference = await runReferenceSimulation({
        db: firestoreClient.db,
        sqsClient,
        queueUrl: resources.queueUrl,
        dlqUrl: resources.dlqUrl,
        awsConfig: {
          region: AWS_REGION,
          endpoint: LOCALSTACK_ENDPOINT,
          credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
        },
        serviceBaseUrl: SERVICE_BASE_URL,
        gateway,
        serviceLogLines: serviceStdout.lines,
        log,
      });
      process.stdout.write('\n=== Fase de referencia (Fases 1 y 2) ===\n');
      process.stdout.write(`${JSON.stringify(reference.summary, null, 2)}\n`);
      if (reference.failures.length > 0) {
        process.stdout.write('\nFallaron las siguientes verificaciones de referencia:\n');
        for (const failure of reference.failures) {
          process.stdout.write(`  - ${failure}\n`);
        }
        result.failures.push(...reference.failures);
      } else {
        process.stdout.write('\nTodas las verificaciones de referencia pasaron.\n');
      }
    }

    if (result.failures.length > 0) {
      if (serviceStderr.lines.length > 0) {
        process.stderr.write('\nÚltimas líneas de stderr del servicio:\n');
        process.stderr.write(`${serviceStderr.tail(20).join('\n')}\n`);
      }
      process.exitCode = 1;
    }
  } finally {
    if (serviceChild) {
      killProcessTree(serviceChild);
      log('Servicio detenido.');
    }
    if (gateway) {
      await gateway.stop().catch(() => {});
    }
    if (firestoreClient) {
      await firestoreClient.close().catch(() => {});
    }
    if (sqsClient) {
      sqsClient.destroy();
    }
    if (!options.keep) {
      if (started.firestore && firestoreChild) {
        killProcessTree(firestoreChild);
        log('Firestore Emulator detenido.');
      }
      if (started.localstack) {
        stopLocalStack();
      }
    }
  }
};

main().catch((error) => {
  process.stderr.write(`Simulación local abortada: ${error.message}\n`);
  process.exitCode = 1;
});
