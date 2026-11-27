const { RecipientRole } = require('../../../domain/enums');

const RECIPIENT_DIRECTORY_CACHE_TTL_MS = 30000;

const FIXED_ROLES = new Set([
  RecipientRole.FLEET_ADMINISTRATOR,
  RecipientRole.MAINTENANCE_TECHNICIAN,
  RecipientRole.MANAGEMENT,
]);

const isUsableEmail = (value) => typeof value === 'string' && value.trim() !== '';

const createFirestoreRecipientDirectory = ({
  notificationRecipientRepository,
  driverContactRepository,
  fallbackRecipients = {},
  clock = { now: () => new Date() },
  ttlMs = RECIPIENT_DIRECTORY_CACHE_TTL_MS,
  logger = null,
}) => {
  const cache = new Map();

  const readCache = (key, nowMs) => {
    const entry = cache.get(key);
    if (!entry) {
      return { hit: false };
    }
    if (entry.expiresAt <= nowMs) {
      cache.delete(key);
      return { hit: false };
    }
    return { hit: true, value: entry.value };
  };

  const writeCache = (key, value, nowMs) => {
    cache.set(key, { value, expiresAt: nowMs + ttlMs });
  };

  const logFailure = (fields, error) => {
    logger?.warn(
      { ...fields, error_name: error?.name ?? null, error_code: error?.code ?? null },
      'Fallo al resolver destinatario en Firestore; se usa fallback',
    );
  };

  const resolveFixedRole = async (role, nowMs) => {
    const key = `role:${role}`;
    const cached = readCache(key, nowMs);
    if (cached.hit) {
      return cached.value;
    }

    let email = null;
    try {
      const recipient = await notificationRecipientRepository.findByRole(role);
      if (recipient && recipient.active === true && isUsableEmail(recipient.email)) {
        email = recipient.email;
      }
    } catch (error) {
      logFailure({ recipient_role: role }, error);
    }

    if (email === null) {
      const fallback = fallbackRecipients[role];
      email = isUsableEmail(fallback) ? fallback : null;
    }

    writeCache(key, email, nowMs);
    return email;
  };

  const resolveDriver = async (driverId, nowMs) => {
    if (!driverId) {
      return null;
    }

    const key = `driver:${driverId}`;
    const cached = readCache(key, nowMs);
    if (cached.hit) {
      return cached.value;
    }

    let email = null;
    try {
      const contact = await driverContactRepository.findById(driverId);
      if (contact && contact.active === true && isUsableEmail(contact.email)) {
        email = contact.email;
      }
    } catch (error) {
      logFailure({ driver_id: driverId }, error);
    }

    writeCache(key, email, nowMs);
    return email;
  };

  return {
    async resolve(role, notification = {}) {
      if (isUsableEmail(notification?.recipient_email)) {
        return notification.recipient_email;
      }
      if (role === RecipientRole.EMPLOYEE) {
        return null;
      }

      const nowMs = clock.now().getTime();
      if (role === RecipientRole.DRIVER) {
        return resolveDriver(notification?.recipient_user_id ?? null, nowMs);
      }
      if (FIXED_ROLES.has(role)) {
        return resolveFixedRole(role, nowMs);
      }
      return null;
    },
  };
};

module.exports = {
  createFirestoreRecipientDirectory,
  RECIPIENT_DIRECTORY_CACHE_TTL_MS,
};
