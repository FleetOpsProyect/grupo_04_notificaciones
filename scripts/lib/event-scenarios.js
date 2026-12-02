const { randomUUID } = require('node:crypto');

const DRIVER_ID = 'seed-driver-001';
const DRIVER_EMAIL = 'seed-driver-001@example.invalid';

const addDays = (iso, days) => new Date(Date.parse(iso) + days * 24 * 60 * 60 * 1000).toISOString();

const buildScenarios = ({
  eventId,
  correlationId = randomUUID(),
  ahora = new Date().toISOString(),
  source = 'local-smoke',
} = {}) => {
  // Si se pasa eventId, todos los escenarios comparten el id (util para publicar uno solo).
  // Sin eventId cada escenario recibe un event_id propio para evitar colisiones de dedupe.
  const nextEventId = () => eventId ?? randomUUID();

  const envelopeFor = (eventType, data, id) => ({
    event_id: id,
    event_type: eventType,
    version: 1,
    occurred_at: ahora,
    source,
    correlation_id: correlationId,
    data,
  });

  const build = (eventType, dataBuilder) => {
    const id = nextEventId();
    return { envelope: envelopeFor(eventType, dataBuilder(id), id) };
  };

  return {
    incident: build('severe_incident_reported_event', (id) => ({
      incident_id: `inc-severe-${id}`,
      assignment_id: `asg-severe-${id}`,
      vehicle_id: 'veh-simulation-001',
      driver_id: DRIVER_ID,
      severity: 'severe',
      description: 'Falla del sistema de frenos durante la ruta',
      reported_at: ahora,
    })),
    'minor-incident': build('minor_incident_reported_event', (id) => ({
      incident_id: `inc-minor-${id}`,
      assignment_id: `asg-minor-${id}`,
      vehicle_id: 'veh-simulation-002',
      driver_id: DRIVER_ID,
      severity: 'minor',
      description: 'Llanta pinchada sin riesgo para el conductor',
      reported_at: ahora,
    })),
    assignment: build('interrupted_assignment_event', (id) => ({
      assignment_id: `asg-${id}`,
      vehicle_id: 'veh-simulation-001',
      driver_id: DRIVER_ID,
      employee_id: DRIVER_ID,
      employee_email: DRIVER_EMAIL,
      incident_id: `inc-${id}`,
      reassignment_result: 'MANUAL_REQUIRED',
    })),
    'document-expiring-driver': build('document_expiring_soon_event', (id) => ({
      document_id: `doc-driver-${id}`,
      document_type: 'DRIVER_LICENSE',
      owner_type: 'DRIVER',
      owner_id: DRIVER_ID,
      driver_id: DRIVER_ID,
      driver_email: DRIVER_EMAIL,
      expiration_date: addDays(ahora, 5),
      threshold_days: 30,
      days_remaining: 5,
    })),
    'document-expired-vehicle': build('document_expired_event', (id) => ({
      document_id: `doc-vehicle-${id}`,
      document_type: 'SOAT',
      owner_type: 'VEHICLE',
      owner_id: 'veh-simulation-002',
      expiration_date: addDays(ahora, -10),
    })),
    maintenance: build('preventive_maintenance_required_event', (id) => ({
      maintenance_order_id: `maint-${id}`,
      vehicle_id: 'veh-simulation-001',
      current_mileage: 150000,
      threshold_km: 150000,
      trigger_reason: 'MILEAGE_EXCEEDED',
    })),
    fuel: build('fuel_anomaly_detected_event', (id) => ({
      fuel_record_id: `fuel-${id}`,
      assignment_id: `asg-fuel-${id}`,
      vehicle_id: 'veh-simulation-001',
      driver_id: DRIVER_ID,
      driver_email: DRIVER_EMAIL,
      route_id: `route-${id}`,
      efficiency_km_per_gallon: 28.5,
      average_efficiency_km_per_gallon: 42.1,
      gallons_purchased: 10,
      total_cost: 165000,
      recorded_at: ahora,
    })),
    'invalid-envelope': {
      raw: '{"event_id":"no-es-uuid","event_type":"severe_incident_reported_event"}',
    },
    'invalid-data': build('severe_incident_reported_event', (id) => ({
      incident_id: `inc-invalid-${id}`,
    })),
  };
};

module.exports = { buildScenarios, DRIVER_ID, DRIVER_EMAIL };
