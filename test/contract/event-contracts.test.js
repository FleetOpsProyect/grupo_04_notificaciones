const {
  createEventHandlerRegistry,
} = require('../../src/application/handlers/event-handler.registry');
const { InvalidDataError } = require('../../src/domain/errors');
const { createTestContext } = require('../helpers/test-context');
const { createEnvelope, VALID_EVENTS, INVALID_EVENTS, IGNORED_EVENTS } = require('./fixtures');

const registry = createEventHandlerRegistry();

const resolveHandler = (eventType) => {
  const handler = registry.resolve(eventType);
  if (!handler) {
    throw new Error(`No existe handler para ${eventType}`);
  }
  return handler;
};

describe('contratos de eventos con aviso', () => {
  test.each(VALID_EVENTS)('$event_type produce el plan esperado', (fixture) => {
    const handler = resolveHandler(fixture.event_type);
    const plan = handler.buildPlan(createEnvelope(fixture.event_type, fixture.data));
    const { expected } = fixture;

    expect(plan.alert).toMatchObject({
      source_event_type: expected.sourceEventType ?? fixture.event_type,
      type: expected.type,
      severity: expected.severity,
    });
    expect(plan.notifications.map((item) => item.recipient_role)).toEqual(expected.recipients);
    for (const subjectFragment of expected.subjectIncludes ?? []) {
      expect(plan.notifications[0].subject).toContain(subjectFragment);
    }
    for (const messageFragment of expected.messageIncludes ?? []) {
      expect(plan.notifications[0].message).toContain(messageFragment);
    }
  });
});

describe('contratos de eventos inválidos', () => {
  test.each(INVALID_EVENTS)('$name lanza InvalidDataError', (fixture) => {
    const handler = resolveHandler(fixture.event_type);
    expect(() => handler.buildPlan(createEnvelope(fixture.event_type, fixture.data))).toThrow(
      InvalidDataError,
    );
  });
});

describe('eventos ignorados', () => {
  test.each(IGNORED_EVENTS)('$event_type se descarta con IGNORED', async (fixture) => {
    const context = createTestContext();
    const result = await context.useCases.processDomainEvent(
      createEnvelope(fixture.event_type, fixture.data),
    );
    expect(result).toMatchObject({ status: 'ignored', reason: 'unsupported_event_type' });
  });
});

describe('alias de combustible', () => {
  test('ConsumoAnomaloDetectadoEvent sigue registrado como transición', () => {
    expect(registry.resolve('ConsumoAnomaloDetectadoEvent')).toBeTruthy();
    expect(registry.resolve('fuel_anomaly_detected_event')).toBeTruthy();
  });

  test('los alias de campos en español junto al payload v8 no provocan error', () => {
    const handler = resolveHandler('ConsumoAnomaloDetectadoEvent');
    const plan = handler.buildPlan(
      createEnvelope('ConsumoAnomaloDetectadoEvent', {
        fuel_record_id: 'FUEL-001',
        assignment_id: 'ASG-001',
        vehicle_id: 'VEH-001',
        route_id: 'RUT-001',
        efficiency_km_per_gallon: 28.5,
        average_efficiency_km_per_gallon: 42.1,
        gallons_purchased: 10,
        total_cost: 165000,
        recorded_at: '2026-11-30T14:45:00-05:00',
        combustible_id: 'FUEL-ALIAS',
        rendimiento: 30,
        odometer_km: 50300,
        full_tank: true,
        anomalous_consumption: true,
      }),
    );
    expect(plan.alert.source_event_type).toBe('ConsumoAnomaloDetectadoEvent');
    expect(plan.alert.reference_id).toBe('FUEL-001');
  });
});
