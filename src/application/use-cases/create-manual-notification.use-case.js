const { randomUUID } = require('node:crypto');
const { Alert } = require('../../domain/entities/alert');
const { Notification } = require('../../domain/entities/notification');
const {
  AcknowledgementStatus,
  DeliveryStatus,
  Origin,
  RecipientEmailSource,
  RecipientRole,
} = require('../../domain/enums');
const { InvalidDataError } = require('../../domain/errors');
const { buildManualNotificationTemplate } = require('../templates/manual-notification.template');
const { buildCreatedEvent } = require('../shared/notification-events');
const { formatBogotaIso } = require('../shared/time');

const createCreateManualNotificationUseCase = ({
  unitOfWork,
  recipientDirectory,
  clock,
  metrics,
  logger,
  idGenerator = randomUUID,
}) => {
  const resolveWithSource = async (role, notification) => {
    if (typeof recipientDirectory?.resolveWithSource === 'function') {
      return recipientDirectory.resolveWithSource(role, notification);
    }
    const email = (await recipientDirectory?.resolve(role, notification)) ?? null;
    return { email, source: null };
  };

  // F6-05: los rechazos por destinatario se cuentan y registran sin PII (ni driver_id ni correo)
  // para detectar enumeración; el correlation_id permite cruzarlos con los logs del gateway.
  const rejectRecipient = (reason, message, campo, correlationId) => {
    metrics?.manualNotificationsRejected?.inc({ reason });
    logger?.warn({ reason, correlation_id: correlationId }, 'Notificación manual rechazada');
    return new InvalidDataError(message, [{ campo, codigo: reason }]);
  };

  return async function createManualNotification(input) {
    if (input.recipient_role === RecipientRole.EMPLOYEE) {
      throw new InvalidDataError('El POST manual no admite el rol EMPLOYEE');
    }

    // STRIX-02/F6-01: el destino nunca lo elige el llamante; se resuelve desde el directorio.
    if (input.recipient_email !== undefined && input.recipient_email !== null) {
      throw rejectRecipient(
        'RECIPIENT_EMAIL_NOT_ALLOWED',
        'recipient_email no se admite en la creación manual',
        'recipient_email',
        input.correlation_id,
      );
    }

    if (
      input.recipient_role !== RecipientRole.DRIVER &&
      input.recipient_user_id !== undefined &&
      input.recipient_user_id !== null
    ) {
      throw new InvalidDataError('recipient_user_id solo se admite para el rol DRIVER', [
        { campo: 'recipient_user_id', codigo: 'VALUE_NOT_ALLOWED' },
      ]);
    }

    let recipientUserId = null;
    let recipientEmail;
    let recipientEmailSource;

    if (input.recipient_role === RecipientRole.DRIVER) {
      if (typeof input.recipient_user_id !== 'string' || input.recipient_user_id.trim() === '') {
        throw new InvalidDataError('recipient_user_id es obligatorio para el rol DRIVER', [
          { campo: 'recipient_user_id', codigo: 'REQUIRED' },
        ]);
      }
      recipientUserId = input.recipient_user_id.trim();

      const resolution = await resolveWithSource(RecipientRole.DRIVER, {
        recipient_user_id: recipientUserId,
        recipient_email: null,
      });
      metrics?.recipientEmailResolution?.inc({ source: resolution.source ?? 'NONE' });
      // Mismo mensaje genérico para contacto inexistente, inactivo, sin correo o G9 caído (F6-05).
      if (!resolution.email) {
        throw rejectRecipient(
          'RECIPIENT_NOT_CONFIGURED',
          'No fue posible resolver el destinatario',
          'recipient_user_id',
          input.correlation_id,
        );
      }
      recipientEmail = resolution.email;
      recipientEmailSource = resolution.source ?? RecipientEmailSource.FIRESTORE_DRIVER;
    } else {
      const resolution = await resolveWithSource(input.recipient_role, {
        recipient_email: null,
      });
      recipientEmail = resolution.email ?? null;
      recipientEmailSource = resolution.source ?? null;
    }

    const now = clock.now();
    const alertId = idGenerator();
    const notificationId = idGenerator();
    const template = buildManualNotificationTemplate({
      type: input.type,
      severity: input.severity,
      message: input.message,
      referenceId: input.reference_id,
      createdAt: now,
    });

    const alert = new Alert({
      alert_id: alertId,
      origin: Origin.MANUAL,
      source_event_type: null,
      source_event_id: null,
      type: input.type,
      severity: input.severity,
      reference_id: input.reference_id ?? null,
      acknowledgement_status: AcknowledgementStatus.PENDING,
      acknowledged_at: null,
      correlation_id: input.correlation_id,
      created_at: now,
    });

    const notification = new Notification({
      notification_id: notificationId,
      alert_id: alertId,
      type: input.type,
      severity: input.severity,
      recipient_role: input.recipient_role,
      recipient_user_id: recipientUserId,
      recipient_email: recipientEmail,
      recipient_email_source: recipientEmailSource,
      subject: template.subject,
      message: template.message,
      reference_id: input.reference_id ?? null,
      origin: Origin.MANUAL,
      source_event_type: null,
      source_event_id: null,
      correlation_id: input.correlation_id,
      acknowledgement_status: AcknowledgementStatus.PENDING,
      acknowledged_at: null,
      delivery_status: DeliveryStatus.PENDING,
      delivery_attempts: 0,
      next_attempt_at: now,
      locked_until: null,
      failure_reason: null,
      provider_message_id: null,
      created_at: now,
      sent_at: null,
    });

    await unitOfWork.run(async (transaction) => {
      await transaction.alerts.create(alert);
      await transaction.notifications.createMany([notification]);
      await transaction.outboxEvents.create(
        buildCreatedEvent(notification, { createdAt: now, correlationId: input.correlation_id }),
      );
    });

    metrics?.notificationsCreated?.inc({
      type: input.type,
      severity: input.severity,
    });

    return {
      notification_id: notificationId,
      alert_id: alertId,
      delivery_status: DeliveryStatus.PENDING,
      created_at: formatBogotaIso(now),
    };
  };
};

module.exports = { createCreateManualNotificationUseCase };
