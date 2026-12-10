const { z } = require('zod');
const { Type, Severity, RecipientRole } = require('../../domain/enums');
const { createNotificationPlan } = require('../shared/notification-plan');
const { buildMaintenanceRequiredTemplate } = require('../templates/maintenance-required.template');
const { parseEventData } = require('./event-data');
const {
  identifier,
  optionalIdentifier,
  shortText,
  optionalShortText,
  optionalIsoDate,
} = require('./event-fields');

const LEGACY_EVENT_TYPE = 'preventive_maintenance_required_event';
const CLOUD_EVENT_TYPE = 'com.fleetops.mantenimiento.preventivo.requerido';

const maintenanceSchema = z
  .object({
    maintenance_order_id: identifier,
    vehicle_id: identifier,
    current_mileage: z.coerce.number().int().nonnegative(),
    threshold_km: z.coerce.number().int().positive(),
    trigger_reason: z.string().trim().min(1).max(100),
  })
  .passthrough();

const preventiveMaintenanceSchema = z
  .object({
    orden_id: optionalIdentifier,
    mantenimiento_id: optionalIdentifier,
    vehiculo_id: identifier,
    motivo: shortText,
    kilometraje_actual: z.coerce.number().int().nonnegative(),
    umbral_km: z.coerce.number().int().positive(),
    dias_transcurridos: z.coerce.number().int().nonnegative().optional(),
    tipo_mantenimiento: optionalShortText,
    timestamp: optionalIsoDate('timestamp debe ser ISO 8601'),
  })
  .passthrough()
  .refine((data) => Boolean(data.orden_id ?? data.mantenimiento_id), {
    message: 'orden_id o mantenimiento_id es obligatorio',
    path: ['orden_id'],
  });

const TRIGGER_REASON_LABELS = Object.freeze({
  MILEAGE_EXCEEDED: 'Kilometraje excedido',
  KILOMETRAJE_SUPERADO: 'Kilometraje superado',
});

const describeTriggerReason = (triggerReason) =>
  TRIGGER_REASON_LABELS[triggerReason] ?? triggerReason;

const readLegacyMaintenance = (data) => ({
  orderId: data.maintenance_order_id,
  vehicleId: data.vehicle_id,
  currentMileage: data.current_mileage,
  thresholdKm: data.threshold_km,
  triggerReason: data.trigger_reason,
  daysElapsed: null,
});

const readPreventiveMaintenance = (data) => ({
  orderId: data.orden_id ?? data.mantenimiento_id,
  vehicleId: data.vehiculo_id,
  currentMileage: data.kilometraje_actual,
  thresholdKm: data.umbral_km,
  triggerReason: data.motivo,
  daysElapsed: data.dias_transcurridos ?? null,
});

// Cada tipo valida con su propio esquema: el formato de G3 (CloudEvents) usa campos en español.
const readMaintenance = (envelope) => {
  const [schema, read] =
    envelope.event_type === CLOUD_EVENT_TYPE
      ? [preventiveMaintenanceSchema, readPreventiveMaintenance]
      : [maintenanceSchema, readLegacyMaintenance];
  return read(parseEventData(schema, envelope.data, envelope.event_type));
};

const references = (envelope) => ({ vehicle_id: readMaintenance(envelope).vehicleId });

const buildPlan = (envelope, context = {}) => {
  const maintenance = readMaintenance(envelope);
  const template = buildMaintenanceRequiredTemplate({
    currentMileage: maintenance.currentMileage,
    thresholdKm: maintenance.thresholdKm,
    triggerReason: describeTriggerReason(maintenance.triggerReason),
    vehicleId: maintenance.vehicleId,
    vehicle: context.display?.vehicle ?? null,
    maintenanceOrderId: maintenance.orderId,
    daysElapsed: maintenance.daysElapsed,
  });
  return createNotificationPlan({
    alert: {
      source_event_type: envelope.event_type,
      event_id: envelope.event_id,
      type: Type.MAINTENANCE,
      severity: Severity.WARNING,
      reference_id: maintenance.orderId,
    },
    notifications: [RecipientRole.FLEET_ADMINISTRATOR, RecipientRole.MAINTENANCE_TECHNICIAN].map(
      (role) => ({
        recipient_role: role,
        recipient_email: null,
        subject: template.subject,
        message: template.message,
        reference_id: maintenance.orderId,
      }),
    ),
  });
};

const maintenanceRequiredHandler = { eventType: LEGACY_EVENT_TYPE, buildPlan, references };

const preventiveMaintenanceCloudEventHandler = {
  eventType: CLOUD_EVENT_TYPE,
  buildPlan,
  references,
};

module.exports = {
  // Compatibilidad: el módulo sigue siendo el handler del formato anterior.
  ...maintenanceRequiredHandler,
  maintenanceRequiredHandler,
  preventiveMaintenanceCloudEventHandler,
  LEGACY_EVENT_TYPE,
  CLOUD_EVENT_TYPE,
  maintenanceSchema,
  preventiveMaintenanceSchema,
  TRIGGER_REASON_LABELS,
  describeTriggerReason,
};
