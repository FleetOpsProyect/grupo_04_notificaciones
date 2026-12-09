const http = require('node:http');
const { createM2mTokenProvider } = require('../../src/adapters/out/http/m2m-token.provider');
const { createReferenceDataClient } = require('../../src/adapters/out/http/reference-data.client');
const { createTestContext, eventEnvelope } = require('../helpers/test-context');

// Servidor local que simula Cognito (token) y el API Gateway (G7/G9/G2) con fixtures saneados.
const BASIC = `Basic ${Buffer.from('client-id:client-secret').toString('base64')}`;
const TOKEN = 'token-e2e';

const FIXTURES = {
  '/vehicles/VEH-001': {
    vehicle_id: 'VEH-001',
    plate: 'ABC123',
    brand: 'Renault',
    model: 'Logan',
    status: 'ON_ROUTE',
    deleted: false,
    notes: 'no se usa',
  },
  '/vehicles/VEH-002': {
    vehicle_id: 'VEH-002',
    plate: 'XYZ987',
    brand: 'Chevrolet',
    model: 'Spark',
    status: 'ACTIVE',
    deleted: false,
  },
  '/drivers/DRV-001': {
    id: 'DRV-001',
    full_name: 'Conductor Demo',
    document_number: '0000000000',
    phone: '0000000000',
    email: 'driver@example.invalid',
    status: 'ACTIVE',
  },
  '/assignment/ASG-002': { id: 'ASG-002', vehicle_id: 'VEH-002', driver_id: 'DRV-001' },
};

const startServer = () => {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, headers: req.headers });
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'POST' && req.url === '/oauth2/token') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        if (req.headers.authorization !== BASIC || body !== 'grant_type=client_credentials') {
          send(401, { error: 'invalid_client' });
          return;
        }
        send(200, { access_token: TOKEN, expires_in: 3600, token_type: 'Bearer' });
      });
      return;
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      send(401, { message: 'Unauthorized' });
      return;
    }
    const fixture = FIXTURES[req.url];
    if (!fixture) {
      send(404, { codigo: 'RECURSO_NO_ENCONTRADO' });
      return;
    }
    send(200, fixture);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, requests, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
};

describe('E2E de enriquecimiento con Cognito y API Gateway simulados', () => {
  let fake;

  beforeAll(async () => {
    fake = await startServer();
  });

  afterAll(async () => {
    await new Promise((resolve) => fake.server.close(resolve));
  });

  const buildContext = () => {
    const tokenProvider = createM2mTokenProvider({
      tokenUrl: `${fake.baseUrl}/oauth2/token`,
      clientId: 'client-id',
      clientSecret: 'client-secret',
      timeoutMs: 1000,
    });
    const referenceClient = createReferenceDataClient({
      apiGatewayUrl: fake.baseUrl,
      tokenProvider,
      timeoutMs: 1000,
    });
    return createTestContext({ referenceClient, referenceOptions: { budgetMs: 2000 } });
  };

  test('combustible: placa del vehículo y correo del conductor por HTTP real', async () => {
    const context = buildContext();
    const result = await context.useCases.processDomainEvent(
      eventEnvelope({
        event_id: '33333333-3333-4333-8333-333333333333',
        event_type: 'fuel_anomaly_detected_event',
        data: {
          fuel_record_id: 'FUEL-001',
          assignment_id: 'ASG-001',
          vehicle_id: 'VEH-001',
          driver_id: 'DRV-001',
          route_id: 'RUT-001',
          efficiency_km_per_gallon: 28.5,
          average_efficiency_km_per_gallon: 42.1,
          gallons_purchased: 10,
          total_cost: 165000,
          recorded_at: '2026-11-30T14:45:00-05:00',
        },
      }),
    );
    expect(result.status).toBe('processed');

    const notifications = [...context.state.notifications.values()];
    for (const notification of notifications) {
      expect(notification.subject).toBe('[FleetOps] Consumo anómalo en el vehículo ABC123');
    }
    expect(notifications.find((item) => item.recipient_role === 'DRIVER')).toMatchObject({
      recipient_email: 'driver@example.invalid',
      recipient_email_source: 'REMOTE_API',
    });

    const dispatched = await context.useCases.dispatchPendingNotifications({ limit: 10 });
    expect(dispatched.sent).toBe(2);

    const gatewayRequests = fake.requests.filter((item) => item.method === 'GET');
    for (const request of gatewayRequests) {
      expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(request.headers['x-gateway-secret']).toBeUndefined();
    }
    expect(fake.requests.filter((item) => item.url === '/oauth2/token')).toHaveLength(1);
  });

  test('asignación interrumpida: placa nueva vía G2 + G7', async () => {
    const context = buildContext();
    await context.useCases.processDomainEvent(
      eventEnvelope({
        event_id: '44444444-4444-4444-8444-444444444444',
        event_type: 'interrupted_assignment_event',
        data: {
          assignment_id: 'ASG-001',
          vehicle_id: 'VEH-001',
          driver_id: 'DRV-001',
          employee_id: 'EMP-001',
          employee_email: 'empleado@example.invalid',
          incident_id: 'INC-001',
          reassignment_result: 'AUTOMATIC_SUCCESSFUL',
          new_assignment_id: 'ASG-002',
        },
      }),
    );
    const [notification] = context.state.notifications.values();
    expect(notification.message).toContain('Tu asignación del vehículo ABC123 (Renault Logan)');
    expect(notification.message).toContain('Nuevo vehículo asignado: XYZ987 (Chevrolet Spark).');
  });

  test('vehículo inexistente en G7: se conserva el UUID', async () => {
    const context = buildContext();
    await context.useCases.processDomainEvent(
      eventEnvelope({
        event_id: '55555555-5555-4555-8555-555555555555',
        data: {
          incident_id: 'INC-404',
          assignment_id: 'ASG-001',
          vehicle_id: 'VEH-404',
          driver_id: 'DRV-001',
          severity: 'severe',
          description: 'Choque',
          reported_at: '2026-10-22T14:50:00.000Z',
        },
      }),
    );
    const [notification] = context.state.notifications.values();
    expect(notification.subject).toContain('VEH-404');
  });
});
