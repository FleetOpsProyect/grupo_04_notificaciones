const { guardFirestore: guard } = require('./firestore-errors');
const { DriverContactSource } = require('../../../domain/enums');
const { mergeEventContact } = require('../../../application/shared/driver-contact-merge');
const {
  driverContactToDocument,
  documentToDriverContact,
} = require('./mappers/driver-contact.mapper');

/**
 * driver_contacts/{driver_id}. Con `transaction` las lecturas y escrituras van dentro de esa
 * transacción (las usa el flujo de eventos de referencia de G9); sin ella, son directas.
 */
const createDriverContactFirestoreRepository = (db, transaction = null) => {
  const collection = db.collection('driver_contacts');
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
        return documentToDriverContact(snapshot.id, snapshot.data());
      });
    },

    /** Escribe el contacto completo; dentro de una transacción si el repositorio la tiene. */
    async save(contact) {
      const reference = collection.doc(contact.driver_id);
      const document = driverContactToDocument(contact);
      if (transaction) {
        transaction.set(reference, document);
        return;
      }
      await guard(() => reference.set(document));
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
        db.runTransaction(async (tx) => {
          const reference = collection.doc(driverId);
          const snapshot = await tx.get(reference);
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
            tx.set(reference, driverContactToDocument(updated));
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
          tx.set(reference, driverContactToDocument(created));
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
        db.runTransaction(async (tx) => {
          const reference = collection.doc(driverId);
          const snapshot = await tx.get(reference);
          const current = snapshot.exists
            ? documentToDriverContact(snapshot.id, snapshot.data())
            : null;
          const next = mergeEventContact(current, {
            driver_id: driverId,
            email,
            updated_at,
            updated_by: updated_by ?? eventType ?? null,
          });
          if (!next) {
            return current;
          }
          tx.set(reference, driverContactToDocument(next));
          return next;
        }),
      );
    },
  };
};

module.exports = { createDriverContactFirestoreRepository };
