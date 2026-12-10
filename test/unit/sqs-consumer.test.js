const { createMessageHandler } = require('../../src/adapters/in/sqs/sqs-event.consumer');
const { ServiceUnavailableError } = require('../../src/domain/errors');
const { createTestContext, createFakeReferenceClient } = require('../helpers/test-context');

const validEnvelope = {
  event_id: '11111111-1111-4111-8111-111111111111',
  event_type: 'severe_incident_reported_event',
  version: 1,
  occurred_at: '2026-10-28T10:00:00-05:00',
  source: 'incident-service',
  correlation_id: '22222222-2222-4222-8222-222222222222',
  data: { incident_id: 'inc-1' },
};

// Ejemplo real enviado por G3 Mantenimiento (CloudEvents 1.0).
const g3CloudEvent = {
  specversion: '1.0',
  id: 'evt-mpr-9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  type: 'com.fleetops.mantenimiento.preventivo.requerido',
  source: '/servicios/ms-mantenimiento',
  time: '2026-12-09T23:57:00Z',
  datacontenttype: 'application/json',
  data: {
    orden_id: '755ea1b0-9f2b-42df-94b1-c87a12345678',
    mantenimiento_id: '755ea1b0-9f2b-42df-94b1-c87a12345678',
    vehiculo_id: '01960000-0000-7000-8000-000000000001',
    tipo_mantenimiento: 'PREVENTIVO',
    motivo: 'KILOMETRAJE_SUPERADO',
    kilometraje_actual: 25400,
    umbral_km: 10000,
    dias_transcurridos: 195,
    timestamp: '2026-12-09T23:57:00Z',
  },
};

const buildMessage = (overrides = {}) => ({
  MessageId: 'msg-1',
  ReceiptHandle: 'rh-1',
  Body: JSON.stringify(validEnvelope),
  Attributes: { ApproximateReceiveCount: '1' },
  MessageAttributes: {
    event_type: { DataType: 'String', StringValue: validEnvelope.event_type },
  },
  ...overrides,
});

const buildHarness = ({
  processDomainEvent,
  receiveCount = 1,
  overrides = {},
  sourceAllowlist = [],
} = {}) => {
  const sqsClient = { send: jest.fn().mockResolvedValue({}) };
  const deadLetterPublisher = { publish: jest.fn().mockResolvedValue() };
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const metrics = { dlqMessages: { inc: jest.fn() } };
  const handler = createMessageHandler({
    sqsClient,
    sqsConfig: { consumerRetryDelaysMs: [2000, 10000, 30000], maxReceiveCount: 4 },
    queueUrl: 'http://localhost/queue',
    processDomainEvent: processDomainEvent ?? jest.fn().mockResolvedValue({ status: 'processed' }),
    deadLetterPublisher,
    logger,
    metrics,
    sourceAllowlist,
  });
  const message = buildMessage({
    Attributes: { ApproximateReceiveCount: String(receiveCount) },
    ...overrides,
  });
  return { handler, message, sqsClient, deadLetterPublisher, logger, metrics };
};

const commandsOf = (sqsClient, name) =>
  sqsClient.send.mock.calls.map((call) => call[0]).filter((cmd) => cmd.constructor.name === name);

describe('consumidor SQS', () => {
  test('procesa y borra el mensaje sin tocar la visibilidad', async () => {
    const { handler, message, sqsClient, deadLetterPublisher } = buildHarness();

    await handler(message);

    expect(commandsOf(sqsClient, 'DeleteMessageCommand')).toHaveLength(1);
    expect(commandsOf(sqsClient, 'ChangeMessageVisibilityCommand')).toHaveLength(0);
    expect(deadLetterPublisher.publish).not.toHaveBeenCalled();
  });

  test('envía a DLQ un source no permitido y borra el mensaje', async () => {
    const { handler, message, sqsClient, deadLetterPublisher } = buildHarness({
      sourceAllowlist: ['fuel'],
    });

    await handler(message);

    expect(deadLetterPublisher.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'INVALID_ENVELOPE',
      }),
    );
    expect(commandsOf(sqsClient, 'DeleteMessageCommand')).toHaveLength(1);
  });

  test('envía a DLQ un sobre inválido y borra el mensaje', async () => {
    const { handler, sqsClient, deadLetterPublisher } = buildHarness();
    const message = buildMessage({ Body: '{"event_id":"no-uuid"}' });

    await handler(message);

    expect(deadLetterPublisher.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'INVALID_ENVELOPE',
        context: expect.objectContaining({ receive_count: 1 }),
      }),
    );
    expect(commandsOf(sqsClient, 'DeleteMessageCommand')).toHaveLength(1);
  });

  test('envía a DLQ un error permanente de datos', async () => {
    const error = new (require('../../src/domain/errors').InvalidDataError)('Datos inválidos');
    const { handler, message, deadLetterPublisher } = buildHarness({
      processDomainEvent: jest.fn().mockRejectedValue(error),
    });

    await handler(message);

    expect(deadLetterPublisher.publish).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'INVALID_EVENT_DATA' }),
    );
  });

  test.each([
    [1, 2],
    [2, 10],
    [3, 30],
  ])(
    'reprograma la visibilidad con receive_count=%i en %i segundos',
    async (receiveCount, expectedSeconds) => {
      const { handler, message, sqsClient, deadLetterPublisher } = buildHarness({
        processDomainEvent: jest.fn().mockRejectedValue(new ServiceUnavailableError('caído')),
        receiveCount,
      });

      await handler(message);

      const [command] = commandsOf(sqsClient, 'ChangeMessageVisibilityCommand');
      expect(command.input.VisibilityTimeout).toBe(expectedSeconds);
      expect(commandsOf(sqsClient, 'DeleteMessageCommand')).toHaveLength(0);
      expect(deadLetterPublisher.publish).not.toHaveBeenCalled();
    },
  );

  test('al alcanzar maxReceiveCount envía a DLQ con MAX_RECEIVE_COUNT', async () => {
    const { handler, message, sqsClient, deadLetterPublisher } = buildHarness({
      processDomainEvent: jest.fn().mockRejectedValue(new ServiceUnavailableError('caído')),
      receiveCount: 4,
    });

    await handler(message);

    expect(deadLetterPublisher.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'MAX_RECEIVE_COUNT',
        context: expect.objectContaining({ receive_count: 4 }),
      }),
    );
    expect(commandsOf(sqsClient, 'ChangeMessageVisibilityCommand')).toHaveLength(0);
    expect(commandsOf(sqsClient, 'DeleteMessageCommand')).toHaveLength(1);
  });

  test('si la publicación en DLQ falla, no borra el mensaje', async () => {
    const { handler, message, sqsClient, deadLetterPublisher } = buildHarness({
      processDomainEvent: jest.fn().mockRejectedValue(new ServiceUnavailableError('caído')),
      receiveCount: 4,
    });
    deadLetterPublisher.publish.mockRejectedValueOnce(new Error('DLQ caída'));

    await expect(handler(message)).rejects.toThrow('DLQ caída');
    expect(commandsOf(sqsClient, 'DeleteMessageCommand')).toHaveLength(0);
  });
  test('con G7/G9/G2 caídos el evento se procesa, se borra y no va a la DLQ', async () => {
    const down = Object.assign(new Error('down'), { code: 'CIRCUIT_OPEN' });
    const context = createTestContext({
      referenceClient: createFakeReferenceClient({
        vehicles: { 'VEH-001': down },
        drivers: { 'DRV-001': down },
      }),
    });
    const envelope = {
      ...validEnvelope,
      data: {
        incident_id: 'INC-001',
        assignment_id: 'ASG-001',
        vehicle_id: 'VEH-001',
        driver_id: 'DRV-001',
        severity: 'severe',
        description: 'Choque',
        reported_at: '2026-10-28T09:50:00-05:00',
      },
    };
    const { handler, message, sqsClient, deadLetterPublisher } = buildHarness({
      processDomainEvent: context.useCases.processDomainEvent,
      overrides: { Body: JSON.stringify(envelope) },
    });

    await handler(message);

    expect(commandsOf(sqsClient, 'DeleteMessageCommand')).toHaveLength(1);
    expect(deadLetterPublisher.publish).not.toHaveBeenCalled();
    expect([...context.state.notifications.values()][0].subject).toContain('VEH-001');
  });

  test('un CloudEvent de G3 no va a la DLQ y llega normalizado al caso de uso', async () => {
    const processDomainEvent = jest.fn().mockResolvedValue({ status: 'ignored' });
    const { handler, message, sqsClient, deadLetterPublisher } = buildHarness({
      processDomainEvent,
      overrides: {
        Body: JSON.stringify(g3CloudEvent),
        MessageAttributes: {
          event_type: { DataType: 'String', StringValue: g3CloudEvent.type },
        },
      },
    });

    await handler(message);

    expect(deadLetterPublisher.publish).not.toHaveBeenCalled();
    expect(processDomainEvent).toHaveBeenCalledTimes(1);
    const [envelope] = processDomainEvent.mock.calls[0];
    expect(envelope.event_id).toBe('evt-mpr-9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d');
    expect(envelope.event_type).toBe(g3CloudEvent.type);
    expect(envelope.occurred_at).toBe(g3CloudEvent.time);
    expect(envelope.data).toEqual(g3CloudEvent.data);
    expect(commandsOf(sqsClient, 'DeleteMessageCommand')).toHaveLength(1);
  });
});
