const { toFirestoreDomainError } = require('./firestore-errors');
const {
  createProcessedEventFirestoreRepository,
} = require('./processed-event.firestore.repository');
const { createDriverCatalogFirestoreRepository } = require('./driver-catalog.firestore.repository');
const { createDriverContactFirestoreRepository } = require('./driver-contact.firestore.repository');

/**
 * Transacción del flujo de eventos de referencia (G9): processed_events, driver_catalog y
 * driver_contacts. No toca alertas, notificaciones ni outbox.
 */
const createReferenceFirestoreUnitOfWork = (db) => ({
  async run(work) {
    try {
      return await db.runTransaction(async (transaction) =>
        work({
          processedEvents: createProcessedEventFirestoreRepository(db, transaction),
          driverCatalog: createDriverCatalogFirestoreRepository(db, transaction),
          driverContacts: createDriverContactFirestoreRepository(db, transaction),
        }),
      );
    } catch (error) {
      throw toFirestoreDomainError(error);
    }
  },
});

module.exports = { createReferenceFirestoreUnitOfWork };
