const { spawnSync } = require('node:child_process');
const jest = require.resolve('jest/bin/jest');

const DEFAULT_EMULATOR_HOST = '127.0.0.1:8080';
const LOCAL_EMULATOR_HOSTS = new Set(['127.0.0.1:8080', 'localhost:8080', '[::1]:8080']);

const emulatorHost = String(process.env.FIRESTORE_EMULATOR_HOST || DEFAULT_EMULATOR_HOST)
  .trim()
  .toLowerCase();

if (!LOCAL_EMULATOR_HOSTS.has(emulatorHost)) {
  process.stderr.write(
    [
      'Firestore integration abortado: FIRESTORE_EMULATOR_HOST debe apuntar al emulador local.',
      `Recibido: "${emulatorHost}".`,
      'Valores permitidos: 127.0.0.1:8080, localhost:8080, [::1]:8080.',
      '',
    ].join('\n'),
  );
  process.exit(1);
}

const result = spawnSync(process.execPath, [jest, 'test/integration', '--runInBand'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    FIRESTORE_EMULATOR_HOST: emulatorHost,
    FIRESTORE_INTEGRATION: 'true',
    FIREBASE_PROJECT_ID: 'demo-fleetops',
    EMAIL_PROVIDER: 'console',
    GOOGLE_APPLICATION_CREDENTIALS: '',
  },
});

process.exit(result.status ?? 1);
