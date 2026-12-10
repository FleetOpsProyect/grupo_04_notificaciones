/**
 * Punto de entrada del consumidor de notifications_queue. Los eventos de referencia (G9) van a
 * processReferenceEvent; el resto sigue el flujo de notificaciones de siempre. Sin
 * processReferenceEvent (REFERENCE_EVENTS_ENABLED=false) todo va a processDomainEvent y los
 * eventos de G9 se ignoran como antes.
 */
const createEventRouter = ({
  processDomainEvent,
  processReferenceEvent = null,
  referenceRegistry = null,
}) => {
  if (!processReferenceEvent || !referenceRegistry) {
    return processDomainEvent;
  }
  return async function routeEvent(envelope, context = {}) {
    if (referenceRegistry.resolve(envelope.event_type)) {
      return processReferenceEvent(envelope, context);
    }
    return processDomainEvent(envelope, context);
  };
};

module.exports = { createEventRouter };
