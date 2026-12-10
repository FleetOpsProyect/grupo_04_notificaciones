const { z } = require('zod');
const { Type, Severity, RecipientRole } = require('../../domain/enums');
const { normalizeRecipientEmail } = require('../../domain/value-objects/recipient-email');
const { createNotificationPlan } = require('../shared/notification-plan');
const { buildFuelAnomalyTemplate } = require('../templates/fuel-anomaly.template');
const { parseEventData } = require('./event-data');
const {
  identifier,
  optionalIdentifier,
  optionalIsoDate,
  isoDateStrict,
  optionalEmailText,
  requiredNumber,
} = require('./event-fields');

const ALIAS_EVENT_TYPES = Object.freeze([
  'fuel_anomaly_detected_event',
  'ConsumoAnomaloDetectadoEvent',
]);

const fuelAnomalySchema = z
  .object({
    fuel_record_id: identifier,
    combustible_id: optionalIdentifier,
    assignment_id: identifier,
    asignacion_id: optionalIdentifier,
    vehicle_id: identifier,
    vehiculo_id: optionalIdentifier,
    driver_id: optionalIdentifier,
    driver_email: optionalEmailText,
    route_id: identifier,
    ruta_id: optionalIdentifier,
    efficiency_km_per_gallon: requiredNumber,
    rendimiento: z.coerce.number().optional(),
    average_efficiency_km_per_gallon: requiredNumber,
    rendimiento_promedio: z.coerce.number().optional(),
    gallons_purchased: requiredNumber,
    galones_comprados: z.coerce.number().optional(),
    total_cost: requiredNumber,
    costo_total: z.coerce.number().optional(),
    recorded_at: isoDateStrict('recorded_at debe ser ISO 8601'),
    fecha_registro: optionalIsoDate('fecha_registro debe ser ISO 8601'),
    odometer_km: z.unknown().optional(),
    full_tank: z.unknown().optional(),
    anomalous_consumption: z.unknown().optional(),
  })
  .passthrough();

const references = (envelope) => {
  const data = parseEventData(fuelAnomalySchema, envelope.data, envelope.event_type);
  return { vehicle_id: data.vehicle_id };
};

const buildPlan = (envelope, context = {}) => {
  const data = parseEventData(fuelAnomalySchema, envelope.data, envelope.event_type);
  const fuelRecordId = data.fuel_record_id;
  const template = buildFuelAnomalyTemplate({
    fuelRecordId,
    vehicleId: data.vehicle_id,
    vehicle: context.display?.vehicle ?? null,
    efficiency: data.efficiency_km_per_gallon,
    averageEfficiency: data.average_efficiency_km_per_gallon,
    totalCost: data.total_cost,
  });
  const notifications = [
    {
      recipient_role: RecipientRole.FLEET_ADMINISTRATOR,
      recipient_email: null,
      subject: template.subject,
      message: template.message,
      reference_id: fuelRecordId,
    },
  ];
  const warnings = [];
  let recipientContacts = null;

  if (data.driver_id) {
    const driverEmail = data.driver_email ? normalizeRecipientEmail(data.driver_email) : null;
    notifications.push({
      recipient_role: RecipientRole.DRIVER,
      recipient_user_id: data.driver_id,
      recipient_email: driverEmail,
      subject: template.subject,
      message: template.message,
      reference_id: fuelRecordId,
    });
    if (driverEmail) {
      recipientContacts = {
        driver_id: data.driver_id,
        email: driverEmail,
        source: 'EVENT',
        event_type: envelope.event_type,
      };
    }
  } else {
    warnings.push('fuel_without_driver_id');
  }

  return createNotificationPlan({
    alert: {
      source_event_type: envelope.event_type,
      event_id: envelope.event_id,
      type: Type.FUEL,
      severity: Severity.WARNING,
      reference_id: fuelRecordId,
    },
    notifications,
    recipientContacts,
    warnings,
  });
};

const fuelAnomalyHandler = {
  eventType: ALIAS_EVENT_TYPES[0],
  buildPlan,
  references,
};

const consumoAnomaloHandler = {
  eventType: ALIAS_EVENT_TYPES[1],
  buildPlan,
  references,
};

module.exports = {
  fuelAnomalyHandler,
  consumoAnomaloHandler,
  ALIAS_EVENT_TYPES,
  fuelAnomalySchema,
};
