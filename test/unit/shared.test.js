const { maskEmail, maskEmailsInText } = require('../../src/application/shared/mask-email');
const {
  formatBogotaIso,
  formatBogotaText,
  isIsoDateTime,
  parseIsoDate,
} = require('../../src/application/shared/time');
const { createNotificationPlan } = require('../../src/application/shared/notification-plan');
const { toNotificationView } = require('../../src/application/shared/notification-view');
const {
  safeNotificationLogFields,
  safeErrorFields,
} = require('../../src/application/shared/safe-log-fields');
const {
  buildIncidentReportTemplate,
} = require('../../src/application/templates/incident-report.template');
const {
  buildAssignmentInterruptedTemplate,
} = require('../../src/application/templates/assignment-interrupted.template');
const {
  buildDocumentExpiringTemplate,
} = require('../../src/application/templates/document-expiring.template');
const {
  buildDocumentExpiredTemplate,
} = require('../../src/application/templates/document-expired.template');
const {
  buildMaintenanceRequiredTemplate,
  formatKilometers,
} = require('../../src/application/templates/maintenance-required.template');
const {
  buildManualNotificationTemplate,
} = require('../../src/application/templates/manual-notification.template');
const { Origin, RecipientRole, Severity, Type } = require('../../src/domain/enums');
const { Notification } = require('../../src/domain/entities/notification');

const NOW = new Date('2026-10-22T15:00:00.000Z');

describe('shared helpers', () => {
  test('enmascara correos y tolera valores inválidos', () => {
    expect(maskEmail('persona@example.com')).toBe('p***@example.com');
    expect(maskEmail('@example.com')).toBeNull();
    expect(maskEmail('persona@')).toBeNull();
    expect(maskEmail(null)).toBeNull();
    expect(maskEmailsInText('Fallo para persona@example.com y otro@test.dev')).toBe(
      'Fallo para p***@example.com y o***@test.dev',
    );
    expect(maskEmailsInText(null)).toBeNull();
  });

  test('formatea fechas de Bogotá', () => {
    expect(formatBogotaIso(NOW)).toBe('2026-10-22T10:00:00-05:00');
    expect(formatBogotaIso(null)).toBeNull();
    expect(formatBogotaIso('no-date')).toBeNull();
    expect(formatBogotaText(NOW)).toBe('2026-10-22 10:00:00 (GMT-5)');
    expect(formatBogotaText(null)).toBe('fecha no disponible');
    expect(parseIsoDate('2026-10-22T15:00:00Z')).toEqual(NOW);
    expect(parseIsoDate('2026-10-22T10:00:00-05:00')).toEqual(NOW);
    expect(parseIsoDate('2026-10-22')).toBeNull();
    expect(parseIsoDate('2026-10-22T15:00:00')).toBeNull();
    expect(parseIsoDate('no-date')).toBeNull();
    expect(isIsoDateTime('2026-10-22T15:00:00.123Z')).toBe(true);
    expect(isIsoDateTime('2026-10-22')).toBe(false);
  });

  test('valida el plan de notificación', () => {
    expect(() => createNotificationPlan({ alert: null, notifications: [] })).toThrow();
    expect(() => createNotificationPlan({ alert: {}, notifications: [] })).toThrow();
    expect(createNotificationPlan({ alert: {}, notifications: [{}] })).toEqual({
      alert: {},
      notifications: [{}],
    });
  });

  test('construye la vista y los campos de log seguros', () => {
    const notification = new Notification({
      notification_id: 'n-1',
      alert_id: 'a-1',
      type: Type.ASSIGNMENT,
      severity: Severity.WARNING,
      recipient_role: RecipientRole.EMPLOYEE,
      recipient_email: 'persona@example.com',
      subject: 'Asunto',
      message: 'Mensaje',
      origin: Origin.EVENT,
      correlation_id: 'c-1',
      next_attempt_at: NOW,
      created_at: NOW,
    });
    expect(toNotificationView(notification).recipient_email).toBe('p***@example.com');
    expect(toNotificationView(notification, 'otro@example.com').recipient_email).toBe(
      'o***@example.com',
    );
    expect(
      toNotificationView({ ...notification, recipient_email: null }).recipient_email,
    ).toBeNull();
    expect(safeNotificationLogFields(notification).recipient_email).toBe('p***@example.com');
    expect(safeErrorFields(new Error('fallo'))).toMatchObject({
      error_name: 'Error',
      error_message: 'fallo',
    });
    expect(safeErrorFields(new Error('fallo para persona@example.com'))).toMatchObject({
      error_message: 'fallo para p***@example.com',
    });
    expect(safeErrorFields(null)).toEqual({
      error_name: 'UnknownError',
      error_code: 'UNKNOWN',
      error_message: 'Error desconocido',
    });
  });
});

describe('templates', () => {
  test('incidente grave y leve con el contrato v8', () => {
    const full = buildIncidentReportTemplate({
      kind: 'SEVERE',
      vehicleId: 'VEH-1',
      incidentId: 'INC-1',
      assignmentId: 'ASI-1',
      driverId: 'CON-1',
      description: 'Choque',
      reportedAt: NOW,
    });
    expect(full.subject).toContain('[URGENTE]');
    expect(full.subject).toContain('Incidente grave');
    expect(full.message).toContain('asignación ASI-1');
    expect(full.message).toContain('conductor CON-1');
    expect(full.message).toContain('Atender de inmediato');
    const minimal = buildIncidentReportTemplate({
      kind: 'MINOR',
      vehicleId: 'VEH-1',
      incidentId: 'INC-1',
      assignmentId: 'ASI-1',
      driverId: 'CON-1',
      description: 'Falla',
      reportedAt: 'no-date',
    });
    expect(minimal.subject).not.toContain('[URGENTE]');
    expect(minimal.subject).toContain('Incidente leve');
    expect(minimal.message).toContain('fecha no disponible');
    expect(minimal.message).not.toContain('Atender de inmediato');
  });

  test('asignación interrumpida cubre los resultados', () => {
    expect(
      buildAssignmentInterruptedTemplate({
        assignmentId: 'ASG-1',
        incidentId: 'INC-1',
        reassignmentResult: 'MANUAL_REQUIRED',
      }).message,
    ).toContain('Debes crear una nueva solicitud de vehículo');
    expect(
      buildAssignmentInterruptedTemplate({
        assignmentId: 'ASG-1',
        incidentId: 'INC-1',
        reassignmentResult: 'AUTOMATIC_FAILED',
      }).message,
    ).toContain('No fue posible reasignarte un vehículo');
    expect(
      buildAssignmentInterruptedTemplate({
        assignmentId: 'ASG-1',
        incidentId: 'INC-1',
        reassignmentResult: 'AUTOMATIC_SUCCESSFUL',
      }).message,
    ).toContain('vehículo nuevo asignado');
    expect(buildAssignmentInterruptedTemplate({}).message).toContain('pendiente');
  });

  test('documentos próximos y vencidos usan el contrato v8', () => {
    const expiring = buildDocumentExpiringTemplate({
      daysRemaining: 15,
      documentId: 'DOC-1',
      documentType: 'SOAT',
      ownerType: 'VEHICLE',
      ownerId: 'VEH-1',
      expirationDate: '2026-11-25',
    });
    expect(expiring.subject).toContain('SOAT de VEH-1');
    expect(expiring.message).toContain('DOC-1');
    expect(expiring.message).toContain('vehículo VEH-1');
    expect(expiring.message).toContain('2026-11-25');
    const expired = buildDocumentExpiredTemplate({
      documentId: 'DOC-1',
      documentType: 'SOAT',
      ownerType: 'VEHICLE',
      ownerId: 'VEH-1',
      expirationDate: '2026-10-20',
    });
    expect(expired.subject).toContain('Documento VENCIDO');
    expect(expired.message).toContain('DOC-1');
    expect(expired.message).toContain('vehículo VEH-1');
    expect(expired.message).toContain('2026-10-20');
    expect(buildDocumentExpiredTemplate({}).message).toContain('fecha no disponible');
  });

  test('mantenimiento formatea kilómetros y usa el contrato v8', () => {
    expect(formatKilometers(12345.6)).toBe('12.346');
    expect(formatKilometers(Number.NaN)).toBeNull();
    const full = buildMaintenanceRequiredTemplate({
      currentMileage: 12345,
      thresholdKm: 15000,
      triggerReason: 'Kilometraje excedido',
      vehicleId: 'VEH-1',
      maintenanceOrderId: 'MAN-1',
    });
    expect(full.subject).toContain('VEH-1');
    expect(full.message).toContain('Kilometraje actual: 12.345 km');
    expect(full.message).toContain('umbral: 15.000 km');
    expect(full.message).toContain('Motivo: Kilometraje excedido');
    expect(full.message).toContain('Orden: MAN-1');
  });

  test('mantenimiento muestra los días transcurridos entre kilometraje y motivo', () => {
    const base = {
      currentMileage: 25400,
      thresholdKm: 10000,
      triggerReason: 'Kilometraje superado',
      vehicleId: 'VEH-1',
      maintenanceOrderId: 'ORD-1',
    };
    const withDays = buildMaintenanceRequiredTemplate({ ...base, daysElapsed: 195 });
    expect(withDays.message.split('\n')).toEqual([
      'Mantenimiento preventivo requerido para el vehículo VEH-1.',
      'Kilometraje actual: 25.400 km (umbral: 10.000 km).',
      'Días transcurridos: 195.',
      'Motivo: Kilometraje superado.',
      'Orden: ORD-1.',
    ]);
    expect(buildMaintenanceRequiredTemplate({ ...base, daysElapsed: 1200 }).message).toContain(
      'Días transcurridos: 1.200.',
    );
  });

  test('mantenimiento sin días transcurridos conserva el mensaje actual', () => {
    const expected = [
      'Mantenimiento preventivo requerido para el vehículo VEH-1.',
      'Kilometraje actual: 12.345 km (umbral: 15.000 km).',
      'Motivo: Kilometraje excedido.',
      'Orden: MAN-1.',
    ].join('\n');
    const base = {
      currentMileage: 12345,
      thresholdKm: 15000,
      triggerReason: 'Kilometraje excedido',
      vehicleId: 'VEH-1',
      maintenanceOrderId: 'MAN-1',
    };
    expect(buildMaintenanceRequiredTemplate(base).message).toBe(expected);
    expect(buildMaintenanceRequiredTemplate({ ...base, daysElapsed: null }).message).toBe(expected);
    expect(buildMaintenanceRequiredTemplate({ ...base, daysElapsed: Number.NaN }).message).toBe(
      expected,
    );
  });

  test('notificación manual con referencia opcional', () => {
    const template = buildManualNotificationTemplate({
      type: Type.GENERAL,
      severity: Severity.INFO,
      message: '  Hola  ',
      referenceId: 'REF-1',
      createdAt: NOW,
    });
    expect(template.message.startsWith('Hola')).toBe(true);
    expect(template.message).toContain('Referencia: REF-1');
    expect(template.message).toContain('Fecha:');
  });
});
