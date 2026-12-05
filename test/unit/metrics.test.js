const { createMetrics } = require('../../src/observability/metrics');

describe('métricas de infraestructura', () => {
  test('expone queue_depth, dlq_depth, oldest_message_age_seconds y outbox_pending', async () => {
    const metrics = createMetrics();
    metrics.queueDepth.set(5);
    metrics.dlqDepth.set(2);
    metrics.oldestMessageAge.set({ queue: 'main' }, 12);
    metrics.oldestMessageAge.set({ queue: 'dlq' }, 34);
    metrics.outboxPending.set(7);

    const output = await metrics.render();

    expect(output).toContain('queue_depth 5');
    expect(output).toContain('dlq_depth 2');
    expect(output).toMatch(/oldest_message_age_seconds\{queue="main"\} 12/);
    expect(output).toMatch(/oldest_message_age_seconds\{queue="dlq"\} 34/);
    expect(output).toContain('outbox_pending 7');
  });

  test('expone el contador por event_type y el contador de outbox muerto', async () => {
    const metrics = createMetrics();
    metrics.notificationsCreatedByEvent.inc({ event_type: 'severe_incident_reported_event' }, 2);
    metrics.outboxDead.inc({ event_type: 'notification_created_event' });

    const output = await metrics.render();

    expect(output).toMatch(
      /notifications_created_by_event_total\{event_type="severe_incident_reported_event"\} 2/,
    );
    expect(output).toMatch(/outbox_dead_total\{event_type="notification_created_event"\} 1/);
  });

  test('expone los rechazos de notificaciones manuales por motivo', async () => {
    const metrics = createMetrics();
    metrics.manualNotificationsRejected.inc({ reason: 'RECIPIENT_NOT_CONFIGURED' });

    const output = await metrics.render();

    expect(output).toMatch(
      /manual_notifications_rejected_total\{reason="RECIPIENT_NOT_CONFIGURED"\} 1/,
    );
  });

  test('no altera el contador manual notifications_created_total', async () => {
    const metrics = createMetrics();
    metrics.notificationsCreated.inc({ type: 'GENERAL', severity: 'INFO' });

    const output = await metrics.render();

    expect(output).toMatch(/notifications_created_total\{type="GENERAL",severity="INFO"\} 1/);
  });
});
