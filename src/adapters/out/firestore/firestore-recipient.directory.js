const { RecipientEmailSource, RecipientRole } = require('../../../domain/enums');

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
    let source = null;
    try {
      const recipient = await notificationRecipientRepository.findByRole(role);
      if (recipient && recipient.active === true && isUsableEmail(recipient.email)) {
        email = recipient.email;
        source = RecipientEmailSource.FIRESTORE_ROLE;
      }
    } catch (error) {
      logFailure({ recipient_role: role }, error);
    }

    if (email === null) {
      const fallback = fallbackRecipients[role];
      if (isUsableEmail(fallback)) {
        email = fallback;
        source = RecipientEmailSource.ENV_FALLBACK;
      }
    }

    const resolution = { email, source };
    writeCache(key, resolution, nowMs);
    return resolution;
  };

  const resolveDriver = async (driverId, nowMs) => {
    if (!driverId) {
      return { email: null, source: null };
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

    const resolution = {
      email,
      source: email === null ? null : RecipientEmailSource.FIRESTORE_DRIVER,
    };
    writeCache(key, resolution, nowMs);
    return resolution;
  };

  /**
   * Estado del contacto del conductor sin caché, para el directorio remoto:
   * distingue inexistente, inactivo (desactivado por un admin) y encontrado.
   * Un fallo de Firestore se reporta como 'unknown' para no consultar G9 a ciegas.
   */
  const resolveDriverContact = async (driverId) => {
    if (!driverId) {
      return { status: 'missing', email: null, source: null, updated_at: null };
    }
    try {
      const contact = await driverContactRepository.findById(driverId);
      if (!contact) {
        return { status: 'missing', email: null, source: null, updated_at: null };
      }
      if (contact.active !== true) {
        return { status: 'inactive', email: null, source: contact.source, updated_at: null };
      }
      if (!isUsableEmail(contact.email)) {
        return { status: 'missing', email: null, source: contact.source, updated_at: null };
      }
      return {
        status: 'found',
        email: contact.email,
        source: contact.source ?? null,
        updated_at: contact.updated_at ?? null,
      };
    } catch (error) {
      logFailure({ driver_id: driverId }, error);
      return { status: 'unknown', email: null, source: null, updated_at: null };
    }
  };

  const resolveWithSource = async (role, notification = {}) => {
    if (isUsableEmail(notification?.recipient_email)) {
      return { email: notification.recipient_email, source: null };
    }
    if (role === RecipientRole.EMPLOYEE) {
      return { email: null, source: null };
    }

    const nowMs = clock.now().getTime();
    if (role === RecipientRole.DRIVER) {
      return resolveDriver(notification?.recipient_user_id ?? null, nowMs);
    }
    if (FIXED_ROLES.has(role)) {
      return resolveFixedRole(role, nowMs);
    }
    return { email: null, source: null };
  };

  return {
    async resolve(role, notification = {}) {
      const resolution = await resolveWithSource(role, notification);
      return resolution.email;
    },
    resolveWithSource,
    resolveDriverContact,
  };
};

module.exports = {
  createFirestoreRecipientDirectory,
  RECIPIENT_DIRECTORY_CACHE_TTL_MS,
};
