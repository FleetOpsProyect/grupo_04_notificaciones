const { DRIVER_REFERENCE_HANDLERS } = require('./driver-reference.handler');

const createReferenceHandlerRegistry = (handlers = DRIVER_REFERENCE_HANDLERS) => {
  const byType = new Map(handlers.map((handler) => [handler.eventType, handler]));
  return {
    resolve(eventType) {
      return byType.get(eventType) ?? null;
    },
    types() {
      return [...byType.keys()];
    },
  };
};

module.exports = { createReferenceHandlerRegistry };
