const { USAGE, parseBackfillArgs, backfillDrivers } = require('./lib/backfill-drivers');

const REQUIRED = Object.freeze([
  ['apiGatewayUrl', 'API_GATEWAY_URL'],
  ['tokenUrl', 'M2M_TOKEN_URL'],
  ['clientId', 'M2M_CLIENT_ID'],
  ['clientSecret', 'M2M_CLIENT_SECRET'],
]);

const main = async () => {
  const options = parseBackfillArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }

  const { config } = require('../src/config/env');
  const missing = REQUIRED.filter(([key]) => !config.reference[key]).map(([, name]) => name);
  if (missing.length > 0) {
    throw new Error(`Faltan variables para consultar G9: ${missing.join(', ')}`);
  }

  const { createFirestoreClient } = require('../src/adapters/out/firestore/firestore.client');
  const { createM2mTokenProvider } = require('../src/adapters/out/http/m2m-token.provider');
  const { createReferenceDataClient } = require('../src/adapters/out/http/reference-data.client');
  const {
    createDriverCatalogFirestoreRepository,
  } = require('../src/adapters/out/firestore/driver-catalog.firestore.repository');
  const {
    createDriverContactFirestoreRepository,
  } = require('../src/adapters/out/firestore/driver-contact.firestore.repository');

  // El listado puede tardar más que una consulta por id; se da un margen mayor.
  const timeoutMs = Math.max(config.reference.httpTimeoutMs, 10000);
  const tokenProvider = createM2mTokenProvider({
    tokenUrl: config.reference.tokenUrl,
    clientId: config.reference.clientId,
    clientSecret: config.reference.clientSecret,
    timeoutMs,
  });
  const referenceClient = createReferenceDataClient({
    apiGatewayUrl: config.reference.apiGatewayUrl,
    tokenProvider,
    timeoutMs,
  });

  const firestore = createFirestoreClient(config);
  try {
    const summary = await backfillDrivers({
      referenceClient,
      driverCatalogRepository: createDriverCatalogFirestoreRepository(firestore.db),
      driverContactRepository: createDriverContactFirestoreRepository(firestore.db),
      pageSize: options.pageSize,
      dryRun: options.dryRun,
    });
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } finally {
    for (const breaker of referenceClient.breakers.values()) {
      breaker.shutdown();
    }
    await firestore.close();
  }
};

main().catch((error) => {
  process.stderr.write(
    `No fue posible completar el backfill de conductores: ${error.message}${error.code ? ` (${error.code})` : ''}\n`,
  );
  process.exitCode = 1;
});
