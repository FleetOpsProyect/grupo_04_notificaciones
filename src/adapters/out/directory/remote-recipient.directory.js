const {
  RecipientEmailSource,
  RecipientRole,
  DriverContactSource,
} = require('../../../domain/enums');
const {
  isValidRecipientEmail,
  normalizeRecipientEmail,
} = require('../../../domain/value-objects/recipient-email');

const NONE = Object.freeze({ email: null, source: null });

const isUsableEmail = (value) => typeof value === 'string' && value.trim() !== '';

/**
 * Decorador del directorio de destinatarios: si un conductor no tiene correo en driver_contacts,
 * lo consulta en G9 (GET /drivers/{id}) y lo guarda best-effort con source=API.
 *
 * Reglas:
 * - Solo DRIVER; los demás roles y los correos ya presentes van al directorio local.
 * - Un contacto desactivado (active=false) se respeta: no se consulta G9.
 * - Un contacto source=API vencido (driverCacheTtlMs) se refresca; si G9 falla, se usa el guardado.
 * - Contactos EVENT y ADMIN no se refrescan.
 * - 404 o conductor sin correo se recuerdan en memoria (negativeCacheTtlMs).
 * - Si G9 falla, devuelve null: la notificación queda FAILED como hoy (o 400 en el POST manual).
 */
const createRemoteRecipientDirectory = ({
  localDirectory,
  referenceClient,
  driverContactRepository = null,
  clock = { now: () => new Date() },
  metrics = null,
  logger = null,
  driverCacheTtlMs = 15 * 60 * 1000,
  negativeCacheTtlMs = 60 * 1000,
}) => {
  const memory = new Map();
  const nowMs = () => clock.now().getTime();
  const countCache = (result) => metrics?.referenceCache?.inc({ type: 'driver', result });

  const readMemory = (driverId) => {
    const entry = memory.get(driverId);
    if (!entry) {
      return null;
    }
    if (entry.expiresAt <= nowMs()) {
      memory.delete(driverId);
      return null;
    }
    return entry;
  };

  const persist = (driverId, email) => {
    if (!driverContactRepository?.upsertFromDirectory) {
      return;
    }
    Promise.resolve()
      .then(() =>
        driverContactRepository.upsertFromDirectory({
          driver_id: driverId,
          email,
          updated_at: clock.now(),
          updated_by: 'reference-api',
        }),
      )
      .catch((error) => {
        logger?.warn(
          { driver_id: driverId, error_name: error?.name ?? null, error_code: error?.code ?? null },
          'No se pudo guardar driver_contacts desde G9; la notificación se conserva',
        );
      });
  };

  const fetchDriverEmail = async (driverId) => {
    const cached = readMemory(driverId);
    if (cached) {
      countCache(cached.email ? 'hit' : 'negative');
      return cached.email;
    }
    countCache('miss');

    let driver;
    try {
      driver = await referenceClient.getDriver(driverId);
    } catch (error) {
      logger?.warn(
        { driver_id: driverId, error_name: error?.name ?? null, error_code: error?.code ?? null },
        'G9 no respondió; el correo del conductor queda sin resolver',
      );
      metrics?.referenceEnrichmentFallback?.inc({ reason: 'driver_unavailable' });
      return null;
    }

    const email = isValidRecipientEmail(driver?.email)
      ? normalizeRecipientEmail(driver.email)
      : null;
    memory.set(driverId, {
      email,
      expiresAt: nowMs() + (email ? driverCacheTtlMs : negativeCacheTtlMs),
    });
    if (email) {
      persist(driverId, email);
    } else {
      metrics?.referenceEnrichmentFallback?.inc({ reason: 'driver_without_email' });
    }
    return email;
  };

  const isStale = (contact) =>
    contact.source === DriverContactSource.API &&
    (!(contact.updated_at instanceof Date) ||
      nowMs() - contact.updated_at.getTime() >= driverCacheTtlMs);

  const resolveDriver = async (driverId) => {
    if (!driverId) {
      return NONE;
    }
    const contact = await localDirectory.resolveDriverContact(driverId);
    if (contact.status === 'found') {
      if (isStale(contact)) {
        const refreshed = await fetchDriverEmail(driverId);
        if (refreshed) {
          return { email: refreshed, source: RecipientEmailSource.REMOTE_API };
        }
      }
      return { email: contact.email, source: RecipientEmailSource.FIRESTORE_DRIVER };
    }
    if (contact.status !== 'missing') {
      // inactive (lo desactivó un admin) o unknown (Firestore falló): no se consulta G9.
      return NONE;
    }
    const email = await fetchDriverEmail(driverId);
    return email ? { email, source: RecipientEmailSource.REMOTE_API } : NONE;
  };

  const resolveWithSource = async (role, notification = {}) => {
    if (role !== RecipientRole.DRIVER || isUsableEmail(notification?.recipient_email)) {
      return localDirectory.resolveWithSource(role, notification);
    }
    return resolveDriver(notification?.recipient_user_id ?? null);
  };

  return {
    async resolve(role, notification = {}) {
      return (await resolveWithSource(role, notification)).email;
    },
    resolveWithSource,
  };
};

module.exports = { createRemoteRecipientDirectory };
