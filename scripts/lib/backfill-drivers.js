const {
  isValidRecipientEmail,
  normalizeRecipientEmail,
} = require('../../src/domain/value-objects/recipient-email');
const { DriverContactSource } = require('../../src/domain/enums');

const DEFAULT_PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 1000;
const BACKFILL_UPDATED_BY = 'backfill:g9';

const USAGE = [
  'Uso: node scripts/backfill-driver-contacts.js [--dry-run] [--page-size=100]',
  '',
  'Recorre GET /drivers de G9 (token M2M) y actualiza driver_catalog y driver_contacts',
  '(source=API). No sobrescribe contactos ADMIN ni reactiva contactos desactivados.',
  'Requiere API_GATEWAY_URL, M2M_TOKEN_URL, M2M_CLIENT_ID y M2M_CLIENT_SECRET, y las',
  'credenciales de Firestore del servicio. Es idempotente: se puede repetir.',
  '',
  '  --dry-run         Solo cuenta lo que haría; no escribe en Firestore.',
  '  --page-size=<n>   Tamaño de página para GET /drivers (1-500, por defecto 100).',
].join('\n');

const parseBackfillArgs = (argv = []) => {
  const options = { dryRun: false, pageSize: DEFAULT_PAGE_SIZE, help: false };
  for (const arg of argv) {
    if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg.startsWith('--page-size=')) {
      const value = Number(arg.slice('--page-size='.length));
      if (!Number.isInteger(value) || value < 1 || value > 500) {
        throw new Error('--page-size debe ser un entero entre 1 y 500');
      }
      options.pageSize = value;
    } else {
      throw new Error(`Argumento no reconocido: ${arg}\n\n${USAGE}`);
    }
  }
  return options;
};

const activeFromStatus = (status, fallback) => {
  if (typeof status !== 'string' || status === '') {
    return fallback ?? null;
  }
  return status.toUpperCase() === 'ACTIVE';
};

/**
 * Backfill de conductores desde G9. Conserva last_event_* de driver_catalog para que los
 * eventos posteriores sigan aplicándose por orden. Nunca registra correos en el resumen.
 */
const backfillDrivers = async ({
  referenceClient,
  driverCatalogRepository,
  driverContactRepository,
  clock = { now: () => new Date() },
  pageSize = DEFAULT_PAGE_SIZE,
  maxPages = DEFAULT_MAX_PAGES,
  dryRun = false,
}) => {
  const summary = {
    dry_run: dryRun,
    pages: 0,
    drivers: 0,
    catalog_written: 0,
    contacts_written: 0,
    contacts_kept: 0,
    without_email: 0,
  };

  for (let page = 0; page < maxPages; page += 1) {
    const result = await referenceClient.listDrivers({ page, size: pageSize });
    const items = result?.items ?? [];
    if (items.length === 0) {
      break;
    }
    summary.pages += 1;

    for (const item of items) {
      summary.drivers += 1;
      const email = isValidRecipientEmail(item.email) ? normalizeRecipientEmail(item.email) : null;
      if (!email) {
        summary.without_email += 1;
      }
      if (dryRun) {
        continue;
      }

      const now = clock.now();
      const catalog = await driverCatalogRepository.findById(item.id);
      await driverCatalogRepository.save({
        driver_id: item.id,
        full_name: item.full_name ?? catalog?.full_name ?? null,
        active: activeFromStatus(item.status, catalog?.active),
        last_event_type: catalog?.last_event_type ?? null,
        last_event_id: catalog?.last_event_id ?? null,
        last_event_at: catalog?.last_event_at ?? null,
        synced_at: now,
        updated_at: now,
      });
      summary.catalog_written += 1;

      if (email) {
        const contact = await driverContactRepository.upsertFromDirectory({
          driver_id: item.id,
          email,
          updated_at: now,
          updated_by: BACKFILL_UPDATED_BY,
        });
        if (contact?.source === DriverContactSource.API && contact.email === email) {
          summary.contacts_written += 1;
        } else {
          summary.contacts_kept += 1;
        }
      }
    }

    const total = result?.total;
    if (Number.isInteger(total) && (page + 1) * pageSize >= total) {
      break;
    }
    if (items.length < pageSize) {
      break;
    }
  }

  return summary;
};

module.exports = {
  USAGE,
  DEFAULT_PAGE_SIZE,
  BACKFILL_UPDATED_BY,
  parseBackfillArgs,
  backfillDrivers,
  activeFromStatus,
};
