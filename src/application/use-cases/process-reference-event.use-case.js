const { mergeEventContact } = require('../shared/driver-contact-merge');
const { PROCESSED_EVENT_TTL_MS } = require('./process-domain-event.use-case');

/**
 * Procesa los eventos de referencia de G9 (driver_activated/blocked/updated_event) que llegan
 * por notifications_queue. En una sola transacción:
 * 1. deduplica por processed_events/{event_id};
 * 2. si el evento es más viejo que el último aplicado (occurred_at < last_event_at), solo lo
 *    marca procesado para no pisar datos más nuevos;
 * 3. actualiza driver_catalog (nombre, estado aproximado, último evento);
 * 4. actualiza driver_contacts con el correo (source=EVENT): no pisa ADMIN, no cambia `active`
 *    y, si el evento no trae correo, conserva el existente;
 * 5. registra processed_events con TTL de 30 días.
 * No crea alertas, notificaciones ni eventos de outbox.
 */
const createProcessReferenceEventUseCase = ({ unitOfWork, registry, clock, metrics, logger }) => {
  const count = (eventType, result) =>
    metrics?.referenceEventsProcessed?.inc({ event_type: eventType, result });

  return async function processReferenceEvent(envelope, context = {}) {
    const handler = registry.resolve(envelope.event_type);
    if (!handler) {
      return { status: 'ignored', reason: 'unsupported_event_type' };
    }

    const plan = handler.buildPlan(envelope);
    if (plan.email_present && !plan.email) {
      logger?.warn(
        { event_id: envelope.event_id, event_type: envelope.event_type, driver_id: plan.driver_id },
        'Evento de conductor con correo inválido; se conserva el correo guardado',
      );
    }

    const result = await unitOfWork.run(async (transaction) => {
      if (await transaction.processedEvents.exists(envelope.event_id)) {
        return { status: 'duplicate', event_id: envelope.event_id };
      }

      const now = clock.now();
      const catalog = await transaction.driverCatalog.findById(plan.driver_id);
      const contact = await transaction.driverContacts.findById(plan.driver_id);

      const lastEventAt = catalog?.last_event_at ?? null;
      const stale = lastEventAt instanceof Date && plan.occurred_at < lastEventAt;
      let contactUpdated = false;

      if (!stale) {
        await transaction.driverCatalog.save({
          driver_id: plan.driver_id,
          full_name: plan.full_name,
          active: plan.active ?? catalog?.active ?? null,
          last_event_type: plan.event_type,
          last_event_id: plan.event_id,
          last_event_at: plan.occurred_at,
          synced_at: catalog?.synced_at ?? null,
          updated_at: now,
        });
        const nextContact = mergeEventContact(contact, {
          driver_id: plan.driver_id,
          email: plan.email,
          updated_at: now,
          updated_by: plan.event_type,
        });
        if (nextContact) {
          await transaction.driverContacts.save(nextContact);
          contactUpdated = true;
        }
      }

      await transaction.processedEvents.create({
        event_id: envelope.event_id,
        event_type: envelope.event_type,
        source: envelope.source,
        message_id: context.message_id ?? null,
        queue_url: context.queue_url ?? null,
        occurred_at: plan.occurred_at,
        processed_at: now,
        expires_at: new Date(now.getTime() + PROCESSED_EVENT_TTL_MS),
      });

      return {
        status: stale ? 'stale' : 'processed',
        event_id: envelope.event_id,
        driver_id: plan.driver_id,
        contact_updated: contactUpdated,
      };
    });

    count(envelope.event_type, result.status.toUpperCase());
    logger?.info(
      {
        event_id: envelope.event_id,
        event_type: envelope.event_type,
        driver_id: plan.driver_id,
        result: result.status,
        contact_updated: result.contact_updated ?? false,
      },
      'Evento de referencia de conductor procesado',
    );
    return result;
  };
};

module.exports = { createProcessReferenceEventUseCase };
