const { config } = require('../../src/config/env');
const { createFirestoreClient } = require('../../src/adapters/out/firestore/firestore.client');
const {
  DRIVER_CONTACT_DEFINITIONS,
  ROLE_DEFINITIONS,
  SEED_TARGETS,
  resolveProductionEmails,
  seedDirectory,
} = require('../../scripts/lib/firestore-seed-directory');

const createFakeDb = () => {
  const documents = new Map();
  return {
    documents,
    collection(name) {
      return {
        doc(id) {
          return {
            async set(data) {
              documents.set(`${name}/${id}`, data);
            },
          };
        },
      };
    },
  };
};

describe('seed del directorio (logica)', () => {
  test('el seed del emulador es idempotente y no duplica documentos', async () => {
    const db = createFakeDb();
    const first = await seedDirectory({
      db,
      target: SEED_TARGETS.EMULATOR,
      now: new Date('2026-11-30T10:00:00.000Z'),
    });

    expect(first.notification_recipients).toHaveLength(ROLE_DEFINITIONS.length);
    expect(first.driver_contacts).toHaveLength(DRIVER_CONTACT_DEFINITIONS.length);
    expect(db.documents.size).toBe(ROLE_DEFINITIONS.length + DRIVER_CONTACT_DEFINITIONS.length);

    const second = await seedDirectory({
      db,
      target: SEED_TARGETS.EMULATOR,
      now: new Date('2026-11-30T10:05:00.000Z'),
    });

    expect(second).toEqual(first);
    expect(db.documents.size).toBe(ROLE_DEFINITIONS.length + DRIVER_CONTACT_DEFINITIONS.length);

    for (const definition of ROLE_DEFINITIONS) {
      expect(db.documents.get(`notification_recipients/${definition.role}`)).toMatchObject({
        role: definition.role,
        email: definition.emulatorEmail,
        active: true,
        updated_by: 'seed:emulator',
      });
    }
    for (const definition of DRIVER_CONTACT_DEFINITIONS) {
      expect(db.documents.get(`driver_contacts/${definition.driver_id}`)).toMatchObject({
        driver_id: definition.driver_id,
        email: definition.email,
        active: true,
        source: 'ADMIN',
        updated_by: 'seed:emulator',
      });
    }
  });

  test('el seed del emulador solo usa correos @example.invalid', async () => {
    const db = createFakeDb();
    const summary = await seedDirectory({ db, target: SEED_TARGETS.EMULATOR });

    const emails = [
      ...summary.notification_recipients.map((item) => item.email),
      ...summary.driver_contacts.map((item) => item.email),
    ];
    expect(emails.length).toBeGreaterThan(0);
    for (const email of emails) {
      expect(email.endsWith('@example.invalid')).toBe(true);
    }
  });

  test('el modo produccion rechaza correos ficticios o ausentes sin escribir', async () => {
    const db = createFakeDb();
    const fakeEmails = {
      FLEET_ADMINISTRATOR: 'admin@example.invalid',
      MAINTENANCE_TECHNICIAN: 'tecnico@example.invalid',
      MANAGEMENT: 'gerencia@example.invalid',
    };

    expect(() => resolveProductionEmails(fakeEmails)).toThrow(/ficticio/);
    await expect(
      seedDirectory({ db, target: SEED_TARGETS.PRODUCTION, emails: fakeEmails }),
    ).rejects.toThrow(/ficticio/);
    await expect(
      seedDirectory({ db, target: SEED_TARGETS.PRODUCTION, emails: {} }),
    ).rejects.toThrow(/Falta el correo/);
    expect(db.documents.size).toBe(0);
  });

  test('el modo produccion escribe solo los 3 roles y nunca driver_contacts', async () => {
    const db = createFakeDb();
    const now = new Date('2026-11-30T11:00:00.000Z');
    const emails = {
      FLEET_ADMINISTRATOR: 'admin@fleetops.test',
      MAINTENANCE_TECHNICIAN: 'tecnico@fleetops.test',
      MANAGEMENT: 'gerencia@fleetops.test',
    };

    const summary = await seedDirectory({
      db,
      target: SEED_TARGETS.PRODUCTION,
      emails,
      now,
    });

    expect(summary).toEqual({
      target: SEED_TARGETS.PRODUCTION,
      notification_recipients: ROLE_DEFINITIONS.map(({ role }) => ({ role, email: emails[role] })),
      driver_contacts: [],
    });

    expect(db.documents.size).toBe(ROLE_DEFINITIONS.length);
    const keys = [...db.documents.keys()];
    expect(keys.every((key) => key.startsWith('notification_recipients/'))).toBe(true);
    expect(keys.some((key) => key.startsWith('driver_contacts/'))).toBe(false);

    for (const { role } of ROLE_DEFINITIONS) {
      const document = db.documents.get(`notification_recipients/${role}`);
      expect(document).toMatchObject({
        role,
        email: emails[role],
        active: true,
        updated_by: 'seed:production',
      });
      expect(document.updated_at.toDate().toISOString()).toBe(now.toISOString());
    }
  });

  test('rechaza targets invalidos', async () => {
    const db = createFakeDb();
    await expect(seedDirectory({ db, target: 'otro' })).rejects.toThrow(/Target invalido/);
  });
});

const LOCAL_EMULATOR_HOSTS = new Set(['127.0.0.1:8080', 'localhost:8080', '[::1]:8080']);
const RUN = process.env.FIRESTORE_INTEGRATION === 'true';
const emulatorHost = String(process.env.FIRESTORE_EMULATOR_HOST || '')
  .trim()
  .toLowerCase();

if (RUN && !LOCAL_EMULATOR_HOSTS.has(emulatorHost)) {
  throw new Error(
    [
      'Este test de integracion solo puede ejecutarse contra el emulador local de Firestore.',
      `FIRESTORE_EMULATOR_HOST recibido: "${emulatorHost || '(vacio)'}".`,
      'Valores permitidos: 127.0.0.1:8080, localhost:8080, [::1]:8080.',
    ].join(' '),
  );
}

const describeFirestore = RUN ? describe : describe.skip;

describeFirestore('seed del directorio contra el emulador', () => {
  let client;
  let seeded = false;

  beforeAll(() => {
    client = createFirestoreClient(config);
  });

  afterAll(async () => {
    if (!client) {
      return;
    }
    try {
      if (!seeded) {
        return;
      }
      const batch = client.db.batch();
      for (const definition of ROLE_DEFINITIONS) {
        batch.delete(client.db.collection('notification_recipients').doc(definition.role));
      }
      for (const definition of DRIVER_CONTACT_DEFINITIONS) {
        batch.delete(client.db.collection('driver_contacts').doc(definition.driver_id));
      }
      await batch.commit();
    } finally {
      await client.close();
    }
  });

  test('re-ejecutar el seed no duplica ni altera incorrectamente los documentos', async () => {
    const db = client.db;

    await seedDirectory({
      db,
      target: SEED_TARGETS.EMULATOR,
      now: new Date('2026-11-30T10:00:00.000Z'),
    });
    seeded = true;
    await seedDirectory({
      db,
      target: SEED_TARGETS.EMULATOR,
      now: new Date('2026-11-30T10:05:00.000Z'),
    });

    const recipients = await db.collection('notification_recipients').get();
    const seededRecipients = recipients.docs.filter((document) =>
      ROLE_DEFINITIONS.some((definition) => definition.role === document.id),
    );
    expect(seededRecipients).toHaveLength(ROLE_DEFINITIONS.length);

    for (const definition of ROLE_DEFINITIONS) {
      const snapshot = await db.collection('notification_recipients').doc(definition.role).get();
      expect(snapshot.exists).toBe(true);
      expect(snapshot.data()).toMatchObject({
        role: definition.role,
        email: definition.emulatorEmail,
        active: true,
        updated_by: 'seed:emulator',
      });
      expect(snapshot.data().updated_at.toDate().toISOString()).toBe('2026-11-30T10:05:00.000Z');
    }

    const contacts = await db.collection('driver_contacts').get();
    const seededContacts = contacts.docs.filter((document) =>
      DRIVER_CONTACT_DEFINITIONS.some((definition) => definition.driver_id === document.id),
    );
    expect(seededContacts).toHaveLength(DRIVER_CONTACT_DEFINITIONS.length);

    for (const definition of DRIVER_CONTACT_DEFINITIONS) {
      const snapshot = await db.collection('driver_contacts').doc(definition.driver_id).get();
      expect(snapshot.exists).toBe(true);
      expect(snapshot.data()).toMatchObject({
        driver_id: definition.driver_id,
        email: definition.email,
        active: true,
        source: 'ADMIN',
        updated_by: 'seed:emulator',
      });
      expect(snapshot.data().updated_at.toDate().toISOString()).toBe('2026-11-30T10:05:00.000Z');
    }
  });
});
