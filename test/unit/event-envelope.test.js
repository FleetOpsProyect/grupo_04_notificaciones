const { randomUUID } = require('node:crypto');
const { parseEventEnvelope } = require('../../src/adapters/in/shared/event-envelope');
const { InvalidDataError } = require('../../src/domain/errors');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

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

const INTERNAL_KEYS = [
  'correlation_id',
  'data',
  'event_id',
  'event_type',
  'occurred_at',
  'source',
  'version',
];

const buildCloudEvent = (overrides = {}) => ({
  ...G3_CLOUD_EVENT,
  data: { ...G3_CLOUD_EVENT.data },
  ...overrides,
});

const buildCloudEventWithout = (field) => {
  const event = buildCloudEvent();
  delete event[field];
  return event;
};

const parse = (event, options) => parseEventEnvelope(Buffer.from(JSON.stringify(event)), options);

const parseError = (event, options) => {
  try {
    parse(event, options);
  } catch (error) {
    return error;
  }
  throw new Error('Se esperaba un InvalidDataError');
};

describe('sobre CloudEvents 1.0', () => {
  test('normaliza el ejemplo de G3 al sobre interno', () => {
    const envelope = parse(G3_CLOUD_EVENT);

    expect(envelope).toEqual({
      event_id: 'evt-mpr-9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      event_type: 'com.fleetops.mantenimiento.preventivo.requerido',
      version: '1.0',
      occurred_at: '2026-12-09T23:57:00Z',
      source: '/servicios/ms-mantenimiento',
      correlation_id: expect.stringMatching(UUID_PATTERN),
      data: G3_CLOUD_EVENT.data,
    });
  });

  test('devuelve solo las claves del sobre interno', () => {
    const envelope = parse(buildCloudEvent({ traceparent: '00-abc-01' }));

    expect(Object.keys(envelope).sort()).toEqual(INTERNAL_KEYS);
    for (const key of ['specversion', 'datacontenttype', 'id', 'type', 'time', 'traceparent']) {
      expect(envelope).not.toHaveProperty(key);
    }
  });

  test('usa la extensión correlationid cuando viene', () => {
    const envelope = parse(buildCloudEvent({ correlationid: 'corr-g3-1' }));

    expect(envelope.correlation_id).toBe('corr-g3-1');
    expect(envelope).not.toHaveProperty('correlationid');
  });

  test('usa correlation_id cuando no viene correlationid', () => {
    expect(parse(buildCloudEvent({ correlation_id: 'corr-g3-2' })).correlation_id).toBe(
      'corr-g3-2',
    );
  });

  test.each([
    ['sin id', buildCloudEventWithout('id'), 'id'],
    ['sin type', buildCloudEventWithout('type'), 'type'],
    ['sin time', buildCloudEventWithout('time'), 'time'],
    ['con time que no es ISO 8601', buildCloudEvent({ time: 'no-es-una-fecha' }), 'time'],
    ['con specversion 0.3', buildCloudEvent({ specversion: '0.3' }), 'specversion'],
    [
      'con datacontenttype text/plain',
      buildCloudEvent({ datacontenttype: 'text/plain' }),
      'datacontenttype',
    ],
    ['sin data', buildCloudEventWithout('data'), 'data'],
    ['con data que no es objeto', buildCloudEvent({ data: 'texto' }), 'data'],
    ['con data null', buildCloudEvent({ data: null }), 'data'],
    ['con id que contiene /', buildCloudEvent({ id: 'evt/mpr/1' }), 'id'],
    ['con id ".."', buildCloudEvent({ id: '..' }), 'id'],
    ['con id "."', buildCloudEvent({ id: '.' }), 'id'],
    ['con id reservado __x__', buildCloudEvent({ id: '__x__' }), 'id'],
    ['con id de 129 caracteres', buildCloudEvent({ id: 'a'.repeat(129) }), 'id'],
  ])('rechaza un CloudEvent %s', (_label, event, campo) => {
    const error = parseError(event);

    expect(error).toBeInstanceOf(InvalidDataError);
    expect(error.message).toBe('Sobre de evento inválido');
    expect(error.errors).toEqual(expect.arrayContaining([expect.objectContaining({ campo })]));
  });

  test('acepta un id UUID y extensiones desconocidas', () => {
    const id = randomUUID();
    const envelope = parse(
      buildCloudEvent({
        id,
        traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      }),
    );

    expect(envelope.event_id).toBe(id);
  });

  test('acepta un id de 128 caracteres', () => {
    const id = 'a'.repeat(128);

    expect(parse(buildCloudEvent({ id })).event_id).toBe(id);
  });

  test('acepta datacontenttype ausente o application/json con parámetros', () => {
    expect(() => parse(buildCloudEventWithout('datacontenttype'))).not.toThrow();
    expect(() =>
      parse(buildCloudEvent({ datacontenttype: 'Application/JSON; charset=utf-8' })),
    ).not.toThrow();
  });

  test('compara el message attribute event_type contra type', () => {
    const error = parseError(G3_CLOUD_EVENT, {
      attributeEventType: 'preventive_maintenance_required_event',
    });

    expect(error).toBeInstanceOf(InvalidDataError);
    expect(error.errors).toEqual([{ campo: 'event_type', codigo: 'MISMATCH' }]);
    expect(parse(G3_CLOUD_EVENT, { attributeEventType: G3_CLOUD_EVENT.type }).event_type).toBe(
      G3_CLOUD_EVENT.type,
    );
  });

  test('aplica la allowlist de source sin distinguir mayúsculas', () => {
    expect(parse(G3_CLOUD_EVENT, { sourceAllowlist: ['/SERVICIOS/MS-MANTENIMIENTO'] }).source).toBe(
      '/servicios/ms-mantenimiento',
    );

    const error = parseError(G3_CLOUD_EVENT, { sourceAllowlist: ['otro'] });
    expect(error).toBeInstanceOf(InvalidDataError);
    expect(error.errors).toEqual([{ campo: 'source', codigo: 'SOURCE_NOT_ALLOWED' }]);
  });
});

describe('sobre actual (regresión)', () => {
  const legacyEnvelope = Object.freeze({
    event_id: '11111111-1111-4111-8111-111111111111',
    event_type: 'severe_incident_reported_event',
    version: 1,
    occurred_at: '2026-10-28T10:00:00-05:00',
    source: 'incident-service',
    correlation_id: '22222222-2222-4222-8222-222222222222',
    data: { incident_id: 'INC-1' },
  });

  test('un sobre válido devuelve lo mismo que antes', () => {
    const envelope = parse({ ...legacyEnvelope, desconocido: 'ignorado' });

    expect(envelope).toEqual(legacyEnvelope);
    expect(envelope).not.toHaveProperty('desconocido');
  });

  test('sigue generando correlation_id cuando falta', () => {
    const envelope = parse({ ...legacyEnvelope, correlation_id: undefined });

    expect(envelope.correlation_id).toMatch(UUID_PATTERN);
  });

  test('sin specversion sigue exigiendo event_id UUID', () => {
    const error = parseError({ ...legacyEnvelope, event_id: G3_CLOUD_EVENT.id });

    expect(error).toBeInstanceOf(InvalidDataError);
    expect(error.errors).toEqual([expect.objectContaining({ campo: 'event_id' })]);
  });

  test('un CloudEvent sin specversion se valida como sobre actual', () => {
    const error = parseError(buildCloudEventWithout('specversion'));

    expect(error).toBeInstanceOf(InvalidDataError);
    expect(error.errors).toEqual(
      expect.arrayContaining([
        { campo: 'event_id', codigo: 'invalid_type' },
        { campo: 'event_type', codigo: 'invalid_type' },
        { campo: 'occurred_at', codigo: 'invalid_type' },
      ]),
    );
  });
});
