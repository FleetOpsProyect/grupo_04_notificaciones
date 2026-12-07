const { FieldPath, Timestamp } = require('firebase-admin/firestore');
const {
  createNotificationFirestoreRepository,
  MAX_FALLBACK_DOCUMENTS,
} = require('../../src/adapters/out/firestore/notification.firestore.repository');
const {
  notificationToDocument,
} = require('../../src/adapters/out/firestore/mappers/notification.mapper');
const { Notification } = require('../../src/domain/entities/notification');
const {
  AcknowledgementStatus,
  DeliveryStatus,
  Origin,
  RecipientRole,
  Severity,
  Type,
} = require('../../src/domain/enums');
const { InvalidDataError, ServiceUnavailableError } = require('../../src/domain/errors');

// F6-02/F6-04: medición del número de consultas y lecturas por listado con un Firestore falso
// que registra cada consulta. El emulador no factura, así que se mide la forma de la consulta.

const NOW = new Date('2026-12-06T15:00:00.000Z');

const buildNotification = (index, overrides = {}) =>
  new Notification({
    notification_id: `notification-${String(index).padStart(3, '0')}`,
    alert_id: `alert-${index}`,
    type: Type.INCIDENT,
    severity: Severity.CRITICAL,
    recipient_role: RecipientRole.FLEET_ADMINISTRATOR,
    subject: 'Asunto',
    message: 'Mensaje',
    origin: Origin.EVENT,
    correlation_id: `corr-${index}`,
    acknowledgement_status: AcknowledgementStatus.PENDING,
    delivery_status: DeliveryStatus.PENDING,
    next_attempt_at: NOW,
    created_at: new Date(NOW.getTime() - index * 1000),
    ...overrides,
  });

const toSnapshotDocument = (notification) => ({
  id: notification.notification_id,
  data: () => notificationToDocument(notification),
});

/**
 * Firestore falso: cada consulta es inmutable y registra su forma al ejecutarse.
 * `fail(state, kind)` permite simular un error por tipo de consulta ('page' | 'count').
 */
const createFakeFirestore = ({
  pageDocuments = [],
  countFor = () => 0,
  fail = () => null,
} = {}) => {
  const executed = [];
  const makeQuery = (state) => ({
    where: (field, operator, value) =>
      makeQuery({ ...state, wheres: [...state.wheres, [field, operator, value]] }),
    orderBy: (field, direction) =>
      makeQuery({ ...state, orderBys: [...state.orderBys, [field, direction]] }),
    offset: (value) => makeQuery({ ...state, offset: value }),
    startAfter: (...values) => makeQuery({ ...state, startAfter: values }),
    limit: (value) => makeQuery({ ...state, limit: value }),
    count: () => ({
      get: async () => {
        executed.push({ kind: 'count', ...state });
        const error = fail(state, 'count');
        if (error) {
          throw error;
        }
        return { data: () => ({ count: countFor(state.wheres) }) };
      },
    }),
    get: async () => {
      executed.push({ kind: 'page', ...state });
      const error = fail(state, 'page');
      if (error) {
        throw error;
      }
      const documents = typeof pageDocuments === 'function' ? pageDocuments(state) : pageDocuments;
      return { docs: documents.slice(0, state.limit ?? documents.length) };
    },
  });
  const db = {
    collection: () =>
      makeQuery({ wheres: [], orderBys: [], offset: null, startAfter: null, limit: null }),
  };
  return { db, executed };
};

const missingIndex = () =>
  Object.assign(new Error('The query requires an index'), {
    name: 'FailedPrecondition',
    code: 9,
  });

describe('listado Firestore: consultas por request (F6-04)', () => {
  test('sin filtros hace 10 consultas en paralelo: página, total y 8 conteos', async () => {
    const { db, executed } = createFakeFirestore({ countFor: () => 3 });
    const repository = createNotificationFirestoreRepository(db);

    const result = await repository.search({ filters: {}, page: 0, size: 20 });

    expect(executed.filter((query) => query.kind === 'page')).toHaveLength(1);
    expect(executed.filter((query) => query.kind === 'count')).toHaveLength(9);
    expect(result.total).toBe(3);
    expect(result.summary.by_severity).toEqual({ INFO: 3, WARNING: 3, CRITICAL: 3 });
  });

  test('omite los conteos que el filtro ya determina', async () => {
    const { db, executed } = createFakeFirestore({ countFor: () => 4 });
    const repository = createNotificationFirestoreRepository(db);

    const result = await repository.search({
      filters: {
        severity: Severity.CRITICAL,
        acknowledgement_status: AcknowledgementStatus.PENDING,
      },
      page: 0,
      size: 20,
    });

    // Antes: 1 página + 1 total + 8 conteos = 10. Ahora: 1 página + 1 total + 3 conteos = 5.
    expect(executed).toHaveLength(5);
    // Los conteos del resumen agregan una condición a los 2 filtros base.
    const summaryFields = executed
      .filter((query) => query.kind === 'count' && query.wheres.length === 3)
      .map((query) => query.wheres.at(-1)[0]);
    expect(summaryFields).toEqual(['delivery_status', 'delivery_status', 'delivery_status']);
    expect(result.summary.by_severity).toEqual({ INFO: 0, WARNING: 0, CRITICAL: 4 });
    expect(result.summary.by_acknowledgement_status).toEqual({ PENDING: 4, ACKNOWLEDGED: 0 });
    expect(result.summary.by_delivery_status).toEqual({ PENDING: 4, SENT: 4, FAILED: 4 });
  });

  test('con los tres filtros del resumen solo consulta la página y el total', async () => {
    const { db, executed } = createFakeFirestore({ countFor: () => 1 });
    const repository = createNotificationFirestoreRepository(db);

    await repository.search({
      filters: {
        severity: Severity.WARNING,
        delivery_status: DeliveryStatus.SENT,
        acknowledgement_status: AcknowledgementStatus.ACKNOWLEDGED,
      },
    });

    expect(executed.map((query) => query.kind).sort()).toEqual(['count', 'page']);
  });

  test('con page conserva el offset y pide un elemento extra para has_more', async () => {
    const documents = Array.from({ length: 3 }, (_, index) =>
      toSnapshotDocument(buildNotification(index)),
    );
    const { db, executed } = createFakeFirestore({ pageDocuments: documents, countFor: () => 9 });
    const repository = createNotificationFirestoreRepository(db);

    const result = await repository.search({ filters: {}, page: 3, size: 2 });

    const pageQuery = executed.find((query) => query.kind === 'page');
    expect(pageQuery.offset).toBe(6);
    expect(pageQuery.limit).toBe(3);
    expect(pageQuery.startAfter).toBeNull();
    expect(result.items).toHaveLength(2);
    expect(result.has_more).toBe(true);
  });

  test('con cursor no usa offset: arranca después de created_at + notification_id', async () => {
    const after = { created_at: NOW, notification_id: 'notification-009' };
    const documents = [toSnapshotDocument(buildNotification(10))];
    const { db, executed } = createFakeFirestore({ pageDocuments: documents });
    const repository = createNotificationFirestoreRepository(db);

    const result = await repository.search({ filters: {}, page: 0, size: 5, after });

    const pageQuery = executed.find((query) => query.kind === 'page');
    expect(pageQuery.offset).toBeNull();
    expect(pageQuery.orderBys).toEqual([
      ['created_at', 'desc'],
      [FieldPath.documentId(), 'desc'],
    ]);
    expect(pageQuery.startAfter).toEqual([Timestamp.fromDate(NOW), 'notification-009']);
    expect(pageQuery.limit).toBe(6);
    expect(result.items).toHaveLength(1);
    expect(result.has_more).toBe(false);
  });
});

describe('listado Firestore: fallback acotado al índice faltante (F6-04)', () => {
  test('si Firestore no está disponible responde 503 sin leer 500 documentos', async () => {
    const logger = { warn: jest.fn() };
    const unavailable = Object.assign(new Error('unavailable'), { code: 14 });
    const { db, executed } = createFakeFirestore({ fail: () => unavailable });
    const repository = createNotificationFirestoreRepository(db, null, logger);

    await expect(repository.search({ filters: {} })).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
    expect(executed.some((query) => query.limit === MAX_FALLBACK_DOCUMENTS)).toBe(false);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test('un argumento inválido es error de cliente y no activa el fallback', async () => {
    const invalid = Object.assign(new Error('invalid'), { code: 3 });
    const { db, executed } = createFakeFirestore({ fail: () => invalid });
    const repository = createNotificationFirestoreRepository(db);

    await expect(repository.search({ filters: {} })).rejects.toBeInstanceOf(InvalidDataError);
    expect(executed.some((query) => query.limit === MAX_FALLBACK_DOCUMENTS)).toBe(false);
  });

  test('con índice faltante filtra en memoria y respeta el cursor', async () => {
    const notifications = Array.from({ length: 5 }, (_, index) =>
      buildNotification(index, {
        severity: index % 2 === 0 ? Severity.WARNING : Severity.INFO,
        created_at: NOW,
      }),
    );
    const fallbackDocuments = notifications.map(toSnapshotDocument);
    const { db, executed } = createFakeFirestore({
      // Solo la lectura acotada del fallback (sin filtros, límite 500) tiene éxito.
      fail: (state) =>
        state.wheres.length > 0 || state.limit !== MAX_FALLBACK_DOCUMENTS ? missingIndex() : null,
      pageDocuments: fallbackDocuments,
    });
    const repository = createNotificationFirestoreRepository(db, null, { warn: jest.fn() });

    const firstPage = await repository.search({
      filters: { severity: Severity.WARNING },
      page: 0,
      size: 2,
    });
    // Misma fecha: el desempate es notification_id descendente.
    expect(firstPage.items.map((item) => item.notification_id)).toEqual([
      'notification-004',
      'notification-002',
    ]);
    expect(firstPage.has_more).toBe(true);
    expect(firstPage.total).toBe(3);

    const secondPage = await repository.search({
      filters: { severity: Severity.WARNING },
      size: 2,
      after: { created_at: NOW, notification_id: 'notification-002' },
    });
    expect(secondPage.items.map((item) => item.notification_id)).toEqual(['notification-000']);
    expect(secondPage.has_more).toBe(false);
    expect(executed.filter((query) => query.limit === MAX_FALLBACK_DOCUMENTS)).toHaveLength(2);
  });
});
