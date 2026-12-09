const { guardFirestore: guard } = require('./firestore-errors');
const { DriverContactSource } = require('../../../domain/enums');
const {
  driverContactToDocument,
  documentToDriverContact,
} = require('./mappers/driver-contact.mapper');

const createDriverContactFirestoreRepository = (db) => {
  const collection = db.collection('driver_contacts');

  return {
    async findById(driverId) {
      return guard(async () => {
        const snapshot = await collection.doc(driverId).get();
        if (!snapshot.exists) {
          return null;
        }
        return documentToDriverContact(snapshot.id, snapshot.data());
      });
    },

    /**
     * Guarda el correo obtenido de G9 (GET /drivers/{id}) con source=API.
     * No sobrescribe contactos ADMIN ni reactiva contactos desactivados.
     */
    async upsertFromDirectory({ driver_id: driverId, email, updated_at, updated_by }) {
      if (!driverId || !email) {
        return null;
      }
      return guard(() =>
        db.runTransaction(async (transaction) => {
          const reference = collection.doc(driverId);
          const snapshot = await transaction.get(reference);
          if (snapshot.exists) {
            const current = documentToDriverContact(snapshot.id, snapshot.data());
            if (current.source === DriverContactSource.ADMIN || current.active !== true) {
              return current;
            }
            const updated = {
              ...current,
              email,
              source: DriverContactSource.API,
              updated_at,
              updated_by: updated_by ?? 'reference-api',
            };
            transaction.set(reference, driverContactToDocument(updated));
            return updated;
          }

          const created = {
            driver_id: driverId,
            email,
            active: true,
            source: DriverContactSource.API,
            updated_at,
            updated_by: updated_by ?? 'reference-api',
          };
          transaction.set(reference, driverContactToDocument(created));
          return created;
        }),
      );
    },

    async upsertFromEvent({
      driver_id: driverId,
      email,
      event_type: eventType,
      updated_at,
      updated_by,
    }) {
      if (!driverId || !email) {
        return null;
      }
      return guard(() =>
        db.runTransaction(async (transaction) => {
          const reference = collection.doc(driverId);
          const snapshot = await transaction.get(reference);
          if (snapshot.exists) {
            const current = documentToDriverContact(snapshot.id, snapshot.data());
            if (current.source === DriverContactSource.ADMIN) {
              return current;
            }
            const updated = {
              ...current,
              email,
              source: DriverContactSource.EVENT,
              updated_at,
              updated_by: updated_by ?? eventType ?? null,
            };
            transaction.set(reference, driverContactToDocument(updated));
            return updated;
          }

          const created = {
            driver_id: driverId,
            email,
            active: true,
            source: DriverContactSource.EVENT,
            updated_at,
            updated_by: updated_by ?? eventType ?? null,
          };
          transaction.set(reference, driverContactToDocument(created));
          return created;
        }),
      );
    },
  };
};

module.exports = { createDriverContactFirestoreRepository };
