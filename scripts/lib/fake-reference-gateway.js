const http = require('node:http');

/**
 * Cognito + API Gateway falsos para la simulación local (solo 127.0.0.1, datos saneados).
 * - POST /oauth2/token valida Basic client_id:client_secret y devuelve un token fijo.
 * - GET /vehicles/{id}, /drivers/{id}, /drivers?page&size, /assignment/{id} exigen Bearer.
 * - `failingPaths` responde 500 (para probar el fallback); lo demás sin fixture → 404.
 * Registra cada petición (método, ruta y cabeceras relevantes) para verificarla después.
 */
const FAKE_CLIENT_ID = 'sim-client-id';
const FAKE_CLIENT_SECRET = 'sim-client-secret';
const FAKE_TOKEN = 'sim-token';

const createFakeReferenceGateway = ({
  vehicles = {},
  drivers = {},
  assignments = {},
  failingPaths = [],
} = {}) => {
  const requests = [];
  const failing = new Set(failingPaths);
  const basic = `Basic ${Buffer.from(`${FAKE_CLIENT_ID}:${FAKE_CLIENT_SECRET}`).toString('base64')}`;

  const routes = new Map();
  for (const [id, body] of Object.entries(vehicles)) {
    routes.set(`/vehicles/${id}`, body);
  }
  for (const [id, body] of Object.entries(drivers)) {
    routes.set(`/drivers/${id}`, body);
  }
  for (const [id, body] of Object.entries(assignments)) {
    routes.set(`/assignment/${id}`, body);
  }

  const send = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const listDrivers = (url, res) => {
    const page = Number(url.searchParams.get('page') ?? 0);
    const size = Number(url.searchParams.get('size') ?? 100);
    const all = Object.values(drivers);
    send(res, 200, {
      content: all.slice(page * size, page * size + size),
      page,
      size,
      total: all.length,
    });
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push({
      method: req.method,
      path: url.pathname,
      search: url.search,
      authorization: req.headers.authorization ?? null,
      gatewaySecret: req.headers['x-gateway-secret'] ?? null,
      correlationId: req.headers['x-correlation-id'] ?? null,
    });

    if (req.method === 'POST' && url.pathname === '/oauth2/token') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        if (req.headers.authorization !== basic || body !== 'grant_type=client_credentials') {
          send(res, 401, { error: 'invalid_client' });
          return;
        }
        send(res, 200, { access_token: FAKE_TOKEN, expires_in: 3600, token_type: 'Bearer' });
      });
      return;
    }

    if (req.method !== 'GET') {
      send(res, 405, { message: 'Method Not Allowed' });
      return;
    }
    if (req.headers.authorization !== `Bearer ${FAKE_TOKEN}`) {
      send(res, 401, { message: 'Unauthorized' });
      return;
    }
    if (failing.has(url.pathname)) {
      send(res, 500, { message: 'Internal Server Error' });
      return;
    }
    if (url.pathname === '/drivers') {
      listDrivers(url, res);
      return;
    }
    if (routes.has(url.pathname)) {
      send(res, 200, routes.get(url.pathname));
      return;
    }
    send(res, 404, { message: 'Not Found' });
  });

  return {
    requests,
    clientId: FAKE_CLIENT_ID,
    clientSecret: FAKE_CLIENT_SECRET,
    token: FAKE_TOKEN,
    baseUrl: null,
    async start() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      this.baseUrl = `http://127.0.0.1:${server.address().port}`;
      return this.baseUrl;
    },
    async stop() {
      const closed = new Promise((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
    },
  };
};

module.exports = {
  createFakeReferenceGateway,
  FAKE_CLIENT_ID,
  FAKE_CLIENT_SECRET,
  FAKE_TOKEN,
};
