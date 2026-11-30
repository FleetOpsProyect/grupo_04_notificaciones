const { NotificationNotFoundError } = require('../../domain/errors');
const { toNotificationView } = require('../shared/notification-view');

const createGetNotificationUseCase = ({ notificationRepository, recipientDirectory }) => {
  return async function getNotification(notificationId) {
    const notification = await notificationRepository.findById(notificationId);
    if (notification === null) {
      throw new NotificationNotFoundError(notificationId);
    }
    const recipientEmail =
      notification.recipient_email ??
      (await recipientDirectory.resolve(notification.recipient_role, notification));
    return toNotificationView(notification, recipientEmail);
  };
};

module.exports = { createGetNotificationUseCase };
