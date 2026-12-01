const { Timestamp } = require('firebase-admin/firestore');

const SEED_TARGETS = Object.freeze({
  EMULATOR: 'emulator',
  PRODUCTION: 'production',
});

const DEFAULT_EMULATOR_HOST = '127.0.0.1:8080';
const EMULATOR_SEED_UPDATED_BY = 'seed:emulator';
const PRODUCTION_SEED_UPDATED_BY = 'seed:production';

const ROLE_DEFINITIONS = Object.freeze([
  { role: 'FLEET_ADMINISTRATOR', emulatorEmail: 'fleet-administrator@example.invalid' },
  { role: 'MAINTENANCE_TECHNICIAN', emulatorEmail: 'maintenance-technician@example.invalid' },
  { role: 'MANAGEMENT', emulatorEmail: 'management@example.invalid' },
]);

const DRIVER_CONTACT_DEFINITIONS = Object.freeze([
  { driver_id: 'seed-driver-001', email: 'seed-driver-001@example.invalid' },
  { driver_id: 'seed-driver-002', email: 'seed-driver-002@example.invalid' },
  { driver_id: 'seed-driver-003', email: 'seed-driver-003@example.invalid' },
]);

const USAGE = [
  'Uso: node scripts/firestore-seed-directory.js --target=<emulator|production> [opciones]',
  '',
  'Modo emulador (requiere el emulador de Firestore):',
  '  --target=emulator',
  '  [--emulator-host=127.0.0.1:8080]',
  '  Siembra los 3 roles y contactos ficticios de driver_contacts (@example.invalid).',
  '',
  'Modo produccion (NO lo ejecuta la sesion de codigo):',
  '  --target=production --fleet-administrator=<email> --maintenance-technician=<email>',
  '    --management=<email>',
  '  Solo escribe los 3 documentos de notification_recipients con correos reales',
  '  autorizados. Nunca escribe driver_contacts ni datos ficticios.',
].join('\n');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RESERVED_DOMAINS = Object.freeze(['example.com', 'example.org', 'example.net']);

const isReservedEmail = (email) => {
  const normalized = String(email).trim().toLowerCase();
  const domain = normalized.slice(normalized.lastIndexOf('@') + 1);
  return (
    domain.endsWith('.invalid') ||
    RESERVED_DOMAINS.some((reserved) => domain === reserved || domain.endsWith(`.${reserved}`))
  );
};

const validateEmail = (label, value) => {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Falta el correo de ${label}. Debe pasarlo por flag o variable de entorno.`);
  }
  const email = value.trim();
  if (!EMAIL_PATTERN.test(email)) {
    throw new Error(`El correo de ${label} no es valido: ${email}`);
  }
  return email;
};

const resolveProductionEmails = (emails = {}) => {
  const resolved = ROLE_DEFINITIONS.map(({ role }) => {
    const email = validateEmail(role, emails[role]);
    if (isReservedEmail(email)) {
      throw new Error(
        `El correo de ${role} usa un dominio ficticio (${email}); produccion exige correos reales autorizados.`,
      );
    }
    return { role, email };
  });
  return resolved;
};

const parseSeedArgs = (argv = [], environment = {}) => {
  const options = {
    target: undefined,
    help: false,
    emulatorHost:
      environment.SEED_EMULATOR_HOST ||
      environment.FIRESTORE_EMULATOR_HOST ||
      DEFAULT_EMULATOR_HOST,
    emails: {
      FLEET_ADMINISTRATOR: environment.SEED_FLEET_ADMINISTRATOR ?? '',
      MAINTENANCE_TECHNICIAN: environment.SEED_MAINTENANCE_TECHNICIAN ?? '',
      MANAGEMENT: environment.SEED_MANAGEMENT ?? '',
    },
  };

  const flagPatterns = [
    ['--target=', (value) => (options.target = value)],
    [
      '--emulator-host=',
      (value) => {
        options.emulatorHost = value.trim() === '' ? DEFAULT_EMULATOR_HOST : value;
      },
    ],
    [
      '--fleet-administrator=',
      (value) => {
        options.emails.FLEET_ADMINISTRATOR = value;
      },
    ],
    [
      '--maintenance-technician=',
      (value) => {
        options.emails.MAINTENANCE_TECHNICIAN = value;
      },
    ],
    [
      '--management=',
      (value) => {
        options.emails.MANAGEMENT = value;
      },
    ],
  ];

  for (const argument of argv) {
    if (argument === '--help' || argument === '-h') {
      options.help = true;
      continue;
    }
    const match = flagPatterns.find(([prefix]) => argument.startsWith(prefix));
    if (!match) {
      throw new Error(`Argumento no reconocido: ${argument}\n\n${USAGE}`);
    }
    const [prefix, apply] = match;
    apply(argument.slice(prefix.length));
  }

  return options;
};

const seedEmulator = async (db, now) => {
  const notificationRecipients = [];
  for (const definition of ROLE_DEFINITIONS) {
    const document = {
      role: definition.role,
      email: definition.emulatorEmail,
      active: true,
      updated_at: Timestamp.fromDate(now),
      updated_by: EMULATOR_SEED_UPDATED_BY,
    };
    await db.collection('notification_recipients').doc(definition.role).set(document);
    notificationRecipients.push({ role: definition.role, email: definition.emulatorEmail });
  }

  const driverContacts = [];
  for (const definition of DRIVER_CONTACT_DEFINITIONS) {
    const document = {
      driver_id: definition.driver_id,
      email: definition.email,
      active: true,
      source: 'ADMIN',
      updated_at: Timestamp.fromDate(now),
      updated_by: EMULATOR_SEED_UPDATED_BY,
    };
    await db.collection('driver_contacts').doc(definition.driver_id).set(document);
    driverContacts.push({ driver_id: definition.driver_id, email: definition.email });
  }

  return {
    target: SEED_TARGETS.EMULATOR,
    notification_recipients: notificationRecipients,
    driver_contacts: driverContacts,
  };
};

const seedProduction = async (db, emails, now) => {
  const resolved = resolveProductionEmails(emails);
  const notificationRecipients = [];
  for (const { role, email } of resolved) {
    const document = {
      role,
      email,
      active: true,
      updated_at: Timestamp.fromDate(now),
      updated_by: PRODUCTION_SEED_UPDATED_BY,
    };
    await db.collection('notification_recipients').doc(role).set(document);
    notificationRecipients.push({ role, email });
  }

  return {
    target: SEED_TARGETS.PRODUCTION,
    notification_recipients: notificationRecipients,
    driver_contacts: [],
  };
};

const seedDirectory = async ({ db, target, emails = {}, now = new Date() }) => {
  if (!db || typeof db.collection !== 'function') {
    throw new Error('Se requiere un cliente Firestore valido.');
  }
  if (target === SEED_TARGETS.EMULATOR) {
    return seedEmulator(db, now);
  }
  if (target === SEED_TARGETS.PRODUCTION) {
    return seedProduction(db, emails, now);
  }
  throw new Error(`Target invalido: ${target}. Use --target=emulator o --target=production.`);
};

module.exports = {
  SEED_TARGETS,
  DEFAULT_EMULATOR_HOST,
  ROLE_DEFINITIONS,
  DRIVER_CONTACT_DEFINITIONS,
  USAGE,
  parseSeedArgs,
  resolveProductionEmails,
  isReservedEmail,
  seedDirectory,
};
