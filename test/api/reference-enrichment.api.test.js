const request = require('supertest');
const { createApp } = require('../../src/adapters/in/http/app');
const {
  createNotificationController,
} = require('../../src/adapters/in/http/controllers/notification.controller');
const { createTestContext, createFakeReferenceClient } = require('../helpers/test-context');

const manualDriverBody = {
  type: 'GENERAL',
  severity: 'INFO',
  recipient_role: 'DRIVER',
  recipient_user_id: 'DRV-1',
  message: 'Mensaje manual para el conductor',
};

const buildApp = (context) =>
  createApp({
    notificationController: createNotificationController(context.useCases),
    readiness: async () => ({ statusCode: 200, body: { status: 'READY' } }),
    metrics: {
      middleware: (req, res, next) => next(),
      contentType: 'text/plain',
      render: async () => '',
    },
    logger: null,
    enableSwagger: false,
  });

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('POST /notifications DRIVER con G9', () => {
  test('sin contacto local resuelve el correo por G9 y responde 201', async () => {
    const context = createTestContext({
      referenceClient: createFakeReferenceClient({
        drivers: { 'DRV-1': { id: 'DRV-1', email: 'driver@example.invalid' } },
      }),
    });
    const response = await request(buildApp(context)).post('/notifications').send(manualDriverBody);

    expect(response.status).toBe(201);
    const notification = context.state.notifications.get(response.body.notification_id);
    expect(notification).toMatchObject({
      recipient_email: 'driver@example.invalid',
      recipient_email_source: 'REMOTE_API',
    });
    await flush();
    expect(context.state.driverContacts.get('DRV-1')).toMatchObject({ source: 'API' });
    expect(JSON.stringify(response.body)).not.toContain('driver@example.invalid');
  });

  test.each([
    ['G9 responde 404', null],
    ['G9 caído', Object.assign(new Error('down'), { code: 'TIMEOUT' })],
  ])('%s → 400 RECIPIENT_NOT_CONFIGURED genérico', async (_label, answer) => {
    const context = createTestContext({
      referenceClient: createFakeReferenceClient({ drivers: { 'DRV-1': answer } }),
    });
    const response = await request(buildApp(context)).post('/notifications').send(manualDriverBody);

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      codigo: 'INVALID_DATA',
      mensaje: 'No fue posible resolver el destinatario',
      errores: [{ campo: 'recipient_user_id', codigo: 'RECIPIENT_NOT_CONFIGURED' }],
    });
    expect(context.state.notifications.size).toBe(0);
  });

  test('contacto desactivado no consulta G9 y responde 400', async () => {
    const client = createFakeReferenceClient({
      drivers: { 'DRV-1': { id: 'DRV-1', email: 'driver@example.invalid' } },
    });
    const context = createTestContext({ referenceClient: client });
    context.state.driverContacts.set('DRV-1', {
      driver_id: 'DRV-1',
      email: 'viejo@example.invalid',
      active: false,
      source: 'ADMIN',
      updated_at: new Date('2026-10-01T00:00:00.000Z'),
      updated_by: 'admin',
    });
    const response = await request(buildApp(context)).post('/notifications').send(manualDriverBody);

    expect(response.status).toBe(400);
    expect(client.getDriver).not.toHaveBeenCalled();
  });

  test('roles fijos no consultan G9', async () => {
    const client = createFakeReferenceClient();
    const context = createTestContext({ referenceClient: client });
    const response = await request(buildApp(context)).post('/notifications').send({
      type: 'GENERAL',
      severity: 'INFO',
      recipient_role: 'MANAGEMENT',
      message: 'Aviso',
    });
    expect(response.status).toBe(201);
    expect(client.calls).toEqual([]);
  });
});
