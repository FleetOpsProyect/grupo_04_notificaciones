const { guardFirestore: guard } = require('./firestore-errors');
const {
  vehicleCatalogToDocument,
  documentToVehicleCatalog,
} = require('./mappers/vehicle-catalog.mapper');

/**
 * vehicle_catalog/{vehicle_id}: caché persistente de G7 (placa, marca, modelo).
 * Se lee por id (sin índices) y se escribe fuera de la transacción de notificaciones.
 */
const createVehicleCatalogFirestoreRepository = (db) => {
  const collection = db.collection('vehicle_catalog');

  return {
    async findById(vehicleId) {
      return guard(async () => {
        const snapshot = await collection.doc(vehicleId).get();
        if (!snapshot.exists) {
          return null;
        }
        return documentToVehicleCatalog(snapshot.id, snapshot.data());
      });
    },

    async upsert(entry) {
      return guard(async () => {
        await collection.doc(entry.vehicle_id).set(vehicleCatalogToDocument(entry));
      });
    },
  };
};

module.exports = { createVehicleCatalogFirestoreRepository };
