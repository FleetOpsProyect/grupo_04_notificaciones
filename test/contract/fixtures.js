const { IGNORED_EVENT_TYPES } = require('../../src/application/handlers/ignored-events');

const BASE_ENVELOPE = Object.freeze({
  event_id: '11111111-1111-4111-8111-111111111111',
  version: 1,
  occurred_at: '2026-11-30T15:00:00.000Z',
  source: 'contract-suite',
  correlation_id: '22222222-2222-4222-8222-222222222222',
});

const createEnvelope = (event_type, data, overrides = {}) => ({
  ...BASE_ENVELOPE,
  event_type,
  data,
  ...overrides,
});

const without = (source, field) => {
  const copy = { ...source };
  delete copy[field];
  return copy;
};

const INCIDENT_DATA = {
  incident_id: 'INC-001',
  assignment_id: 'ASG-001',
  vehicle_id: 'VEH-001',
  driver_id: 'DRV-001',
  severity: 'severe',
  description: 'Choque en vía principal',
  reported_at: '2026-11-30T14:50:00.000Z',
};

const INTERRUPTED_ASSIGNMENT_DATA = {
  assignment_id: 'ASG-001',
  vehicle_id: 'VEH-001',
  driver_id: 'DRV-001',
  employee_id: 'EMP-001',
  employee_email: 'empleado@example.invalid',
  incident_id: 'INC-001',
  reassignment_result: 'MANUAL_REQUIRED',
  new_assignment_id: 'ASG-002',
};

const DOCUMENT_EXPIRING_DATA = {
  document_id: 'DOC-001',
  document_type: 'SOAT',
  owner_type: 'VEHICLE',
  owner_id: 'VEH-001',
  expiration_date: '2026-12-15',
  threshold_days: 30,
  days_remaining: 15,
};

const DOCUMENT_EXPIRED_DATA = {
  document_id: 'DOC-002',
  document_type: 'LICENCIA',
  owner_type: 'DRIVER',
  owner_id: 'DRV-001',
  expiration_date: '2026-11-01',
};

const MAINTENANCE_DATA = {
  maintenance_order_id: 'MAN-001',
  vehicle_id: 'VEH-001',
  current_mileage: 150000,
  threshold_km: 150000,
  trigger_reason: 'MILEAGE_EXCEEDED',
};

// data del ejemplo real de G3 (CloudEvents com.fleetops.mantenimiento.preventivo.requerido).
const PREVENTIVE_MAINTENANCE_DATA = {
  orden_id: '755ea1b0-9f2b-42df-94b1-c87a12345678',
  mantenimiento_id: '755ea1b0-9f2b-42df-94b1-c87a12345678',
  vehiculo_id: '01960000-0000-7000-8000-000000000001',
  tipo_mantenimiento: 'PREVENTIVO',
  motivo: 'KILOMETRAJE_SUPERADO',
  kilometraje_actual: 25400,
  umbral_km: 10000,
  dias_transcurridos: 195,
  timestamp: '2026-12-09T23:57:00Z',
};

const FUEL_DATA = {
  fuel_record_id: 'FUEL-001',
  assignment_id: 'ASG-001',
  vehicle_id: 'VEH-001',
  route_id: 'RUT-001',
  efficiency_km_per_gallon: 28.5,
  average_efficiency_km_per_gallon: 42.1,
  gallons_purchased: 10,
  total_cost: 165000,
  recorded_at: '2026-11-30T14:45:00-05:00',
};

const FUEL_DRIVER_DATA = {
  ...FUEL_DATA,
  driver_id: 'DRV-001',
  driver_email: 'conductor@example.invalid',
};

const VALID_EVENTS = [
  {
    event_type: 'severe_incident_reported_event',
    data: INCIDENT_DATA,
    expected: {
      type: 'INCIDENT',
      severity: 'CRITICAL',
      recipients: ['FLEET_ADMINISTRATOR', 'MAINTENANCE_TECHNICIAN'],
      subjectIncludes: ['[URGENTE]', 'Incidente grave'],
      messageIncludes: ['INC-001', 'ASG-001', 'DRV-001'],
    },
  },
  {
    event_type: 'minor_incident_reported_event',
    data: { ...INCIDENT_DATA, severity: 'minor' },
    expected: {
      type: 'INCIDENT',
      severity: 'WARNING',
      recipients: ['FLEET_ADMINISTRATOR'],
      subjectIncludes: ['Incidente leve'],
      messageIncludes: ['INC-001'],
    },
  },
  {
    event_type: 'interrupted_assignment_event',
    data: INTERRUPTED_ASSIGNMENT_DATA,
    expected: {
      type: 'ASSIGNMENT',
      severity: 'WARNING',
      recipients: ['EMPLOYEE'],
      messageIncludes: ['ASG-001', 'INC-001', 'ASG-002'],
    },
  },
  {
    event_type: 'document_expiring_soon_event',
    data: DOCUMENT_EXPIRING_DATA,
    expected: {
      type: 'DOCUMENT',
      severity: 'WARNING',
      recipients: ['FLEET_ADMINISTRATOR'],
      subjectIncludes: ['SOAT', 'VEH-001'],
      messageIncludes: ['DOC-001', '2026-12-15', '15'],
    },
  },
  {
    event_type: 'document_expired_event',
    data: DOCUMENT_EXPIRED_DATA,
    expected: {
      type: 'DOCUMENT',
      severity: 'CRITICAL',
      recipients: ['FLEET_ADMINISTRATOR', 'DRIVER'],
      subjectIncludes: ['VENCIDO', 'LICENCIA'],
      messageIncludes: ['DOC-002', '2026-11-01'],
    },
  },
  {
    event_type: 'preventive_maintenance_required_event',
    data: MAINTENANCE_DATA,
    expected: {
      type: 'MAINTENANCE',
      severity: 'WARNING',
      recipients: ['FLEET_ADMINISTRATOR', 'MAINTENANCE_TECHNICIAN'],
      messageIncludes: ['MAN-001', '150.000'],
    },
  },
  {
    event_type: 'com.fleetops.mantenimiento.preventivo.requerido',
    data: PREVENTIVE_MAINTENANCE_DATA,
    expected: {
      type: 'MAINTENANCE',
      severity: 'WARNING',
      recipients: ['FLEET_ADMINISTRATOR', 'MAINTENANCE_TECHNICIAN'],
      messageIncludes: ['755ea1b0-9f2b-42df-94b1-c87a12345678', '25.400', 'Kilometraje superado'],
    },
  },
  {
    event_type: 'fuel_anomaly_detected_event',
    data: FUEL_DATA,
    expected: {
      type: 'FUEL',
      severity: 'WARNING',
      recipients: ['FLEET_ADMINISTRATOR'],
      subjectIncludes: ['VEH-001'],
      messageIncludes: ['FUEL-001', '28,50', '42,10', '165.000,00'],
    },
  },
  {
    event_type: 'ConsumoAnomaloDetectadoEvent',
    data: {
      ...FUEL_DATA,
      combustible_id: 'FUEL-LEGACY',
      vehiculo_id: 'VEH-LEGACY',
      rendimiento: 30,
      odometer_km: 50300,
      full_tank: true,
      anomalous_consumption: true,
    },
    expected: {
      type: 'FUEL',
      severity: 'WARNING',
      recipients: ['FLEET_ADMINISTRATOR'],
      sourceEventType: 'ConsumoAnomaloDetectadoEvent',
      subjectIncludes: ['VEH-001'],
      messageIncludes: ['FUEL-001'],
    },
  },
];

VALID_EVENTS.push({
  event_type: 'fuel_anomaly_detected_event',
  data: FUEL_DRIVER_DATA,
  expected: {
    type: 'FUEL',
    severity: 'WARNING',
    recipients: ['FLEET_ADMINISTRATOR', 'DRIVER'],
    subjectIncludes: ['VEH-001'],
    messageIncludes: ['FUEL-001'],
  },
});

VALID_EVENTS.push({
  event_type: 'document_expired_event',
  data: { ...DOCUMENT_EXPIRED_DATA, threshold_days: 'ignorado', days_remaining: -99 },
  expected: {
    type: 'DOCUMENT',
    severity: 'CRITICAL',
    recipients: ['FLEET_ADMINISTRATOR', 'DRIVER'],
    subjectIncludes: ['VENCIDO'],
    messageIncludes: ['DOC-002'],
  },
});

const INVALID_EVENTS = [];

const incidentRequired = [
  'incident_id',
  'assignment_id',
  'vehicle_id',
  'driver_id',
  'severity',
  'description',
  'reported_at',
];
for (const field of incidentRequired) {
  INVALID_EVENTS.push({
    name: `incidente grave sin ${field}`,
    event_type: 'severe_incident_reported_event',
    data: without(INCIDENT_DATA, field),
  });
}
INVALID_EVENTS.push({
  name: 'incidente grave con severity inconsistente',
  event_type: 'severe_incident_reported_event',
  data: { ...INCIDENT_DATA, severity: 'minor' },
});
INVALID_EVENTS.push({
  name: 'incidente con reported_at inválido',
  event_type: 'severe_incident_reported_event',
  data: { ...INCIDENT_DATA, reported_at: 'no-es-fecha' },
});

const assignmentRequired = [
  'assignment_id',
  'vehicle_id',
  'driver_id',
  'employee_id',
  'employee_email',
  'incident_id',
  'reassignment_result',
];
for (const field of assignmentRequired) {
  INVALID_EVENTS.push({
    name: `asignación interrumpida sin ${field}`,
    event_type: 'interrupted_assignment_event',
    data: without(INTERRUPTED_ASSIGNMENT_DATA, field),
  });
}
INVALID_EVENTS.push({
  name: 'asignación interrumpida con employee_email inválido',
  event_type: 'interrupted_assignment_event',
  data: { ...INTERRUPTED_ASSIGNMENT_DATA, employee_email: 'no-email' },
});
INVALID_EVENTS.push({
  name: 'asignación interrumpida con employee_email de más de 254 caracteres',
  event_type: 'interrupted_assignment_event',
  data: { ...INTERRUPTED_ASSIGNMENT_DATA, employee_email: `${'a'.repeat(250)}@example.invalid` },
});
INVALID_EVENTS.push({
  name: 'asignación interrumpida con reassignment_result inválido',
  event_type: 'interrupted_assignment_event',
  data: { ...INTERRUPTED_ASSIGNMENT_DATA, reassignment_result: 'OTRO' },
});

const expiringRequired = [
  'document_id',
  'document_type',
  'owner_type',
  'owner_id',
  'expiration_date',
  'threshold_days',
  'days_remaining',
];
for (const field of expiringRequired) {
  INVALID_EVENTS.push({
    name: `documento por vencer sin ${field}`,
    event_type: 'document_expiring_soon_event',
    data: without(DOCUMENT_EXPIRING_DATA, field),
  });
}
INVALID_EVENTS.push({
  name: 'documento por vencer con days_remaining negativo',
  event_type: 'document_expiring_soon_event',
  data: { ...DOCUMENT_EXPIRING_DATA, days_remaining: -1 },
});
INVALID_EVENTS.push({
  name: 'documento por vencer con threshold_days no entero',
  event_type: 'document_expiring_soon_event',
  data: { ...DOCUMENT_EXPIRING_DATA, threshold_days: 1.5 },
});
for (const expirationDate of ['no-es-fecha', '12/15/2026', '2026-02-30', '2026-13-01']) {
  INVALID_EVENTS.push({
    name: `documento por vencer con expiration_date no ISO (${expirationDate})`,
    event_type: 'document_expiring_soon_event',
    data: { ...DOCUMENT_EXPIRING_DATA, expiration_date: expirationDate },
  });
}
INVALID_EVENTS.push({
  name: 'documento por vencer con expiration_date sin zona horaria',
  event_type: 'document_expiring_soon_event',
  data: { ...DOCUMENT_EXPIRING_DATA, expiration_date: '2026-12-15T00:00:00' },
});

const expiredRequired = [
  'document_id',
  'document_type',
  'owner_type',
  'owner_id',
  'expiration_date',
];
for (const field of expiredRequired) {
  INVALID_EVENTS.push({
    name: `documento vencido sin ${field}`,
    event_type: 'document_expired_event',
    data: without(DOCUMENT_EXPIRED_DATA, field),
  });
}
for (const expirationDate of ['no-es-fecha', '12/15/2026', '2026-02-30', '2026-13-01']) {
  INVALID_EVENTS.push({
    name: `documento vencido con expiration_date no ISO (${expirationDate})`,
    event_type: 'document_expired_event',
    data: { ...DOCUMENT_EXPIRED_DATA, expiration_date: expirationDate },
  });
}
INVALID_EVENTS.push({
  name: 'documento vencido con expiration_date sin zona horaria',
  event_type: 'document_expired_event',
  data: { ...DOCUMENT_EXPIRED_DATA, expiration_date: '2026-12-15T00:00:00' },
});

const maintenanceRequired = [
  'maintenance_order_id',
  'vehicle_id',
  'current_mileage',
  'threshold_km',
  'trigger_reason',
];
for (const field of maintenanceRequired) {
  INVALID_EVENTS.push({
    name: `mantenimiento sin ${field}`,
    event_type: 'preventive_maintenance_required_event',
    data: without(MAINTENANCE_DATA, field),
  });
}
INVALID_EVENTS.push({
  name: 'mantenimiento con current_mileage negativo',
  event_type: 'preventive_maintenance_required_event',
  data: { ...MAINTENANCE_DATA, current_mileage: -1 },
});

const preventiveMaintenanceRequired = ['vehiculo_id', 'motivo', 'kilometraje_actual', 'umbral_km'];
for (const field of preventiveMaintenanceRequired) {
  INVALID_EVENTS.push({
    name: `mantenimiento de G3 sin ${field}`,
    event_type: 'com.fleetops.mantenimiento.preventivo.requerido',
    data: without(PREVENTIVE_MAINTENANCE_DATA, field),
  });
}
INVALID_EVENTS.push({
  name: 'mantenimiento de G3 sin orden_id ni mantenimiento_id',
  event_type: 'com.fleetops.mantenimiento.preventivo.requerido',
  data: without(without(PREVENTIVE_MAINTENANCE_DATA, 'orden_id'), 'mantenimiento_id'),
});
INVALID_EVENTS.push({
  name: 'mantenimiento de G3 con kilometraje_actual negativo',
  event_type: 'com.fleetops.mantenimiento.preventivo.requerido',
  data: { ...PREVENTIVE_MAINTENANCE_DATA, kilometraje_actual: -1 },
});

const fuelRequired = [
  'fuel_record_id',
  'assignment_id',
  'vehicle_id',
  'route_id',
  'efficiency_km_per_gallon',
  'average_efficiency_km_per_gallon',
  'gallons_purchased',
  'total_cost',
  'recorded_at',
];
for (const field of fuelRequired) {
  INVALID_EVENTS.push({
    name: `combustible sin ${field}`,
    event_type: 'fuel_anomaly_detected_event',
    data: without(FUEL_DATA, field),
  });
}
for (const recordedAt of [
  'no-es-fecha',
  '12/15/2026',
  '2026-02-30T00:00:00Z',
  '2026-13-01T00:00:00Z',
  '2026-12-15T25:00:00Z',
  '2026-12-15T00:00:00',
]) {
  INVALID_EVENTS.push({
    name: `combustible con recorded_at no ISO (${recordedAt})`,
    event_type: 'fuel_anomaly_detected_event',
    data: { ...FUEL_DATA, recorded_at: recordedAt },
  });
}
INVALID_EVENTS.push({
  name: 'combustible con total_cost inválido',
  event_type: 'fuel_anomaly_detected_event',
  data: { ...FUEL_DATA, total_cost: 'no-es-numero' },
});

const INVALID_NUMERIC_VALUES = [null, '', '  ', false, true];
const REQUIRED_NUMERIC_FIELDS = [
  {
    event_type: 'document_expiring_soon_event',
    data: DOCUMENT_EXPIRING_DATA,
    field: 'threshold_days',
  },
  {
    event_type: 'document_expiring_soon_event',
    data: DOCUMENT_EXPIRING_DATA,
    field: 'days_remaining',
  },
  {
    event_type: 'fuel_anomaly_detected_event',
    data: FUEL_DATA,
    field: 'efficiency_km_per_gallon',
  },
  {
    event_type: 'fuel_anomaly_detected_event',
    data: FUEL_DATA,
    field: 'average_efficiency_km_per_gallon',
  },
  { event_type: 'fuel_anomaly_detected_event', data: FUEL_DATA, field: 'gallons_purchased' },
  { event_type: 'fuel_anomaly_detected_event', data: FUEL_DATA, field: 'total_cost' },
];
for (const { event_type, data, field } of REQUIRED_NUMERIC_FIELDS) {
  for (const value of INVALID_NUMERIC_VALUES) {
    INVALID_EVENTS.push({
      name: `${event_type} con ${field}=${JSON.stringify(value)}`,
      event_type,
      data: { ...data, [field]: value },
    });
  }
}
INVALID_EVENTS.push({
  name: 'combustible solo con alias en español no sustituye los obligatorios ingleses',
  event_type: 'ConsumoAnomaloDetectadoEvent',
  data: {
    combustible_id: 'FUEL-LEGACY',
    asignacion_id: 'ASG-LEGACY',
    vehiculo_id: 'VEH-LEGACY',
    ruta_id: 'RUT-LEGACY',
    rendimiento: 28.5,
    rendimiento_promedio: 42.1,
    galones_comprados: 10,
    costo_total: 165000,
    fecha_registro: '2026-11-30T14:45:00-05:00',
  },
});

const IGNORED_EVENTS = IGNORED_EVENT_TYPES.map((event_type) => ({
  event_type,
  data: {
    assignment_id: 'ASG-001',
    vehicle_id: 'VEH-001',
    document_id: 'DOC-001',
  },
}));

module.exports = {
  BASE_ENVELOPE,
  createEnvelope,
  VALID_EVENTS,
  INVALID_EVENTS,
  IGNORED_EVENTS,
};
