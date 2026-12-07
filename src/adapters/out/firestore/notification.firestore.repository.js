const { FieldPath, Timestamp } = require('firebase-admin/firestore');
const { guardFirestore: guard } = require('./firestore-errors');
const { compareListOrder, isAfterCursor } = require('../../../application/shared/list-cursor');
const {
  ACKNOWLEDGEMENT_STATUS_VALUES,
  DELIVERY_STATUS_VALUES,
  SEVERITY_VALUES,
} = require('../../../domain/enums');
const {
  notificationToDocument,
  documentToNotification,
  toTimestamp,
} = require('./mappers/notification.mapper');

const MAX_FALLBACK_DOCUMENTS = 500;

// gRPC FAILED_PRECONDITION (9): Firestore lo usa cuando falta el índice compuesto de la consulta.
const MISSING_INDEX_CODES = new Set([9, 'failed-precondition', 'FAILED_PRECONDITION']);

/**
 * F6-04: solo un índice faltante justifica el fallback en memoria. Si Firestore no está
 * disponible, el fallback también fallaría y solo sumaría una lectura de hasta 500 documentos.
 */
const isMissingIndexError = (error) => MISSING_INDEX_CODES.has((error?.cause ?? error)?.code);

// Dimensiones del resumen: [clave del resumen, campo del filtro, valores posibles].
const SUMMARY_DIMENSIONS = [
  ['by_severity', 'severity', SEVERITY_VALUES],
  ['by_delivery_status', 'delivery_status', DELIVERY_STATUS_VALUES],
  ['by_acknowledgement_status', 'acknowledgement_status', ACKNOWLEDGEMENT_STATUS_VALUES],
];

const countOf = async (query) => (await query.count().get()).data().count;

/**
 * F6-04: arma solo los conteos que el filtro no determina. Si el listado ya filtra por
 * severidad, el resumen por severidad es `total` para ese valor y 0 para el resto, sin consultar.
 */
const planSummaryCounts = (base, filters) => {
  const counts = [];
  for (const [summaryKey, field, values] of SUMMARY_DIMENSIONS) {
    if (filters[field]) {
      continue;
    }
    for (const value of values) {
      counts.push({ summaryKey, value, query: base.where(field, '==', value) });
    }
  }
  return counts;
};

const buildSummary = (filters, total, plannedCounts, countResults) => {
  const summary = emptySummary();
  for (const [summaryKey, field] of SUMMARY_DIMENSIONS) {
    if (filters[field] && Object.hasOwn(summary[summaryKey], filters[field])) {
      summary[summaryKey][filters[field]] = total;
    }
  }
  plannedCounts.forEach(({ summaryKey, value }, index) => {
    summary[summaryKey][value] = countResults[index];
  });
  return summary;
};

const buildFallbackLogFields = (filters, page, size, error) => {
  const source = error?.cause ?? error;
  return {
    fallback_limit: MAX_FALLBACK_DOCUMENTS,
    page,
    size,
    filters: Object.fromEntries(
      Object.entries(filters).filter(([, value]) => value !== null && value !== undefined),
    ),
    error_name: source?.name ?? null,
    error_code: source?.code ?? null,
  };
};

const applyFilters = (query, filters) => {
  let filtered = query;
  if (filters.severity) {
    filtered = filtered.where('severity', '==', filters.severity);
  }
  if (filters.type) {
    filtered = filtered.where('type', '==', filters.type);
  }
  if (filters.delivery_status) {
    filtered = filtered.where('delivery_status', '==', filters.delivery_status);
  }
  if (filters.acknowledgement_status) {
    filtered = filtered.where('acknowledgement_status', '==', filters.acknowledgement_status);
  }
  if (filters.reference_id) {
    filtered = filtered.where('reference_id', '==', filters.reference_id);
  }
  if (filters.alert_id) {
    filtered = filtered.where('alert_id', '==', filters.alert_id);
  }
  if (filters.recipient_role) {
    filtered = filtered.where('recipient_role', '==', filters.recipient_role);
  }
  if (filters.date_from) {
    filtered = filtered.where('created_at', '>=', Timestamp.fromDate(filters.date_from));
  }
  if (filters.date_to) {
    filtered = filtered.where('created_at', '<=', Timestamp.fromDate(filters.date_to));
  }
  return filtered;
};

const matchesInMemory = (notification, filters) => {
  if (filters.severity && notification.severity !== filters.severity) {
    return false;
  }
  if (filters.type && notification.type !== filters.type) {
    return false;
  }
  if (filters.delivery_status && notification.delivery_status !== filters.delivery_status) {
    return false;
  }
  if (
    filters.acknowledgement_status &&
    notification.acknowledgement_status !== filters.acknowledgement_status
  ) {
    return false;
  }
  if (filters.reference_id && notification.reference_id !== filters.reference_id) {
    return false;
  }
  if (filters.alert_id && notification.alert_id !== filters.alert_id) {
    return false;
  }
  if (filters.recipient_role && notification.recipient_role !== filters.recipient_role) {
    return false;
  }
  if (filters.date_from && notification.created_at < filters.date_from) {
    return false;
  }
  if (filters.date_to && notification.created_at > filters.date_to) {
    return false;
  }
  return true;
};

const emptySummary = () => ({
  by_severity: Object.fromEntries(SEVERITY_VALUES.map((value) => [value, 0])),
  by_delivery_status: Object.fromEntries(DELIVERY_STATUS_VALUES.map((value) => [value, 0])),
  by_acknowledgement_status: Object.fromEntries(
    ACKNOWLEDGEMENT_STATUS_VALUES.map((value) => [value, 0]),
  ),
});

const createNotificationFirestoreRepository = (db, transaction = null, logger = null) => {
  const collection = db.collection('notifications');
  const read = (reference) => (transaction ? transaction.get(reference) : reference.get());
  const write = (reference, document) =>
    transaction ? transaction.set(reference, document) : reference.set(document);
  const update = (reference, fields) =>
    transaction ? transaction.update(reference, fields) : reference.update(fields);

  const repository = {
    async createMany(notifications) {
      for (const notification of notifications) {
        await write(
          collection.doc(notification.notification_id),
          notificationToDocument(notification),
        );
      }
    },

    async findById(notificationId) {
      const snapshot = await read(collection.doc(notificationId));
      if (!snapshot.exists) {
        return null;
      }
      return documentToNotification(snapshot.id, snapshot.data());
    },

    async findByAlertId(alertId) {
      const snapshot = await (transaction
        ? transaction.get(collection.where('alert_id', '==', alertId))
        : collection.where('alert_id', '==', alertId).get());
      return snapshot.docs.map((document) => documentToNotification(document.id, document.data()));
    },

    async findDuePending(now, limit) {
      return guard(async () => {
        const snapshot = await collection
          .where('delivery_status', '==', 'PENDING')
          .where('next_attempt_at', '<=', Timestamp.fromDate(now))
          .orderBy('next_attempt_at', 'asc')
          .limit(limit)
          .get();
        return snapshot.docs.map((document) =>
          documentToNotification(document.id, document.data()),
        );
      });
    },

    async claimForDispatch(notificationId, now, leaseMs) {
      return guard(() =>
        db.runTransaction(async (firestoreTransaction) => {
          const reference = collection.doc(notificationId);
          const snapshot = await firestoreTransaction.get(reference);
          if (!snapshot.exists) {
            return null;
          }
          const notification = documentToNotification(snapshot.id, snapshot.data());
          const claimed = notification.claim(now, leaseMs);
          if (claimed === null) {
            return null;
          }
          firestoreTransaction.update(reference, {
            locked_until: toTimestamp(claimed.locked_until),
          });
          return claimed;
        }),
      );
    },

    async markSent(notification) {
      await guard(() =>
        update(collection.doc(notification.notification_id), {
          delivery_status: notification.delivery_status,
          delivery_attempts: notification.delivery_attempts,
          sent_at: toTimestamp(notification.sent_at),
          next_attempt_at: null,
          locked_until: null,
          failure_reason: null,
          provider_message_id: notification.provider_message_id,
        }),
      );
    },

    async markFailed(notification) {
      await guard(() =>
        update(collection.doc(notification.notification_id), {
          delivery_status: notification.delivery_status,
          delivery_attempts: notification.delivery_attempts,
          next_attempt_at: null,
          locked_until: null,
          failure_reason: notification.failure_reason,
        }),
      );
    },

    async scheduleRetry(notification) {
      await guard(() =>
        update(collection.doc(notification.notification_id), {
          delivery_status: notification.delivery_status,
          delivery_attempts: notification.delivery_attempts,
          next_attempt_at: toTimestamp(notification.next_attempt_at),
          locked_until: null,
          failure_reason: notification.failure_reason,
        }),
      );
    },

    async releaseClaim(notificationId) {
      await guard(() => update(collection.doc(notificationId), { locked_until: null }));
    },

    async acknowledgeByAlertId(alertId, at) {
      if (transaction) {
        const snapshot = await transaction.get(
          collection
            .where('alert_id', '==', alertId)
            .where('acknowledgement_status', '==', 'PENDING'),
        );
        for (const document of snapshot.docs) {
          const notification = documentToNotification(document.id, document.data());
          const updated = notification.acknowledge(at);
          if (updated !== notification) {
            transaction.update(document.ref, {
              acknowledgement_status: updated.acknowledgement_status,
              acknowledged_at: toTimestamp(updated.acknowledged_at),
            });
          }
        }
        return;
      }

      await guard(() =>
        db.runTransaction(async (firestoreTransaction) => {
          const transactionRepository = createNotificationFirestoreRepository(
            db,
            firestoreTransaction,
          );
          await transactionRepository.acknowledgeByAlertId(alertId, at);
        }),
      );
    },

    /**
     * Listado paginado. Con `after` (cursor) la página arranca después de esa posición y no usa
     * offset; sin él se conserva la paginación por `page`. Se pide un elemento extra para saber
     * si hay más (`has_more`) sin otra consulta. Los conteos corren en paralelo y se omiten los
     * que el filtro ya determina (F6-02/F6-04).
     */
    async search({ filters = {}, page = 0, size = 20, after = null }) {
      const offset = after ? 0 : page * size;
      try {
        return await guard(async () => {
          const base = applyFilters(collection, filters);
          let pageQuery = base.orderBy('created_at', 'desc');
          if (after) {
            pageQuery = pageQuery
              .orderBy(FieldPath.documentId(), 'desc')
              .startAfter(Timestamp.fromDate(after.created_at), after.notification_id);
          } else if (offset > 0) {
            pageQuery = pageQuery.offset(offset);
          }
          const plannedCounts = planSummaryCounts(base, filters);
          const [pageSnapshot, total, ...countResults] = await Promise.all([
            pageQuery.limit(size + 1).get(),
            countOf(base),
            ...plannedCounts.map(({ query }) => countOf(query)),
          ]);
          const items = pageSnapshot.docs.map((document) =>
            documentToNotification(document.id, document.data()),
          );
          return {
            items: items.slice(0, size),
            has_more: items.length > size,
            total,
            summary: buildSummary(filters, total, plannedCounts, countResults),
          };
        });
      } catch (error) {
        if (!isMissingIndexError(error)) {
          throw error;
        }
        logger?.warn(
          buildFallbackLogFields(filters, page, size, error),
          'Fallback de listado activado; se requiere un índice compuesto para esta combinación de filtros',
        );
        return guard(async () => {
          const snapshot = await collection
            .orderBy('created_at', 'desc')
            .limit(MAX_FALLBACK_DOCUMENTS)
            .get();
          const all = snapshot.docs
            .map((document) => documentToNotification(document.id, document.data()))
            .filter((notification) => matchesInMemory(notification, filters))
            .sort(compareListOrder);
          const summary = emptySummary();
          for (const notification of all) {
            summary.by_severity[notification.severity] += 1;
            summary.by_delivery_status[notification.delivery_status] += 1;
            summary.by_acknowledgement_status[notification.acknowledgement_status] += 1;
          }
          const remaining = after
            ? all.filter((notification) => isAfterCursor(notification, after))
            : all.slice(offset);
          return {
            items: remaining.slice(0, size),
            has_more: remaining.length > size,
            total: all.length,
            summary,
          };
        });
      }
    },

    async countAll() {
      return guard(async () => {
        const snapshot = await collection.count().get();
        return snapshot.data().count;
      });
    },

    async countBySeverity() {
      return guard(async () => {
        const result = {};
        for (const severity of SEVERITY_VALUES) {
          const snapshot = await collection.where('severity', '==', severity).count().get();
          result[severity] = snapshot.data().count;
        }
        return result;
      });
    },

    async countByDeliveryStatus() {
      return guard(async () => {
        const result = {};
        for (const deliveryStatus of DELIVERY_STATUS_VALUES) {
          const snapshot = await collection
            .where('delivery_status', '==', deliveryStatus)
            .count()
            .get();
          result[deliveryStatus] = snapshot.data().count;
        }
        return result;
      });
    },
  };

  return repository;
};

module.exports = {
  createNotificationFirestoreRepository,
  applyFilters,
  matchesInMemory,
  MAX_FALLBACK_DOCUMENTS,
  buildFallbackLogFields,
  isMissingIndexError,
  planSummaryCounts,
};
