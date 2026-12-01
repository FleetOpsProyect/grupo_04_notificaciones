const {
  SEED_TARGETS,
  USAGE,
  parseSeedArgs,
  resolveProductionEmails,
  seedDirectory,
} = require('./lib/firestore-seed-directory');

const VALID_TARGETS = new Set([SEED_TARGETS.EMULATOR, SEED_TARGETS.PRODUCTION]);

const main = async () => {
  const options = parseSeedArgs(process.argv.slice(2), process.env);

  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }

  if (!VALID_TARGETS.has(options.target)) {
    throw new Error(`Target invalido o ausente: ${options.target}\n\n${USAGE}`);
  }

  if (options.target === SEED_TARGETS.EMULATOR) {
    process.env.FIRESTORE_EMULATOR_HOST = options.emulatorHost;
  }

  if (options.target === SEED_TARGETS.PRODUCTION) {
    resolveProductionEmails(options.emails);
  }

  // La configuracion se carga despues de ajustar FIRESTORE_EMULATOR_HOST para que
  // el cliente de Firestore apunte al emulador cuando corresponde.
  const { config } = require('../src/config/env');
  const { createFirestoreClient } = require('../src/adapters/out/firestore/firestore.client');

  if (options.target === SEED_TARGETS.PRODUCTION) {
    if (config.firestore.emulatorHost) {
      throw new Error(
        'FIRESTORE_EMULATOR_HOST esta definido; el modo produccion exige el proyecto real. Abortado.',
      );
    }
    if (!config.firestore.projectId || config.firestore.projectId.startsWith('demo-')) {
      throw new Error(
        'FIREBASE_PROJECT_ID debe ser el proyecto real (no demo-*) para el modo produccion. Abortado.',
      );
    }
    if (!config.firestore.credentialsPath) {
      process.stderr.write(
        'Aviso: GOOGLE_APPLICATION_CREDENTIALS no esta definido; se usara Application Default Credentials.\n',
      );
    }
  }

  const client = createFirestoreClient(config);
  try {
    const summary = await seedDirectory({
      db: client.db,
      target: options.target,
      emails: options.emails,
    });
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } finally {
    await client.close();
  }
};

main().catch((error) => {
  process.stderr.write(`No fue posible sembrar el directorio: ${error.message}\n`);
  process.exitCode = 1;
});
