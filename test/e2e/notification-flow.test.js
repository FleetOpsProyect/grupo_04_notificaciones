const { createTestContext, eventEnvelope } = require('../helpers/test-context');

describe('flujo E2E por casos de uso', () => {
  test('evento -> persistencia -> despacho -> consulta -> reconocimiento', async () => {
    const context = createTestContext();
    const processed = await context.useCases.processDomainEvent(eventEnvelope(), {
      queue_url: 'http://localhost/queue.fifo',
      message_id: 'msg-1',
    });
    expect(processed.status).toBe('processed');

    const dispatched = await context.useCases.dispatchPendingNotifications({ limit: 10 });
    expect(dispatched.sent).toBe(2);

    const status = await context.useCases.getNotificationStatus();
    expect(status.deliveries).toEqual({ pending: 0, sent: 2, failed: 0 });

    const listed = await context.useCases.listNotifications({
      page: 0,
      size: 20,
      delivery_status: 'SENT',
    });
    expect(listed.total).toBe(2);

    const detail = await context.useCases.getNotification(processed.notification_ids[0]);
    expect(detail).toMatchObject({
      delivery_status: 'SENT',
      provider_message_id: 'provider-1',
      alert_id: processed.alert_id,
    });
    expect(detail.sent_at).toMatch(/^-05:00$|.*-05:00$/);
    expect(detail.recipient_email).toBe('a***@example.com');

    const attended = await context.useCases.acknowledgeAlert(processed.notification_ids[0]);
    expect(attended.acknowledgement_status).toBe('ACKNOWLEDGED');

    const after = await context.useCases.getNotification(processed.notification_ids[1]);
    expect(after.acknowledgement_status).toBe('ACKNOWLEDGED');
    expect(after.acknowledged_at).toBe(attended.acknowledged_at);
  });

  test('documento de conductor genera dos notificaciones y dos correos', async () => {
    const context = createTestContext();
    const processed = await context.useCases.processDomainEvent(
      eventEnvelope({
        event_type: 'document_expired_event',
        data: {
          document_id: 'DOC-1',
          document_type: 'LICENCIA',
          owner_type: 'DRIVER',
          owner_id: 'DRV-1',
          driver_email: 'conductor@example.com',
          expiration_date: '2026-10-20',
        },
      }),
    );
    expect(processed.notification_ids).toHaveLength(2);

    const dispatched = await context.useCases.dispatchPendingNotifications({ limit: 10 });
    expect(dispatched.sent).toBe(2);
    const recipients = context.emailSender.send.mock.calls.map(([payload]) => payload.to);
    expect(recipients).toEqual(
      expect.arrayContaining(['admin@example.com', 'conductor@example.com']),
    );
  });

  test('documento de vehículo genera una sola notificación', async () => {
    const context = createTestContext();
    const processed = await context.useCases.processDomainEvent(
      eventEnvelope({
        event_type: 'document_expiring_soon_event',
        data: {
          document_id: 'DOC-2',
          document_type: 'SOAT',
          owner_type: 'VEHICLE',
          owner_id: 'VEH-2',
          expiration_date: '2026-11-20',
          threshold_days: 7,
          days_remaining: 7,
        },
      }),
    );
    expect(processed.notification_ids).toHaveLength(1);
    const dispatched = await context.useCases.dispatchPendingNotifications({ limit: 10 });
    expect(dispatched.sent).toBe(1);
  });

  test('combustible genera administrador y conductor', async () => {
    const context = createTestContext();
    const processed = await context.useCases.processDomainEvent(
      eventEnvelope({
        event_type: 'fuel_anomaly_detected_event',
        data: {
          fuel_record_id: 'FUEL-1',
          assignment_id: 'ASG-1',
          vehicle_id: 'VEH-1',
          route_id: 'RUT-1',
          driver_id: 'DRV-1',
          driver_email: 'conductor@example.com',
          efficiency_km_per_gallon: 20,
          average_efficiency_km_per_gallon: 42.1,
          gallons_purchased: 10,
          total_cost: 165000,
          recorded_at: '2026-10-28T10:15:00-05:00',
        },
      }),
    );
    expect(processed.notification_ids).toHaveLength(2);
    const dispatched = await context.useCases.dispatchPendingNotifications({ limit: 10 });
    expect(dispatched.sent).toBe(2);
  });

  test('manual DRIVER envía correo al conductor', async () => {
    const context = createTestContext();
    context.state.driverContacts.set('DRV-1', {
      driver_id: 'DRV-1',
      email: 'conductor@example.com',
      active: true,
      source: 'ADMIN',
      updated_at: new Date('2026-10-01T00:00:00.000Z'),
      updated_by: 'admin@example.com',
    });

    await context.useCases.createManualNotification({
      type: 'GENERAL',
      severity: 'INFO',
      recipient_role: 'DRIVER',
      recipient_user_id: 'DRV-1',
      message: 'Mensaje de prueba para conductor',
      correlation_id: 'corr',
    });

    const dispatched = await context.useCases.dispatchPendingNotifications({ limit: 10 });
    expect(dispatched.sent).toBe(1);
    expect(context.emailSender.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'conductor@example.com' }),
    );
  });

  test('el duplicado no reenvía correos ni duplica registros', async () => {
    const context = createTestContext();
    const first = await context.useCases.processDomainEvent(eventEnvelope());
    const second = await context.useCases.processDomainEvent(eventEnvelope());
    expect(first.status).toBe('processed');
    expect(second.status).toBe('duplicate');
    expect(context.state.alerts.size).toBe(1);
    expect(context.state.notifications.size).toBe(2);

    await context.useCases.dispatchPendingNotifications({ limit: 10 });
    await context.useCases.dispatchPendingNotifications({ limit: 10 });
    expect(context.emailSender.send).toHaveBeenCalledTimes(2);
    expect(context.state.notifications.size).toBe(2);
  });
});
