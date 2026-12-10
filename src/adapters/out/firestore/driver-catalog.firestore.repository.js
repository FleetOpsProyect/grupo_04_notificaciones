const { guardFirestore: guard } = require('./firestore-errors');
const {
  driverCatalogToDocument,
  documentToDriverCatalog,
} = require('./mappers/driver-catalog.mapper');

/**
 * driver_catalog/{driver_id}: nombre y estado aproximado del conductor según G9.
 * Lo alimentan los eventos de G9 (dentro de una transacción) y el backfill. Se lee por id.
 */
const createDriverCatalogFirestoreRepository = (db, transaction = null) => {
  const collection = db.collection('driver_catalog');
  const read = (reference) => (transaction ? transaction.get(reference) : reference.get());
  // Dentro de una transacción el error original se propaga sin traducir para que el SDK
  // pueda reintentar por contención; la unidad de trabajo lo traduce al final.
  const run = (operation) => (transaction ? operation() : guard(operation));

  return {
    async findById(driverId) {
      return run(async () => {
        const snapshot = await read(collection.doc(driverId));
        if (!snapshot.exists) {
          return null;
        }
        return documentToDriverCatalog(snapshot.id, snapshot.data());
      });
    },

    async save(entry) {
      const reference = collection.doc(entry.driver_id);
      const document = driverCatalogToDocument(entry);
      if (transaction) {
        transaction.set(reference, document);
        return;
      }
      await guard(() => reference.set(document));
    },
  };
};

module.exports = { createDriverCatalogFirestoreRepository };
