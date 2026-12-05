const {
  createRecipientPolicyEmailSender,
} = require('../../src/adapters/out/email/recipient-policy-email-sender.decorator');
const { Notification } = require('../../src/domain/entities/notification');
const { DeliveryStatus, RecipientEmailSource } = require('../../src/domain/enums');
const { EmailDeliveryError } = require('../../src/domain/errors');
const { createTestContext, eventEnvelope, FIXED_NOW } = require('../helpers/test-context');

const message = (overrides = {}) => ({
  to: 'conductor@example.invalid',
  subject: 'Asunto',
  text: 'Cuerpo',
  notificationId: 'notif-1',
  recipientEmailSource: RecipientEmailSource.FIRESTORE_DRIVER,
  ...overrides,
});

const createInnerSender = () => ({
  send: jest.fn().mockResolvedValue({ provider_message_id: 'provider-1' }),
});

const legacyManualNotification = () =>
  new Notification({
    notification_id: '00000000-0000-4000-8000-000000000501',
    alert_id: '00000000-0000-4000-8000-000000000502',
    type: 'GENERAL',
    severity: 'INFO',
    recipient_role: 'DRIVER',
    recipient_user_id: 'DRV-1',
    recipient_email: 'destino-elegido@example.invalid',
    recipient_email_source: RecipientEmailSource.MANUAL,
    subject: 'Asunto',
    message: 'Mensaje heredado',
    origin: 'MANUAL',
    correlation_id: 'corr-legacy',
    next_attempt_at: FIXED_NOW,
    created_at: FIXED_NOW,
  });

describe('política de destinatarios del puerto de correo', () => {
  test('sin allowlist rechaza un destino MANUAL como fallo permanente sin llamar al proveedor', async () => {
    const inner = createInnerSender();
    const sender = createRecipientPolicyEmailSender({ sender: inner });

    const attempt = sender.send(message({ recipientEmailSource: RecipientEmailSource.MANUAL }));

    await expect(attempt).rejects.toBeInstanceOf(EmailDeliveryError);
    await expect(attempt).rejects.toMatchObject({
      code: 'RECIPIENT_NOT_ALLOWED',
      transient: false,
    });
    expect(inner.send).not.toHaveBeenCalled();
  });

  test.each([
    RecipientEmailSource.FIRESTORE_ROLE,
    RecipientEmailSource.FIRESTORE_DRIVER,
    RecipientEmailSource.ENV_FALLBACK,
    RecipientEmailSource.EVENT,
    null,
  ])('sin allowlist entrega destinos de origen interno (%s)', async (source) => {
    const inner = createInnerSender();
    const sender = createRecipientPolicyEmailSender({ sender: inner });
    const outgoing = message({ recipientEmailSource: source });

    await expect(sender.send(outgoing)).resolves.toEqual({ provider_message_id: 'provider-1' });
    expect(inner.send).toHaveBeenCalledWith(outgoing);
  });

  test('con allowlist rechaza dominios no autorizados aunque provengan del directorio', async () => {
    const inner = createInnerSender();
    const sender = createRecipientPolicyEmailSender({
      sender: inner,
      allowedDomains: ['example.invalid'],
    });

    await expect(
      sender.send(
        message({
          to: 'admin@otro-dominio.invalid',
          recipientEmailSource: RecipientEmailSource.FIRESTORE_ROLE,
        }),
      ),
    ).rejects.toMatchObject({ code: 'RECIPIENT_NOT_ALLOWED', transient: false });
    expect(inner.send).not.toHaveBeenCalled();
  });

  test('con allowlist compara el dominio exacto sin distinguir mayúsculas', async () => {
    const inner = createInnerSender();
    const sender = createRecipientPolicyEmailSender({
      sender: inner,
      allowedDomains: ['Example.Invalid'],
    });

    await expect(sender.send(message({ to: 'Conductor@EXAMPLE.invalid' }))).resolves.toEqual({
      provider_message_id: 'provider-1',
    });
    await expect(
      sender.send(message({ to: 'conductor@sub.example.invalid' })),
    ).rejects.toMatchObject({ code: 'RECIPIENT_NOT_ALLOWED' });
  });

  test('con allowlist un destino MANUAL solo se entrega si su dominio está autorizado', async () => {
    const inner = createInnerSender();
    const sender = createRecipientPolicyEmailSender({
      sender: inner,
      allowedDomains: ['example.invalid'],
    });

    await expect(
      sender.send(message({ recipientEmailSource: RecipientEmailSource.MANUAL })),
    ).resolves.toEqual({ provider_message_id: 'provider-1' });
    await expect(
      sender.send(
        message({
          to: 'externo@otro-dominio.invalid',
          recipientEmailSource: RecipientEmailSource.MANUAL,
        }),
      ),
    ).rejects.toMatchObject({ code: 'RECIPIENT_NOT_ALLOWED' });
  });

  test('el error de política no incluye la dirección de destino', async () => {
    const sender = createRecipientPolicyEmailSender({ sender: createInnerSender() });

    const error = await sender
      .send(message({ recipientEmailSource: RecipientEmailSource.MANUAL }))
      .catch((caught) => caught);

    expect(error.message).not.toContain('conductor@example.invalid');
  });
});

describe('despacho con la política de destinatarios', () => {
  test('marca FAILED con RECIPIENT_NOT_ALLOWED una notificación MANUAL heredada', async () => {
    const inner = createInnerSender();
    const context = createTestContext({
      emailSender: createRecipientPolicyEmailSender({ sender: inner }),
    });
    const legacy = legacyManualNotification();
    context.state.notifications.set(legacy.notification_id, legacy);

    const result = await context.useCases.dispatchPendingNotifications({ limit: 10 });

    expect(result).toMatchObject({ claimed: 1, sent: 0, failed: 1, retried: 0 });
    expect(inner.send).not.toHaveBeenCalled();
    const stored = context.state.notifications.get(legacy.notification_id);
    expect(stored.delivery_status).toBe(DeliveryStatus.FAILED);
    expect(stored.failure_reason).toBe('RECIPIENT_NOT_ALLOWED');
    const outboxTypes = [...context.state.outboxEvents.values()].map((event) => event.event_type);
    expect(outboxTypes).toContain('notification_failed_event');
  });

  test('informa al puerto el origen del correo guardado en el snapshot', async () => {
    const context = createTestContext();
    await context.useCases.processDomainEvent(eventEnvelope());

    await context.useCases.dispatchPendingNotifications({ limit: 10 });

    expect(context.emailSender.send).toHaveBeenCalledWith(
      expect.objectContaining({ recipientEmailSource: RecipientEmailSource.ENV_FALLBACK }),
    );
  });
});
