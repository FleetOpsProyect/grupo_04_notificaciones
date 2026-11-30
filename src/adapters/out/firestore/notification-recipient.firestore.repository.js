const { DomainError, ServiceUnavailableError } = require('../../../domain/errors');
const {
  notificationRecipientToDocument,
  documentToNotificationRecipient,
} = require('./mappers/notification-recipient.mapper');

const guard = async (operation) => {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof DomainError) {
      throw error;
    }
    const wrapped = new ServiceUnavailableError('Firestore no está disponible');
    wrapped.cause = error;
    throw wrapped;
  }
};

const createNotificationRecipientFirestoreRepository = (db) => {
  const collection = db.collection('notification_recipients');

  return {
    async findByRole(role) {
      return guard(async () => {
        const snapshot = await collection.doc(role).get();
        if (!snapshot.exists) {
          return null;
        }
        return documentToNotificationRecipient(snapshot.id, snapshot.data());
      });
    },

    async save(recipient) {
      await guard(() =>
        collection.doc(recipient.role).set(notificationRecipientToDocument(recipient)),
      );
    },
  };
};

module.exports = { createNotificationRecipientFirestoreRepository };
