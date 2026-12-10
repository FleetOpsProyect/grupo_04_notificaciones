const {
  severeIncidentHandler,
  minorIncidentHandler,
} = require('../../src/application/handlers/incident.handler');
const assignment = require('../../src/application/handlers/interrupted-assignment.handler');
const documentExpiring = require('../../src/application/handlers/document-expiring.handler');
const documentExpired = require('../../src/application/handlers/document-expired.handler');
const maintenance = require('../../src/application/handlers/maintenance-required.handler');
const {
  fuelAnomalyHandler,
  consumoAnomaloHandler,
} = require('../../src/application/handlers/fuel-anomaly.handler');
const { IGNORED_EVENT_TYPES } = require('../../src/application/handlers/ignored-events');
const {
  createEventHandlerRegistry,
} = require('../../src/application/handlers/event-handler.registry');
const { InvalidDataError } = require('../../src/domain/errors');
const { Severity, Type } = require('../../src/domain/enums');
const { eventEnvelope } = require('../helpers/test-context');

describe('event handlers', () => {
  test('incidente grave genera dos notificaciones críticas', () => {
    const plan = severeIncidentHandler.buildPlan(eventEnvelope());
    expect(plan.alert).toMatchObject({
      type: Type.INCIDENT,
      severity: Severity.CRITICAL,
      reference_id: 'INC-001',
    });
    expect(plan.notifications).toHaveLength(2);
    expect(plan.notifications.map((item) => item.recipient_role)).toEqual([
      'FLEET_ADMINISTRATOR',
      'MAINTENANCE_TECHNICIAN',
    ]);
    expect(plan.notifications[0].subject).toContain('[URGENTE]');
    expect(plan.notifications[0].subject).toContain('Incidente grave');
    expect(plan.notifications[0].message).not.toContain('ASG-001');
    expect(plan.notifications[0].message).toContain('conductor DRV-001');
    expect(plan.notifications[0].message).toContain('Choque');
    expect(plan.notifications[0].message).toContain('Atender de inmediato');
  });

  test('incidente leve genera una notificación solo al administrador', () => {
    const plan = minorIncidentHandler.buildPlan(
      eventEnvelope({
        event_type: 'minor_incident_reported_event',
        data: { ...eventEnvelope().data, severity: 'minor' },
      }),
    );
    expect(plan.alert.severity).toBe(Severity.WARNING);
    expect(plan.notifications).toHaveLength(1);
    expect(plan.notifications[0].recipient_role).toBe('FLEET_ADMINISTRATOR');
    expect(plan.notifications[0].subject).not.toContain('[URGENTE]');
    expect(plan.notifications[0].subject).toContain('Incidente leve');
    expect(plan.notifications[0].message).not.toContain('Atender de inmediato');
  });

  test('incidente exige todos los campos y rechaza severidad inconsistente', () => {
    expect(() =>
      severeIncidentHandler.buildPlan(
        eventEnvelope({ data: { ...eventEnvelope().data, assignment_id: undefined } }),
      ),
    ).toThrow(InvalidDataError);
    expect(() =>
      severeIncidentHandler.buildPlan(
        eventEnvelope({ data: { ...eventEnvelope().data, reported_at: 'no-date' } }),
      ),
    ).toThrow(InvalidDataError);
    expect(() =>
      severeIncidentHandler.buildPlan(
        eventEnvelope({ data: { ...eventEnvelope().data, severity: 'minor' } }),
      ),
    ).toThrow(InvalidDataError);
  });

  test('rechaza identificadores que exceden la longitud máxima', () => {
    expect(() =>
      severeIncidentHandler.buildPlan(
        eventEnvelope({ data: { ...eventEnvelope().data, incident_id: 'x'.repeat(129) } }),
      ),
    ).toThrow(InvalidDataError);
  });

  test('asignación interrumpida genera una notificación al empleado', () => {
    const plan = assignment.buildPlan(
      eventEnvelope({
        event_type: 'interrupted_assignment_event',
        data: {
          assignment_id: 'ASG-1',
          vehicle_id: 'VEH-1',
          driver_id: 'DRV-1',
          employee_id: 'EMP-1',
          employee_email: '  Empleado@Example.COM ',
          incident_id: 'INC-1',
          reassignment_result: 'AUTOMATIC_SUCCESSFUL',
          new_assignment_id: 'ASG-2',
        },
      }),
    );
    expect(plan.alert.severity).toBe(Severity.INFO);
    expect(plan.alert.reference_id).toBe('ASG-1');
    expect(plan.notifications[0]).toMatchObject({
      recipient_email: 'empleado@example.com',
      reference_id: 'ASG-1',
    });
    expect(plan.notifications[0].message).toContain('ASG-1');
    expect(plan.notifications[0].message).toContain('ASG-2');
  });

  test('asignación con reasignación manual queda WARNING y tolera new_assignment_id ausente', () => {
    const plan = assignment.buildPlan(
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
    expect(plan.alert.severity).toBe(Severity.WARNING);
    expect(plan.notifications[0].message).toContain('nueva solicitud');
  });

  test('asignación rechaza correo inválido y resultado inválido', () => {
    const validData = {
      assignment_id: 'ASG-1',
      vehicle_id: 'VEH-1',
      driver_id: 'DRV-1',
      employee_id: 'EMP-1',
      employee_email: 'empleado@example.com',
      incident_id: 'INC-1',
      reassignment_result: 'MANUAL_REQUIRED',
    };
    expect(() =>
      assignment.buildPlan(
        eventEnvelope({
          event_type: 'interrupted_assignment_event',
          data: { ...validData, employee_email: 'no-email' },
        }),
      ),
    ).toThrow(InvalidDataError);
    expect(() =>
      assignment.buildPlan(
        eventEnvelope({
          event_type: 'interrupted_assignment_event',
          data: { ...validData, reassignment_result: 'OTRO' },
        }),
      ),
    ).toThrow(InvalidDataError);
  });

  test('documento próximo a vencer acepta los umbrales del DAS', () => {
    for (const days of [30, 15, 7, 1, '15']) {
      const plan = documentExpiring.buildPlan(
        eventEnvelope({
          event_type: 'document_expiring_soon_event',
          data: {
            document_id: 'DOC-1',
            document_type: 'SOAT',
            owner_type: 'VEHICLE',
            owner_id: 'VEH-1',
            expiration_date: '2026-11-25',
            days_remaining: days,
            threshold_days: 30,
          },
        }),
      );
      expect(plan.alert.severity).toBe(Severity.WARNING);
      expect(plan.notifications).toHaveLength(1);
      expect(plan.notifications[0].recipient_role).toBe('FLEET_ADMINISTRATOR');
      expect(plan.notifications[0].message).toContain('SOAT (DOC-1)');
      expect(plan.notifications[0].message).toContain('vehículo VEH-1');
      expect(plan.notifications[0].message).toContain('2026-11-25');
    }
  });

  test('documento de conductor genera notificación para administrador y conductor', () => {
    const plan = documentExpiring.buildPlan(
      eventEnvelope({
        event_type: 'document_expiring_soon_event',
        data: {
          document_id: 'DOC-9',
          document_type: 'LICENCIA',
          owner_type: 'DRIVER',
          owner_id: 'DRV-9',
          driver_email: '  Conductor@Example.COM ',
          expiration_date: '2026-12-01',
          threshold_days: 7,
          days_remaining: 5,
        },
      }),
    );
    expect(plan.notifications).toHaveLength(2);
    expect(plan.notifications.map((item) => item.recipient_role)).toEqual([
      'FLEET_ADMINISTRATOR',
      'DRIVER',
    ]);
    expect(plan.notifications[1]).toMatchObject({
      recipient_user_id: 'DRV-9',
      recipient_email: 'conductor@example.com',
    });
    expect(plan.recipientContacts).toEqual({
      driver_id: 'DRV-9',
      email: 'conductor@example.com',
      source: 'EVENT',
      event_type: 'document_expiring_soon_event',
    });
  });

  test('documento de conductor sin correo deja el snapshot null para resolverlo luego', () => {
    const plan = documentExpired.buildPlan(
      eventEnvelope({
        event_type: 'document_expired_event',
        data: {
          document_id: 'DOC-10',
          document_type: 'LICENCIA',
          owner_type: 'DRIVER',
          owner_id: 'DRV-10',
          expiration_date: '2026-10-20',
        },
      }),
    );
    expect(plan.notifications).toHaveLength(2);
    expect(plan.notifications[1]).toMatchObject({
      recipient_role: 'DRIVER',
      recipient_user_id: 'DRV-10',
      recipient_email: null,
    });
    expect(plan.recipientContacts).toBeUndefined();
  });

  test('documento de vehículo no crea notificación al conductor', () => {
    const plan = documentExpired.buildPlan(
      eventEnvelope({
        event_type: 'document_expired_event',
        data: {
          document_id: 'DOC-11',
          document_type: 'SOAT',
          owner_type: 'VEHICLE',
          owner_id: 'VEH-11',
          driver_id: 'DRV-11',
          driver_email: 'conductor@example.com',
          expiration_date: '2026-10-20',
        },
      }),
    );
    expect(plan.notifications).toHaveLength(1);
    expect(plan.notifications[0].recipient_role).toBe('FLEET_ADMINISTRATOR');
    expect(plan.recipientContacts).toBeUndefined();
  });

  test('documento próximo rechaza días inválidos', () => {
    expect(() =>
      documentExpiring.buildPlan(
        eventEnvelope({
          event_type: 'document_expiring_soon_event',
          data: {
            document_id: 'DOC-1',
            document_type: 'SOAT',
            owner_type: 'VEHICLE',
            owner_id: 'VEH-1',
            expiration_date: '2026-11-25',
            threshold_days: 30,
            days_remaining: -1,
          },
        }),
      ),
    ).toThrow(InvalidDataError);
  });

  test('documento vencido genera alerta crítica', () => {
    const full = documentExpired.buildPlan(
      eventEnvelope({
        event_type: 'document_expired_event',
        data: {
          document_id: 'DOC-1',
          document_type: 'SOAT',
          owner_type: 'VEHICLE',
          owner_id: 'VEH-1',
          expiration_date: '2026-10-20',
        },
      }),
    );
    expect(full.alert.severity).toBe(Severity.CRITICAL);
    expect(full.alert.reference_id).toBe('DOC-1');
    expect(full.notifications[0].message).toContain('vehículo VEH-1');
    expect(full.notifications[0].message).toContain('2026-10-20');
    expect(() =>
      documentExpired.buildPlan(eventEnvelope({ event_type: 'document_expired_event', data: {} })),
    ).toThrow(InvalidDataError);
  });

  test('mantenimiento genera dos notificaciones y traduce trigger_reason', () => {
    const plan = maintenance.buildPlan(
      eventEnvelope({
        event_type: 'preventive_maintenance_required_event',
        data: {
          maintenance_order_id: 'MAN-1',
          vehicle_id: 'VEH-1',
          current_mileage: '12345',
          threshold_km: 15000,
          trigger_reason: 'MILEAGE_EXCEEDED',
        },
      }),
    );
    expect(plan.alert).toMatchObject({
      type: Type.MAINTENANCE,
      severity: Severity.WARNING,
      reference_id: 'MAN-1',
    });
    expect(plan.notifications).toHaveLength(2);
    expect(plan.notifications[0].subject).toContain('VEH-1');
    expect(plan.notifications[0].message).toContain('12.345 km');
    expect(plan.notifications[0].message).toContain('15.000 km');
    expect(plan.notifications[0].message).toContain('Kilometraje excedido');
  });

  test('mantenimiento conserva el código crudo de un trigger_reason desconocido', () => {
    const plan = maintenance.buildPlan(
      eventEnvelope({
        event_type: 'preventive_maintenance_required_event',
        data: {
          maintenance_order_id: 'MAN-2',
          vehicle_id: 'VEH-2',
          current_mileage: 1000,
          threshold_km: 900,
          trigger_reason: 'OTRO_MOTIVO',
        },
      }),
    );
    expect(plan.notifications[0].message).toContain('OTRO_MOTIVO');
  });

  test('mantenimiento rechaza datos faltantes o inválidos', () => {
    expect(() =>
      maintenance.buildPlan(
        eventEnvelope({
          event_type: 'preventive_maintenance_required_event',
          data: {},
        }),
      ),
    ).toThrow(InvalidDataError);
    expect(() =>
      maintenance.buildPlan(
        eventEnvelope({
          event_type: 'preventive_maintenance_required_event',
          data: {
            maintenance_order_id: 'MAN-1',
            vehicle_id: 'VEH-1',
            current_mileage: -1,
            threshold_km: 0,
            trigger_reason: 'MILEAGE_EXCEEDED',
          },
        }),
      ),
    ).toThrow(InvalidDataError);
  });

  test('combustible usa el contrato v8 y tolera el alias del evento y campos en español', () => {
    const v8Data = {
      fuel_record_id: 'FUEL-1',
      assignment_id: 'ASG-1',
      vehicle_id: 'VEH-1',
      route_id: 'RUT-1',
      efficiency_km_per_gallon: 28.5,
      average_efficiency_km_per_gallon: 42.1,
      gallons_purchased: 10,
      total_cost: 165000,
      recorded_at: '2026-10-28T10:15:00-05:00',
    };
    const english = fuelAnomalyHandler.buildPlan(
      eventEnvelope({ event_type: 'fuel_anomaly_detected_event', data: v8Data }),
    );
    expect(english.alert).toMatchObject({
      type: Type.FUEL,
      severity: Severity.WARNING,
      reference_id: 'FUEL-1',
    });
    expect(english.notifications).toHaveLength(1);
    expect(english.notifications[0].recipient_role).toBe('FLEET_ADMINISTRATOR');
    expect(english.notifications[0].subject).toBe(
      '[FleetOps] Consumo anómalo en el vehículo VEH-1',
    );
    expect(english.notifications[0].message).toBe(
      'Consumo anómalo en el vehículo VEH-1: 28,50 km/gal frente a un promedio de 42,10 ' +
        'km/gal. Tanqueo: FUEL-1. Costo: 165.000,00 COP.',
    );

    const alias = consumoAnomaloHandler.buildPlan(
      eventEnvelope({
        event_type: 'ConsumoAnomaloDetectadoEvent',
        data: {
          ...v8Data,
          fuel_record_id: 'FUEL-2',
          vehicle_id: 'VEH-2',
          combustible_id: 'FUEL-ALIAS',
          vehiculo_id: 'VEH-ALIAS',
          rendimiento: 30,
        },
      }),
    );
    expect(alias.alert.reference_id).toBe('FUEL-2');
    expect(alias.alert.source_event_type).toBe('ConsumoAnomaloDetectadoEvent');
  });

  test('combustible con conductor genera administrador y conductor', () => {
    const plan = fuelAnomalyHandler.buildPlan(
      eventEnvelope({
        event_type: 'fuel_anomaly_detected_event',
        data: {
          fuel_record_id: 'FUEL-9',
          assignment_id: 'ASG-9',
          vehicle_id: 'VEH-9',
          route_id: 'RUT-9',
          driver_id: 'DRV-9',
          driver_email: 'Conductor@Example.com',
          efficiency_km_per_gallon: 28.5,
          average_efficiency_km_per_gallon: 42.1,
          gallons_purchased: 10,
          total_cost: 165000,
          recorded_at: '2026-10-28T10:15:00-05:00',
        },
      }),
    );
    expect(plan.notifications).toHaveLength(2);
    expect(plan.notifications.map((item) => item.recipient_role)).toEqual([
      'FLEET_ADMINISTRATOR',
      'DRIVER',
    ]);
    expect(plan.notifications[1]).toMatchObject({
      recipient_user_id: 'DRV-9',
      recipient_email: 'conductor@example.com',
    });
    expect(plan.recipientContacts).toEqual({
      driver_id: 'DRV-9',
      email: 'conductor@example.com',
      source: 'EVENT',
      event_type: 'fuel_anomaly_detected_event',
    });
  });

  test('combustible con conductor sin correo deja el snapshot null', () => {
    const plan = consumoAnomaloHandler.buildPlan(
      eventEnvelope({
        event_type: 'ConsumoAnomaloDetectadoEvent',
        data: {
          fuel_record_id: 'FUEL-10',
          assignment_id: 'ASG-10',
          vehicle_id: 'VEH-10',
          route_id: 'RUT-10',
          driver_id: 'DRV-10',
          efficiency_km_per_gallon: 28.5,
          average_efficiency_km_per_gallon: 42.1,
          gallons_purchased: 10,
          total_cost: 165000,
          recorded_at: '2026-10-28T10:15:00-05:00',
        },
      }),
    );
    expect(plan.notifications).toHaveLength(2);
    expect(plan.notifications[1]).toMatchObject({
      recipient_role: 'DRIVER',
      recipient_user_id: 'DRV-10',
      recipient_email: null,
    });
  });

  test('asignación interrumpida guarda recipient_user_id del empleado', () => {
    const plan = assignment.buildPlan(
      eventEnvelope({
        event_type: 'interrupted_assignment_event',
        data: {
          assignment_id: 'ASG-9',
          vehicle_id: 'VEH-9',
          driver_id: 'DRV-9',
          employee_id: 'EMP-9',
          employee_email: 'empleado@example.com',
          incident_id: 'INC-9',
          reassignment_result: 'MANUAL_REQUIRED',
        },
      }),
    );
    expect(plan.notifications[0]).toMatchObject({
      recipient_role: 'EMPLOYEE',
      recipient_user_id: 'EMP-9',
      recipient_email: 'empleado@example.com',
    });
    expect(plan.notifications).toHaveLength(1);
  });

  test('el sobre puede no traer datos y falla con error de validación', () => {
    expect(() => severeIncidentHandler.buildPlan(eventEnvelope({ data: undefined }))).toThrow(
      InvalidDataError,
    );
  });
});

describe('mantenimiento preventivo de G3 (CloudEvents)', () => {
  const { CLOUD_EVENT_TYPE, LEGACY_EVENT_TYPE, preventiveMaintenanceCloudEventHandler } =
    maintenance;

  // data del ejemplo real enviado por G3.
  const G3_DATA = Object.freeze({
    orden_id: '755ea1b0-9f2b-42df-94b1-c87a12345678',
    mantenimiento_id: '755ea1b0-9f2b-42df-94b1-c87a12345678',
    vehiculo_id: '01960000-0000-7000-8000-000000000001',
    tipo_mantenimiento: 'PREVENTIVO',
    motivo: 'KILOMETRAJE_SUPERADO',
    kilometraje_actual: 25400,
    umbral_km: 10000,
    dias_transcurridos: 195,
    timestamp: '2026-12-09T23:57:00Z',
  });

  const g3Envelope = (data = G3_DATA) =>
    eventEnvelope({
      event_id: 'evt-mpr-9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      event_type: CLOUD_EVENT_TYPE,
      version: '1.0',
      occurred_at: '2026-12-09T23:57:00Z',
      source: '/servicios/ms-mantenimiento',
      data,
    });

  const g3DataWithout = (...fields) => {
    const data = { ...G3_DATA };
    for (const field of fields) {
      delete data[field];
    }
    return data;
  };

  const buildG3Plan = (data) => preventiveMaintenanceCloudEventHandler.buildPlan(g3Envelope(data));

  test('el ejemplo de G3 genera el aviso con el texto acordado', () => {
    const plan = buildG3Plan();

    expect(plan.alert).toMatchObject({
      source_event_type: 'com.fleetops.mantenimiento.preventivo.requerido',
      event_id: 'evt-mpr-9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d',
      type: Type.MAINTENANCE,
      severity: Severity.WARNING,
      reference_id: G3_DATA.orden_id,
    });
    expect(plan.notifications.map((item) => item.recipient_role)).toEqual([
      'FLEET_ADMINISTRATOR',
      'MAINTENANCE_TECHNICIAN',
    ]);
    for (const notification of plan.notifications) {
      expect(notification.reference_id).toBe(G3_DATA.orden_id);
      expect(notification.subject).toBe(
        '[FleetOps] Mantenimiento preventivo requerido: 01960000-0000-7000-8000-000000000001',
      );
      expect(notification.message).toBe(
        [
          'Mantenimiento preventivo requerido para el vehículo 01960000-0000-7000-8000-000000000001.',
          'Kilometraje actual: 25.400 km (umbral: 10.000 km).',
          'Días transcurridos: 195.',
          'Motivo: Kilometraje superado.',
          'Orden: 755ea1b0-9f2b-42df-94b1-c87a12345678.',
        ].join('\n'),
      );
    }
  });

  test('sin orden_id usa mantenimiento_id como referencia', () => {
    const plan = buildG3Plan({ ...g3DataWithout('orden_id'), mantenimiento_id: 'MANT-77' });

    expect(plan.alert.reference_id).toBe('MANT-77');
    expect(plan.notifications[0].reference_id).toBe('MANT-77');
    expect(plan.notifications[0].message).toContain('Orden: MANT-77.');
  });

  test('sin orden_id ni mantenimiento_id lanza InvalidDataError', () => {
    let error;
    try {
      buildG3Plan(g3DataWithout('orden_id', 'mantenimiento_id'));
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(InvalidDataError);
    expect(error.errors).toEqual([{ campo: 'orden_id', codigo: 'custom' }]);
  });

  test('sin dias_transcurridos no muestra la línea de días', () => {
    const plan = buildG3Plan(g3DataWithout('dias_transcurridos'));

    expect(plan.notifications[0].message).not.toContain('Días transcurridos');
    expect(plan.notifications[0].message).toContain(
      'Kilometraje actual: 25.400 km (umbral: 10.000 km).\nMotivo: Kilometraje superado.',
    );
  });

  test('un motivo desconocido se muestra con el código crudo', () => {
    const plan = buildG3Plan({ ...G3_DATA, motivo: 'DIAS_SUPERADOS' });

    expect(plan.notifications[0].message).toContain('Motivo: DIAS_SUPERADOS.');
  });

  test.each([
    ['kilometraje_actual negativo', { ...G3_DATA, kilometraje_actual: -1 }],
    ['umbral_km en cero', { ...G3_DATA, umbral_km: 0 }],
    ['sin vehiculo_id', g3DataWithout('vehiculo_id')],
    ['sin motivo', g3DataWithout('motivo')],
    ['sin kilometraje_actual', g3DataWithout('kilometraje_actual')],
    ['sin umbral_km', g3DataWithout('umbral_km')],
    ['dias_transcurridos negativo', { ...G3_DATA, dias_transcurridos: -1 }],
    ['timestamp no ISO', { ...G3_DATA, timestamp: 'no-es-fecha' }],
  ])('rechaza %s', (_label, data) => {
    expect(() => buildG3Plan(data)).toThrow(InvalidDataError);
  });

  test('acepta kilometraje como string numérico y cualquier tipo_mantenimiento', () => {
    const plan = buildG3Plan({
      ...G3_DATA,
      kilometraje_actual: '25400',
      tipo_mantenimiento: 'CORRECTIVO',
    });

    expect(plan.notifications[0].message).toContain('Kilometraje actual: 25.400 km');
  });

  test('references() devuelve vehicle_id con el vehiculo_id de G3', () => {
    expect(preventiveMaintenanceCloudEventHandler.references(g3Envelope())).toEqual({
      vehicle_id: G3_DATA.vehiculo_id,
    });
  });

  test('cada tipo valida con su propio esquema', () => {
    expect(() =>
      maintenance.buildPlan(eventEnvelope({ event_type: LEGACY_EVENT_TYPE, data: G3_DATA })),
    ).toThrow(InvalidDataError);
    expect(() =>
      preventiveMaintenanceCloudEventHandler.buildPlan(
        g3Envelope({
          maintenance_order_id: 'MAN-1',
          vehicle_id: 'VEH-1',
          current_mileage: 12345,
          threshold_km: 15000,
          trigger_reason: 'MILEAGE_EXCEEDED',
        }),
      ),
    ).toThrow(InvalidDataError);
  });

  test('el formato anterior no muestra días aunque el data los traiga', () => {
    const plan = maintenance.buildPlan(
      eventEnvelope({
        event_type: LEGACY_EVENT_TYPE,
        data: {
          maintenance_order_id: 'MAN-1',
          vehicle_id: 'VEH-1',
          current_mileage: 12345,
          threshold_km: 15000,
          trigger_reason: 'MILEAGE_EXCEEDED',
          dias_transcurridos: 10,
        },
      }),
    );

    expect(plan.alert.source_event_type).toBe('preventive_maintenance_required_event');
    expect(plan.notifications[0].message).toBe(
      [
        'Mantenimiento preventivo requerido para el vehículo VEH-1.',
        'Kilometraje actual: 12.345 km (umbral: 15.000 km).',
        'Motivo: Kilometraje excedido.',
        'Orden: MAN-1.',
      ].join('\n'),
    );
  });
});

describe('event handler registry', () => {
  test('registra los siete eventos con aviso, el alias de combustible y el tipo de G3', () => {
    const registry = createEventHandlerRegistry();
    expect(registry.types()).toHaveLength(9);
    expect(registry.resolve('severe_incident_reported_event')).toBe(severeIncidentHandler);
    expect(registry.resolve('minor_incident_reported_event')).toBe(minorIncidentHandler);
    expect(registry.resolve('interrupted_assignment_event')).toBe(assignment);
    expect(registry.resolve('document_expiring_soon_event')).toBe(documentExpiring);
    expect(registry.resolve('document_expired_event')).toBe(documentExpired);
    expect(registry.resolve('preventive_maintenance_required_event')).toBe(
      maintenance.maintenanceRequiredHandler,
    );
    expect(registry.resolve('com.fleetops.mantenimiento.preventivo.requerido')).toBe(
      maintenance.preventiveMaintenanceCloudEventHandler,
    );
    expect(registry.resolve('MantenimientoPreventivoRequeridoEvent')).toBeNull();
    expect(registry.resolve('fuel_anomaly_detected_event')).toBe(fuelAnomalyHandler);
    expect(registry.resolve('ConsumoAnomaloDetectadoEvent')).toBe(consumoAnomaloHandler);
    expect(registry.resolve('NoExisteEvent')).toBeNull();
  });

  test('los eventos sin aviso no tienen handler', () => {
    const registry = createEventHandlerRegistry();
    for (const eventType of IGNORED_EVENT_TYPES) {
      expect(registry.resolve(eventType)).toBeNull();
    }
    expect(IGNORED_EVENT_TYPES).toEqual(
      expect.arrayContaining([
        'assignment_created_event',
        'vehicle_status_changed_event',
        'maintenance_completed_event',
        'driver_activated_event',
        'vehicle_odometer_updated_event',
      ]),
    );
    expect(IGNORED_EVENT_TYPES).not.toContain('modified_assignment_event');
    expect(IGNORED_EVENT_TYPES).not.toContain('MantenimientoFinalizadoEvent');
  });
});
