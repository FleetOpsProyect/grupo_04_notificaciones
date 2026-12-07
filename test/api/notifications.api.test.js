const request = require('supertest');
const { createApp } = require('../../src/adapters/in/http/app');
const {
  createNotificationController,
} = require('../../src/adapters/in/http/controllers/notification.controller');
const { createTestContext, eventEnvelope } = require('../helpers/test-context');
const { ServiceUnavailableError } = require('../../src/domain/errors');

const manualBody = {
  type: 'GENERAL',
  severity: 'INFO',
  recipient_role: 'MANAGEMENT',
  message: 'Mensaje manual de prueba',
  reference_id: 'REF-1',
};

const driverContact = (overrides = {}) => ({
  driver_id: 'DRV-1',
  email: 'conductor@example.invalid',
  active: true,
  source: 'ADMIN',
  updated_at: new Date('2026-10-01T00:00:00.000Z'),
  updated_by: 'admin@example.invalid',
  ...overrides,
});

const fakeMetrics = () => ({
  middleware: (req, res, next) => next(),
  contentType: 'text/plain; version=0.0.4',
  render: async () => 'notifications_created_total 3\n',
});

const buildApp = (context, readinessStatus = 200) => {
  const controller = createNotificationController(context.useCases);
  return createApp({
    notificationController: controller,
    readiness: async () => ({
      statusCode: readinessStatus,
      body: {
        status: readinessStatus === 200 ? 'READY' : 'NOT_READY',
        checks: { database: { status: readinessStatus === 200 ? 'UP' : 'DOWN' } },
      },
    }),
    metrics: fakeMetrics(),
    logger: null,
    enableSwagger: false,
  });
};

describe('HTTP API de notificaciones', () => {
  test('POST crea una notificación con Location y correlation id', async () => {
    const context = createTestContext();
    const app = buildApp(context);
    const response = await request(app)
      .post('/notifications')
      .set('x-correlation-id', 'corr-http')
      .send({ ...manualBody, campo_desconocido: 'ignorado' });

    expect(response.status).toBe(201);
    expect(response.headers.location).toBe(`/notifications/${response.body.notification_id}`);
    expect(response.headers['x-correlation-id']).toBe('corr-http');
    expect(response.body).toMatchObject({
      delivery_status: 'PENDING',
    });
    expect(context.state.notifications.size).toBe(1);
  });

  test('POST rechaza datos inválidos y JSON malformado', async () => {
    const context = createTestContext();
    const app = buildApp(context);
    const invalid = await request(app)
      .post('/notifications')
      .send({ ...manualBody, severity: 'OTRO' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.codigo).toBe('INVALID_DATA');
    expect(invalid.body.errores[0].campo).toBe('severity');

    const employee = await request(app)
      .post('/notifications')
      .send({ ...manualBody, recipient_role: 'EMPLOYEE' });
    expect(employee.status).toBe(400);

    const malformed = await request(app)
      .post('/notifications')
      .set('Content-Type', 'application/json')
      .send('{"type":');
    expect(malformed.status).toBe(400);
    expect(malformed.body.codigo).toBe('MALFORMED_JSON');
  });

  describe('errores de cliente (F6-08)', () => {
    const ERROR_BODY_KEYS = ['codigo', 'correlation_id', 'mensaje', 'ruta', 'timestamp'];

    const expectNoRecords = (context) => {
      expect(context.state.alerts.size).toBe(0);
      expect(context.state.notifications.size).toBe(0);
      expect(context.state.outboxEvents.size).toBe(0);
    };

    test.each([
      ['reference_id', { reference_id: 'f6-\ud800' }],
      ['message', { message: 'Mensaje con surrogate \udc00 suelto' }],
    ])(
      'rechaza %s con surrogate UTF-16 no emparejado sin llegar al repositorio',
      async (campo, override) => {
        const context = createTestContext();
        const unitOfWork = jest.spyOn(context.unitOfWork, 'run');
        const response = await request(buildApp(context))
          .post('/notifications')
          .send({ ...manualBody, ...override });

        expect(response.status).toBe(400);
        expect(response.body.codigo).toBe('INVALID_DATA');
        expect(response.body.errores).toContainEqual({ campo, codigo: 'INVALID_UNICODE' });
        expect(unitOfWork).not.toHaveBeenCalled();
        expectNoRecords(context);
      },
    );

    test('rechaza recipient_user_id con surrogate sin consultar driver_contacts', async () => {
      const context = createTestContext();
      const lookup = jest.spyOn(context.repositories.driverContacts, 'findById');
      const response = await request(buildApp(context))
        .post('/notifications')
        .send({ ...manualBody, recipient_role: 'DRIVER', recipient_user_id: 'DRV-\ud800' });

      expect(response.status).toBe(400);
      expect(response.body.errores).toContainEqual({
        campo: 'recipient_user_id',
        codigo: 'INVALID_UNICODE',
      });
      expect(lookup).not.toHaveBeenCalled();
      expectNoRecords(context);
    });

    test('acepta pares surrogate válidos (emoji) en el mensaje', async () => {
      const context = createTestContext();
      const response = await request(buildApp(context))
        .post('/notifications')
        .send({ ...manualBody, message: 'Revisión completada \u{1F69A}' });

      expect(response.status).toBe(201);
    });

    test('responde 413 cuando el cuerpo supera el límite', async () => {
      const context = createTestContext();
      const response = await request(buildApp(context))
        .post('/notifications')
        .send({ ...manualBody, message: 'x'.repeat(150 * 1024) });

      expect(response.status).toBe(413);
      expect(response.body.codigo).toBe('PAYLOAD_TOO_LARGE');
      expect(Object.keys(response.body).sort()).toEqual(ERROR_BODY_KEYS);
      expectNoRecords(context);
    });

    test('responde 415 cuando el charset no es soportado', async () => {
      const context = createTestContext();
      const response = await request(buildApp(context))
        .post('/notifications')
        .set('Content-Type', 'application/json; charset=iso-8859-1')
        .send(JSON.stringify(manualBody));

      expect(response.status).toBe(415);
      expect(response.body.codigo).toBe('UNSUPPORTED_MEDIA_TYPE');
      expect(Object.keys(response.body).sort()).toEqual(ERROR_BODY_KEYS);
      expectNoRecords(context);
    });

    test('responde 415 cuando el content-encoding no es soportado', async () => {
      const context = createTestContext();
      const response = await request(buildApp(context))
        .post('/notifications')
        .set('Content-Type', 'application/json')
        .set('Content-Encoding', 'f6-desconocido')
        .send(JSON.stringify(manualBody));

      expect(response.status).toBe(415);
      expect(response.body.codigo).toBe('UNSUPPORTED_MEDIA_TYPE');
      expectNoRecords(context);
    });

    test('responde 400 cuando el cuerpo comprimido está corrupto', async () => {
      const context = createTestContext();
      const response = await request(buildApp(context))
        .post('/notifications')
        .set('Content-Type', 'application/json')
        .set('Content-Encoding', 'gzip')
        .send('esto no es gzip');

      expect(response.status).toBe(400);
      expect(response.body.codigo).toBe('MALFORMED_REQUEST');
      expect(Object.keys(response.body).sort()).toEqual(ERROR_BODY_KEYS);
      expectNoRecords(context);
    });

    test('sigue respondiendo 503 cuando Firestore no está disponible', async () => {
      const context = createTestContext();
      jest
        .spyOn(context.unitOfWork, 'run')
        .mockRejectedValue(new ServiceUnavailableError('Firestore no está disponible'));
      const response = await request(buildApp(context)).post('/notifications').send(manualBody);

      expect(response.status).toBe(503);
      expect(response.body.codigo).toBe('SERVICE_UNAVAILABLE');
    });
  });

  test('POST DRIVER resuelve el correo desde driver_contacts y lo enmascara', async () => {
    const context = createTestContext();
    context.state.driverContacts.set('DRV-1', driverContact());
    const app = buildApp(context);
    const created = await request(app)
      .post('/notifications')
      .send({
        ...manualBody,
        recipient_role: 'DRIVER',
        recipient_user_id: 'DRV-1',
      });

    expect(created.status).toBe(201);
    const stored = context.state.notifications.get(created.body.notification_id);
    expect(stored.recipient_email).toBe('conductor@example.invalid');
    expect(stored.recipient_email_source).toBe('FIRESTORE_DRIVER');
    const detail = await request(app).get(`/notifications/${created.body.notification_id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      recipient_role: 'DRIVER',
      recipient_user_id: 'DRV-1',
      recipient_email: 'c***@example.invalid',
    });
    expect(JSON.stringify(detail.body)).not.toContain('conductor@example.invalid');
  });

  test('POST DRIVER con recipient_email responde 400 y no crea registros', async () => {
    const context = createTestContext();
    context.state.driverContacts.set('DRV-1', driverContact());
    const app = buildApp(context);
    const response = await request(app)
      .post('/notifications')
      .send({
        ...manualBody,
        recipient_role: 'DRIVER',
        recipient_user_id: 'DRV-1',
        recipient_email: 'destino-elegido@example.invalid',
      });

    expect(response.status).toBe(400);
    expect(response.body.codigo).toBe('INVALID_DATA');
    expect(response.body.errores).toContainEqual({
      campo: 'recipient_email',
      codigo: 'RECIPIENT_EMAIL_NOT_ALLOWED',
    });
    expect(context.state.alerts.size).toBe(0);
    expect(context.state.notifications.size).toBe(0);
    expect(context.state.outboxEvents.size).toBe(0);
  });

  test('POST DRIVER sin correo resoluble responde RECIPIENT_NOT_CONFIGURED genérico', async () => {
    const context = createTestContext();
    const app = buildApp(context);
    const response = await request(app)
      .post('/notifications')
      .send({
        ...manualBody,
        recipient_role: 'DRIVER',
        recipient_user_id: 'DRV-SIN-CONTACTO',
      });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      codigo: 'INVALID_DATA',
      mensaje: 'No fue posible resolver el destinatario',
      errores: [{ campo: 'recipient_user_id', codigo: 'RECIPIENT_NOT_CONFIGURED' }],
    });
    expect(JSON.stringify(response.body)).not.toContain('DRV-SIN-CONTACTO');
    expect(context.state.notifications.size).toBe(0);
  });

  test('POST DRIVER responde igual con contacto inexistente o inactivo (F6-05)', async () => {
    const context = createTestContext();
    context.state.driverContacts.set('DRV-INACTIVO', driverContact({ active: false }));
    const app = buildApp(context);
    const uniformPart = ({ status, body }) => ({
      status,
      codigo: body.codigo,
      mensaje: body.mensaje,
      errores: body.errores,
    });

    const missing = await request(app)
      .post('/notifications')
      .send({ ...manualBody, recipient_role: 'DRIVER', recipient_user_id: 'DRV-INEXISTENTE' });
    const inactive = await request(app)
      .post('/notifications')
      .send({ ...manualBody, recipient_role: 'DRIVER', recipient_user_id: 'DRV-INACTIVO' });

    expect(uniformPart(inactive)).toEqual(uniformPart(missing));
    expect(JSON.stringify(inactive.body)).not.toContain('example.invalid');
  });

  test('POST rechaza recipient_email o recipient_user_id en roles distintos de DRIVER', async () => {
    const context = createTestContext();
    const app = buildApp(context);
    const withEmail = await request(app)
      .post('/notifications')
      .send({ ...manualBody, recipient_email: 'x@example.com' });
    expect(withEmail.status).toBe(400);
    expect(withEmail.body.errores).toContainEqual({
      campo: 'recipient_email',
      codigo: 'RECIPIENT_EMAIL_NOT_ALLOWED',
    });

    const withUserId = await request(app)
      .post('/notifications')
      .send({ ...manualBody, recipient_user_id: 'usr-1' });
    expect(withUserId.status).toBe(400);
    expect(withUserId.body.errores).toContainEqual({
      campo: 'recipient_user_id',
      codigo: 'VALUE_NOT_ALLOWED',
    });
  });

  test('GET filtra notificaciones por DRIVER', async () => {
    const context = createTestContext();
    context.state.driverContacts.set('DRV-1', driverContact());
    await context.useCases.createManualNotification({
      type: 'GENERAL',
      severity: 'INFO',
      recipient_role: 'DRIVER',
      recipient_user_id: 'DRV-1',
      message: 'Mensaje para conductor',
      correlation_id: 'corr',
    });
    await context.useCases.createManualNotification({
      type: 'GENERAL',
      severity: 'INFO',
      recipient_role: 'MANAGEMENT',
      message: 'Mensaje para gerencia',
      correlation_id: 'corr',
    });
    const app = buildApp(context);

    const listed = await request(app).get('/notifications').query({ recipient_role: 'DRIVER' });
    expect(listed.status).toBe(200);
    expect(listed.body.total).toBe(1);
    expect(listed.body.content[0]).toMatchObject({
      recipient_role: 'DRIVER',
      recipient_user_id: 'DRV-1',
      recipient_email: 'c***@example.invalid',
    });
  });

  test('GET /status devuelve conteos agregados', async () => {
    const context = createTestContext();
    await context.useCases.processDomainEvent(eventEnvelope());
    const app = buildApp(context);
    const response = await request(app).get('/notifications/status');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      critical_alerts_pending: 1,
      total_notifications: 2,
      deliveries: { pending: 2, sent: 0, failed: 0 },
    });
  });

  test('GET lista, filtra y valida parámetros', async () => {
    const context = createTestContext();
    await request(buildApp(context)).post('/notifications').send(manualBody);
    await context.useCases.processDomainEvent(eventEnvelope());
    const app = buildApp(context);

    const listed = await request(app)
      .get('/notifications')
      .query({ severity: 'CRITICAL', page: 0, size: 1 });
    expect(listed.status).toBe(200);
    expect(listed.body.total).toBe(2);
    expect(listed.body.content).toHaveLength(1);
    expect(listed.body.summary.by_severity.CRITICAL).toBe(2);

    const invalid = await request(app).get('/notifications?size=500');
    expect(invalid.status).toBe(400);
    expect(invalid.body.codigo).toBe('INVALID_PARAMETERS');

    const excessiveOffset = await request(app).get('/notifications?page=101&size=100');
    expect(excessiveOffset.status).toBe(400);
    expect(excessiveOffset.body.codigo).toBe('INVALID_PARAMETERS');

    const dateOnly = await request(app).get('/notifications?date_from=2026-10-22');
    expect(dateOnly.status).toBe(400);
    expect(dateOnly.body.codigo).toBe('INVALID_PARAMETERS');

    const dateTime = await request(app).get(
      '/notifications?date_from=2026-10-01T00:00:00-05:00&date_to=2026-10-31T23:59:59-05:00',
    );
    expect(dateTime.status).toBe(200);
    expect(dateTime.body.total).toBe(3);
  });

  test('GET pagina con cursor y valida el parámetro (F6-02/F6-04)', async () => {
    const context = createTestContext();
    await request(buildApp(context)).post('/notifications').send(manualBody);
    await context.useCases.processDomainEvent(eventEnvelope());
    const app = buildApp(context);

    const first = await request(app).get('/notifications').query({ size: 2 });
    expect(first.status).toBe(200);
    expect(first.body.next_cursor).toEqual(expect.any(String));

    const second = await request(app)
      .get('/notifications')
      .query({ size: 2, cursor: first.body.next_cursor });
    expect(second.status).toBe(200);
    expect(second.body.content).toHaveLength(1);
    expect(second.body.next_cursor).toBeNull();

    const invalid = await request(app).get('/notifications?cursor=xyz');
    expect(invalid.status).toBe(400);
    expect(invalid.body.codigo).toBe('INVALID_PARAMETERS');
    expect(invalid.body.errores).toContainEqual({ campo: 'cursor', codigo: 'INVALID_CURSOR' });

    const withPage = await request(app)
      .get('/notifications')
      .query({ page: 1, cursor: first.body.next_cursor });
    expect(withPage.status).toBe(400);
    expect(withPage.body.errores).toContainEqual({ campo: 'cursor', codigo: 'CURSOR_WITH_PAGE' });
  });

  test('GET por id enmascara el correo y valida el UUID', async () => {
    const context = createTestContext();
    const processed = await context.useCases.processDomainEvent(
      eventEnvelope({
        event_type: 'interrupted_assignment_event',
        data: {
          assignment_id: 'ASG-1',
          vehicle_id: 'VEH-1',
          driver_id: 'DRV-1',
          employee_id: 'EMP-1',
          employee_email: 'empleado@example.com',
          incident_id: 'INC-1',
          reassignment_result: 'MANUAL_REQUIRED',
        },
      }),
    );
    const app = buildApp(context);
    const response = await request(app).get(`/notifications/${processed.notification_ids[0]}`);
    expect(response.status).toBe(200);
    expect(response.body.recipient_email).toBe('e***@example.com');

    const invalid = await request(app).get('/notifications/no-es-uuid');
    expect(invalid.status).toBe(400);
    expect(invalid.body.codigo).toBe('INVALID_PARAMETERS');

    const missing = await request(app).get('/notifications/00000000-0000-4000-8000-000000000099');
    expect(missing.status).toBe(404);
    expect(missing.body.codigo).toBe('NOTIFICATION_NOT_FOUND');
  });

  test('PUT acknowledgement es idempotente', async () => {
    const context = createTestContext();
    const created = await request(buildApp(context)).post('/notifications').send(manualBody);
    const app = buildApp(context);
    const first = await request(app).put(
      `/notifications/${created.body.notification_id}/acknowledgement`,
    );
    expect(first.status).toBe(200);
    expect(first.body.acknowledgement_status).toBe('ACKNOWLEDGED');
    const second = await request(app).put(
      `/notifications/${created.body.notification_id}/acknowledgement`,
    );
    expect(second.status).toBe(200);
    expect(second.body.acknowledged_at).toBe(first.body.acknowledged_at);
  });

  test('expone health, readiness, metrics y 404', async () => {
    const app = buildApp(createTestContext());
    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('UP');

    const ready = await request(app).get('/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('READY');

    const metrics = await request(app).get('/metrics');
    expect(metrics.status).toBe(200);
    expect(metrics.text).toContain('notifications_created_total');

    const missing = await request(app).get('/ruta-inexistente');
    expect(missing.status).toBe(404);
    expect(missing.body.codigo).toBe('NOT_FOUND');
  });

  test('readiness responde 503 cuando Firestore no está disponible', async () => {
    const app = buildApp(createTestContext(), 503);
    const response = await request(app).get('/ready');
    expect(response.status).toBe(503);
    expect(response.body.status).toBe('NOT_READY');
  });
});
