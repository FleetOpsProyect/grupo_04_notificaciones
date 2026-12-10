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
const { safeNotificationLogFields } = require('../shared/safe-log-fields');
const { buildCreatedEvent } = require('../shared/notification-events');

const PROCESSED_EVENT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const UNSUPPORTED_EVENT_TYPE = 'unsupported';

const createProcessDomainEventUseCase = ({
  unitOfWork,
  registry,
  recipientDirectory,
  driverContactRepository = null,
  referenceResolver = null,
  processedEventRepository = null,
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

  const countDriverResolution = (item) => {
    if (item.recipient_role === RecipientRole.DRIVER) {
      metrics?.recipientEmailResolution?.inc({ source: item.recipient_email_source ?? 'NONE' });
    }
    return item;
  };

  const resolveRecipients = async (notifications) =>
    Promise.all(
      notifications.map(async (item) => {
        const recipientUserId = item.recipient_user_id ?? null;
        if (item.recipient_email) {
          return {
            ...item,
            recipient_user_id: recipientUserId,
            recipient_email: item.recipient_email,
            recipient_email_source:
              item.recipient_role === RecipientRole.EMPLOYEE ||
              item.recipient_role === RecipientRole.DRIVER
                ? RecipientEmailSource.EVENT
                : null,
          };
        }

        if (item.recipient_role === RecipientRole.EMPLOYEE) {
          return {
            ...item,
            recipient_user_id: recipientUserId,
            recipient_email: null,
            recipient_email_source: null,
          };
        }

        const resolution = await resolveWithSource(item.recipient_role, {
          recipient_user_id: recipientUserId,
          recipient_email: null,
        });
        return {
          ...item,
          recipient_user_id: recipientUserId,
          recipient_email: resolution.email ?? null,
          recipient_email_source: resolution.source ?? null,
        };
      }),
    ).then((items) => items.map(countDriverResolution));

  const hasReferences = (references) =>
    Boolean(references) && Object.values(references).some((value) => Boolean(value));

  // Lectura previa no autoritativa: evita llamadas HTTP para duplicados evidentes.
  // La verificación transaccional de processed_events sigue siendo la que decide.
  const isKnownDuplicate = async (eventId) => {
    if (!processedEventRepository) {
      return false;
    }
    try {
      return await processedEventRepository.exists(eventId);
    } catch {
      return false;
    }
  };

  // El enriquecimiento ocurre fuera de la transacción y nunca lanza: un fallo de G7/G2 deja
  // el texto con el UUID y no manda el evento a la DLQ. references() valida igual que buildPlan,
  // así que un evento inválido falla antes de hacer cualquier llamada HTTP.
  const buildDisplay = async (handler, envelope) => {
    if (!referenceResolver || typeof handler.references !== 'function') {
      return null;
    }
    const references = handler.references(envelope);
    if (!hasReferences(references) || (await isKnownDuplicate(envelope.event_id))) {
      return null;
    }
    try {
      return await referenceResolver.enrich(references);
    } catch (error) {
      logger?.warn(
        {
          event_id: envelope.event_id,
          event_type: envelope.event_type,
          error_name: error?.name ?? null,
          error_code: error?.code ?? null,
        },
        'Fallo al enriquecer el evento; se usan los datos originales',
      );
      metrics?.referenceEnrichmentFallback?.inc({ reason: 'error' });
      return null;
    }
  };

  return async function processDomainEvent(envelope, context = {}) {
    const handler = registry.resolve(envelope.event_type);
    if (!handler) {
      metrics?.eventsProcessed?.inc({ event_type: UNSUPPORTED_EVENT_TYPE, result: 'IGNORED' });
      return { status: 'ignored', reason: 'unsupported_event_type' };
    }

    const display = await buildDisplay(handler, envelope);
    const plan = handler.buildPlan(envelope, display ? { ...context, display } : context);
    if (plan === null) {
      logger?.info(
        { event_id: envelope.event_id, event_type: envelope.event_type },
        'Evento sin aviso definido; no se persiste',
      );
      metrics?.eventsProcessed?.inc({ event_type: envelope.event_type, result: 'IGNORED' });
      return { status: 'ignored', reason: 'no_notification_defined' };
    }

    if (Array.isArray(plan.warnings)) {
      for (const warning of plan.warnings) {
        logger?.warn(
          { event_id: envelope.event_id, event_type: envelope.event_type, warning },
          'Evento con datos incompletos para destinatarios dinámicos',
        );
      }
    }

    const resolvedNotifications = await resolveRecipients(plan.notifications);

    const result = await unitOfWork.run(async (transaction) => {
      const alreadyProcessed = await transaction.processedEvents.exists(envelope.event_id);
      if (alreadyProcessed) {
        return { status: 'duplicate', event_id: envelope.event_id };
      }

      const now = clock.now();
      const alertId = idGenerator();
      const alert = new Alert({
        alert_id: alertId,
        origin: Origin.EVENT,
        source_event_type: envelope.event_type,
        source_event_id: envelope.event_id,
        type: plan.alert.type,
        severity: plan.alert.severity,
        reference_id: plan.alert.reference_id ?? null,
        acknowledgement_status: AcknowledgementStatus.PENDING,
        acknowledged_at: null,
        correlation_id: envelope.correlation_id,
        created_at: now,
      });
      await transaction.alerts.create(alert);

      const notifications = resolvedNotifications.map((item) => {
        const notification = new Notification({
          notification_id: idGenerator(),
          alert_id: alertId,
          type: plan.alert.type,
          severity: plan.alert.severity,
          recipient_role: item.recipient_role,
          recipient_user_id: item.recipient_user_id ?? null,
          recipient_email: item.recipient_email ?? null,
          recipient_email_source: item.recipient_email_source ?? null,
          subject: item.subject,
          message: item.message,
          reference_id: item.reference_id ?? plan.alert.reference_id ?? null,
          origin: Origin.EVENT,
          source_event_type: envelope.event_type,
          source_event_id: envelope.event_id,
          correlation_id: envelope.correlation_id,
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
        logger?.debug(safeNotificationLogFields(notification), 'Notificación creada por evento');
        return notification;
      });
      await transaction.notifications.createMany(notifications);
      for (const notification of notifications) {
        await transaction.outboxEvents.create(
          buildCreatedEvent(notification, {
            createdAt: now,
            correlationId: envelope.correlation_id,
          }),
        );
      }
      await transaction.processedEvents.create({
        event_id: envelope.event_id,
        event_type: envelope.event_type,
        source: envelope.source,
        message_id: context.message_id ?? null,
        queue_url: context.queue_url ?? null,
        occurred_at: new Date(envelope.occurred_at),
        processed_at: now,
        expires_at: new Date(now.getTime() + PROCESSED_EVENT_TTL_MS),
      });

      return {
        status: 'processed',
        event_id: envelope.event_id,
        alert_id: alertId,
        notification_ids: notifications.map((item) => item.notification_id),
      };
    });

    if (result.status === 'processed' && plan.recipientContacts && driverContactRepository) {
      try {
        await driverContactRepository.upsertFromEvent({
          ...plan.recipientContacts,
          updated_at: clock.now(),
          updated_by: plan.recipientContacts.event_type ?? envelope.event_type,
        });
      } catch (error) {
        logger?.warn(
          {
            event_id: envelope.event_id,
            driver_id: plan.recipientContacts.driver_id,
            error_name: error?.name ?? null,
            error_code: error?.code ?? null,
          },
          'No se pudo actualizar driver_contacts; la notificación se conserva',
        );
      }
    }

    if (result.status === 'processed') {
      for (let index = 0; index < result.notification_ids.length; index += 1) {
        metrics?.notificationsCreatedByEvent?.inc({ event_type: envelope.event_type });
      }
    }

    metrics?.eventsProcessed?.inc({
      event_type: envelope.event_type,
      result: result.status === 'duplicate' ? 'DUPLICATE' : 'OK',
    });
    return result;
  };
};

module.exports = { createProcessDomainEventUseCase, PROCESSED_EVENT_TTL_MS };
