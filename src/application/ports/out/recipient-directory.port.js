/**
 * RecipientDirectory: resolve(recipientRole, notification) => Promise<string | null>.
 * El snapshot de notification.recipient_email tiene prioridad; EMPLOYEE usa ese mismo
 * correo del evento; los roles fijos y DRIVER consultan el directorio con fallback.
 */
module.exports = {};
