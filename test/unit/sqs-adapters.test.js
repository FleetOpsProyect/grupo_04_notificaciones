const { randomUUID } = require('node:crypto');
const { mapSqsMessageToEnvelope } = require('../../src/adapters/in/sqs/sqs-message.mapper');
const {
  createSqsDeadLetterPublisher,
} = require('../../src/adapters/out/sqs/sqs-dead-letter.publisher');
const { InvalidDataError } = require('../../src/domain/errors');

const buildEnvelope = (overrides = {}) => ({
  event_id: randomUUID(),
  event_type: 'severe_incident_reported_event',
  version: 1,
  occurred_at: '2026-10-28T10:00:00-05:00',
  source: 'incidentes',
  correlation_id: randomUUID(),
  data: { incident_id: 'inc-1' },
  ...overrides,
});

// Ejemplo real enviado por G3 Mantenimiento (CloudEvents 1.0).
const G3_CLOUD_EVENT = Object.freeze({
  specversion: '1.0',
  id: 'evt-mpr-9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
  type: 'com.fleetops.mantenimiento.preventivo.requerido',
  source: '/servicios/ms-mantenimiento',
  time: '2026-12-09T23:57:00Z',
  datacontenttype: 'application/json',
  data: Object.freeze({
    orden_id: '755ea1b0-9f2b-42df-94b1-c87a12345678',
    mantenimiento_id: '755ea1b0-9f2b-42df-94b1-c87a12345678',
    vehiculo_id: '01960000-0000-7000-8000-000000000001',
    tipo_mantenimiento: 'PREVENTIVO',
    motivo: 'KILOMETRAJE_SUPERADO',
    kilometraje_actual: 25400,
    umbral_km: 10000,
    dias_transcurridos: 195,
    timestamp: '2026-12-09T23:57:00Z',
  }),
});

const buildSnsBody = (event, messageAttributes) =>
  JSON.stringify({
    Type: 'Notification',
    MessageId: randomUUID(),
    Message: JSON.stringify(event),
    ...(messageAttributes ? { MessageAttributes: messageAttributes } : {}),
  });

describe('Adaptador de entrada SQS', () => {
  test('mapea un Body JSON directo al sobre estándar', () => {
    const envelope = buildEnvelope();
    const mapped = mapSqsMessageToEnvelope({ Body: JSON.stringify(envelope) });

    expect(mapped.event_id).toBe(envelope.event_id);
    expect(mapped.event_type).toBe(envelope.event_type);
    expect(mapped.data).toEqual(envelope.data);
  });

  test('desenvuelve el Body de una notificación SNS', () => {
    const envelope = buildEnvelope();
    const snsBody = JSON.stringify({
      Type: 'Notification',
      MessageId: randomUUID(),
      Message: JSON.stringify(envelope),
    });

    const mapped = mapSqsMessageToEnvelope({ Body: snsBody });

    expect(mapped.event_id).toBe(envelope.event_id);
  });

  test('genera correlation_id cuando el sobre no lo trae', () => {
    const envelope = buildEnvelope();
    delete envelope.correlation_id;

    const mapped = mapSqsMessageToEnvelope({ Body: JSON.stringify(envelope) });

    expect(typeof mapped.correlation_id).toBe('string');
    expect(mapped.correlation_id.length).toBeGreaterThan(0);
  });

  test('rechaza un Body sin JSON válido', () => {
    expect(() => mapSqsMessageToEnvelope({ Body: '{' })).toThrow(InvalidDataError);
  });

  test('rechaza un sobre sin evento_id UUID', () => {
    const envelope = buildEnvelope({ event_id: 'no-es-uuid' });

    expect(() => mapSqsMessageToEnvelope({ Body: JSON.stringify(envelope) })).toThrow(
      InvalidDataError,
    );
  });

  test('rechaza un mensaje SQS sin Body', () => {
    expect(() => mapSqsMessageToEnvelope({})).toThrow('Mensaje SQS sin Body');
  });

  test('propaga la allowlist de source al sobre', () => {
    const envelope = buildEnvelope({ source: 'fuel' });
    expect(() =>
      mapSqsMessageToEnvelope(
        { Body: JSON.stringify(envelope) },
        { sourceAllowlist: ['incident'] },
      ),
    ).toThrow('source no está permitido');
    expect(
      mapSqsMessageToEnvelope({ Body: JSON.stringify(envelope) }, { sourceAllowlist: ['FUEL'] })
        .event_id,
    ).toBe(envelope.event_id);
  });

  test('valida el message attribute event_type', () => {
    const envelope = buildEnvelope();
    expect(() =>
      mapSqsMessageToEnvelope({
        Body: JSON.stringify(envelope),
        MessageAttributes: {
          event_type: { DataType: 'String', StringValue: 'minor_incident_reported_event' },
        },
      }),
    ).toThrow('no coincide');

    const mapped = mapSqsMessageToEnvelope({
      Body: JSON.stringify(envelope),
      MessageAttributes: {
        event_type: { DataType: 'String', StringValue: envelope.event_type },
      },
    });
    expect(mapped.event_id).toBe(envelope.event_id);
  });
});

describe('Adaptador de entrada SQS con CloudEvents de G3', () => {
  test('mapea el CloudEvent de G3 en un Body directo al sobre interno', () => {
    const mapped = mapSqsMessageToEnvelope({ Body: JSON.stringify(G3_CLOUD_EVENT) });

    expect(mapped).toEqual({
      event_id: G3_CLOUD_EVENT.id,
      event_type: G3_CLOUD_EVENT.type,
      version: '1.0',
      occurred_at: G3_CLOUD_EVENT.time,
      source: G3_CLOUD_EVENT.source,
      correlation_id: expect.any(String),
      data: G3_CLOUD_EVENT.data,
    });
  });

  test('desenvuelve el CloudEvent de G3 publicado por SNS', () => {
    const mapped = mapSqsMessageToEnvelope({ Body: buildSnsBody(G3_CLOUD_EVENT) });

    expect(mapped.event_id).toBe(G3_CLOUD_EVENT.id);
    expect(mapped.event_type).toBe(G3_CLOUD_EVENT.type);
    expect(mapped.occurred_at).toBe(G3_CLOUD_EVENT.time);
    expect(mapped.data).toEqual(G3_CLOUD_EVENT.data);
    expect(mapped).not.toHaveProperty('specversion');
  });

  test('valida el message attribute event_type de SNS contra type', () => {
    const mapped = mapSqsMessageToEnvelope({
      Body: buildSnsBody(G3_CLOUD_EVENT, {
        event_type: { Type: 'String', Value: G3_CLOUD_EVENT.type },
      }),
    });
    expect(mapped.event_id).toBe(G3_CLOUD_EVENT.id);

    expect(() =>
      mapSqsMessageToEnvelope({
        Body: buildSnsBody(G3_CLOUD_EVENT, {
          event_type: { Type: 'String', Value: 'preventive_maintenance_required_event' },
        }),
      }),
    ).toThrow('no coincide');
  });
});

describe('Publicador SQS de DLQ', () => {
  const createPublisher = (send) =>
    createSqsDeadLetterPublisher({
      sqsClient: { send },
      dlqUrl: 'http://localhost:4566/000000000000/notifications_dlq',
      clock: { now: () => new Date('2026-10-28T15:00:00.000Z') },
    });

  test('conserva cuerpo y atributos originales y añade error_reason/receive_count', async () => {
    const send = jest.fn().mockResolvedValue({});
    const publisher = createPublisher(send);

    await publisher.publish({
      originalMessage: {
        MessageId: 'msg-1',
        Body: '{"event_id":"x"}',
        Attributes: { MessageGroupId: 'group-1' },
        MessageAttributes: {
          event_type: { DataType: 'String', StringValue: 'severe_incident_reported_event' },
        },
      },
      reason: 'INVALID_ENVELOPE',
      error: { code: 'INVALID_DATA', message: 'Sobre inválido' },
      context: { event_id: 'evt-1', receive_count: 2 },
    });

    const input = send.mock.calls[0][0].input;
    expect(input.QueueUrl).toContain('notifications_dlq');
    expect(input.MessageBody).toBe('{"event_id":"x"}');
    expect(input).not.toHaveProperty('MessageGroupId');
    expect(input).not.toHaveProperty('MessageDeduplicationId');
    expect(input.MessageAttributes.event_type.StringValue).toBe('severe_incident_reported_event');
    expect(input.MessageAttributes.error_reason.StringValue).toBe('INVALID_ENVELOPE');
    expect(input.MessageAttributes.receive_count).toEqual({
      DataType: 'Number',
      StringValue: '2',
    });
  });

  test('genera un cuerpo mínimo si el mensaje original no trae Body', async () => {
    const send = jest.fn().mockResolvedValue({});
    const publisher = createPublisher(send);

    await publisher.publish({ originalMessage: { MessageId: 'msg-3' }, reason: 'X' });

    const body = JSON.parse(send.mock.calls[0][0].input.MessageBody);
    expect(body).toMatchObject({ reason: 'X', failed_at: '2026-10-28T15:00:00.000Z' });
  });

  test('falla si no hay DLQ configurada', async () => {
    const publisher = createSqsDeadLetterPublisher({
      sqsClient: { send: jest.fn() },
      dlqUrl: null,
      clock: { now: () => new Date() },
    });

    await expect(publisher.publish({ originalMessage: {}, reason: 'X' })).rejects.toThrow(
      'SQS_DLQ_URL no configurado',
    );
  });
});
