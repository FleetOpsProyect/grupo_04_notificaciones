const {
  ACKNOWLEDGEMENT_STATUS_VALUES,
  DELIVERY_STATUS_VALUES,
  DeliveryStatus,
  DriverContactSource,
  SEVERITY_VALUES,
} = require('../../src/domain/enums');
const { compareListOrder, isAfterCursor } = require('../../src/application/shared/list-cursor');

const createInMemoryState = () => ({
  alerts: new Map(),
  notifications: new Map(),
  processedEvents: new Map(),
  outboxEvents: new Map(),
  notificationRecipients: new Map(),
  driverContacts: new Map(),
  vehicleCatalog: new Map(),
  driverCatalog: new Map(),
});

const createInMemoryRepositories = (state = createInMemoryState()) => {
  const alerts = {
    async create(alert) {
      state.alerts.set(alert.alert_id, alert);
    },
    async findById(alertId) {
      return state.alerts.get(alertId) ?? null;
    },
    async acknowledge(alertId, at) {
      const alert = state.alerts.get(alertId);
      if (!alert) {
        return null;
      }
      const updated = alert.acknowledge(at);
      state.alerts.set(alertId, updated);
      return updated;
    },
    async updateAcknowledgement(alert) {
      state.alerts.set(alert.alert_id, alert);
    },
    async countCriticalPending() {
      return [...state.alerts.values()].filter((alert) => alert.isCriticalPending()).length;
    },
  };

  const notifications = {
    async createMany(items) {
      for (const item of items) {
        state.notifications.set(item.notification_id, item);
      }
    },
    async findById(notificationId) {
      return state.notifications.get(notificationId) ?? null;
    },
    async findByAlertId(alertId) {
      return [...state.notifications.values()].filter((item) => item.alert_id === alertId);
    },
    async findDuePending(now, limit) {
      return [...state.notifications.values()]
        .filter(
          (item) =>
            item.delivery_status === DeliveryStatus.PENDING &&
            item.next_attempt_at !== null &&
            item.next_attempt_at.getTime() <= now.getTime(),
        )
        .slice(0, limit);
    },
    async claimForDispatch(notificationId, now, leaseMs) {
      const current = state.notifications.get(notificationId);
      if (!current) {
        return null;
      }
      const claimed = current.claim(now, leaseMs);
      if (!claimed) {
        return null;
      }
      state.notifications.set(notificationId, claimed);
      return claimed;
    },
    async markSent(notification) {
      state.notifications.set(notification.notification_id, notification);
    },
    async markFailed(notification) {
      state.notifications.set(notification.notification_id, notification);
    },
    async scheduleRetry(notification) {
      state.notifications.set(notification.notification_id, notification);
    },
    async releaseClaim(notificationId) {
      const current = state.notifications.get(notificationId);
      if (current) {
        state.notifications.set(notificationId, current.releaseClaim());
      }
    },
    async acknowledgeByAlertId(alertId, at) {
      for (const [id, item] of state.notifications) {
        if (item.alert_id === alertId) {
          state.notifications.set(id, item.acknowledge(at));
        }
      }
    },
    async search({ filters = {}, page = 0, size = 20, after = null }) {
      const all = [...state.notifications.values()]
        .filter((item) => {
          if (filters.recipient_role && item.recipient_role !== filters.recipient_role) {
            return false;
          }
          if (filters.type && item.type !== filters.type) {
            return false;
          }
          if (filters.severity && item.severity !== filters.severity) {
            return false;
          }
          if (filters.delivery_status && item.delivery_status !== filters.delivery_status) {
            return false;
          }
          if (
            filters.acknowledgement_status &&
            item.acknowledgement_status !== filters.acknowledgement_status
          ) {
            return false;
          }
          if (filters.reference_id && item.reference_id !== filters.reference_id) {
            return false;
          }
          if (filters.date_from && item.created_at < filters.date_from) {
            return false;
          }
          if (filters.date_to && item.created_at > filters.date_to) {
            return false;
          }
          return true;
        })
        .sort(compareListOrder);
      const bySeverity = Object.fromEntries(SEVERITY_VALUES.map((value) => [value, 0]));
      const byDelivery = Object.fromEntries(DELIVERY_STATUS_VALUES.map((value) => [value, 0]));
      const byAcknowledgement = Object.fromEntries(
        ACKNOWLEDGEMENT_STATUS_VALUES.map((value) => [value, 0]),
      );
      for (const item of all) {
        bySeverity[item.severity] += 1;
        byDelivery[item.delivery_status] += 1;
        byAcknowledgement[item.acknowledgement_status] += 1;
      }
      const remaining = after
        ? all.filter((item) => isAfterCursor(item, after))
        : all.slice(page * size);
      return {
        items: remaining.slice(0, size),
        has_more: remaining.length > size,
        total: all.length,
        summary: {
          by_severity: bySeverity,
          by_delivery_status: byDelivery,
          by_acknowledgement_status: byAcknowledgement,
        },
      };
    },
    async countAll() {
      return state.notifications.size;
    },
    async countBySeverity() {
      const result = Object.fromEntries(SEVERITY_VALUES.map((value) => [value, 0]));
      for (const item of state.notifications.values()) {
        result[item.severity] += 1;
      }
      return result;
    },
    async countByDeliveryStatus() {
      const result = Object.fromEntries(DELIVERY_STATUS_VALUES.map((value) => [value, 0]));
      for (const item of state.notifications.values()) {
        result[item.delivery_status] += 1;
      }
      return result;
    },
  };

  const processedEvents = {
    async exists(eventId) {
      return state.processedEvents.has(eventId);
    },
    async create(record) {
      state.processedEvents.set(record.event_id, record);
    },
  };

  const outboxEvents = {
    async create(record) {
      state.outboxEvents.set(record.event_id, record);
    },
    async findById(eventId) {
      return state.outboxEvents.get(eventId) ?? null;
    },
    async claimBatch(now, limit, leaseMs) {
      const due = [...state.outboxEvents.values()]
        .filter(
          (record) =>
            record.status === 'PENDING' &&
            record.next_attempt_at !== null &&
            record.next_attempt_at.getTime() <= now.getTime(),
        )
        .sort((left, right) => left.next_attempt_at - right.next_attempt_at)
        .slice(0, limit);
      const claimed = [];
      for (const record of due) {
        const updated = {
          ...record,
          publish_attempts: (record.publish_attempts ?? 0) + 1,
          next_attempt_at: new Date(now.getTime() + leaseMs),
        };
        state.outboxEvents.set(record.event_id, updated);
        claimed.push(updated);
      }
      return claimed;
    },
    async markPublished(eventId, publishedAt) {
      const record = state.outboxEvents.get(eventId);
      if (record) {
        state.outboxEvents.set(eventId, {
          ...record,
          status: 'PUBLISHED',
          published_at: publishedAt,
          next_attempt_at: null,
        });
      }
    },
    async markFailed(eventId, nextAttemptAt) {
      const record = state.outboxEvents.get(eventId);
      if (record) {
        state.outboxEvents.set(eventId, { ...record, next_attempt_at: nextAttemptAt });
      }
    },
    async markDead(eventId, deadAt) {
      const record = state.outboxEvents.get(eventId);
      if (record) {
        state.outboxEvents.set(eventId, {
          ...record,
          status: 'DEAD',
          dead_at: deadAt,
          next_attempt_at: null,
        });
      }
    },
    async countByStatus(status) {
      return [...state.outboxEvents.values()].filter((record) => record.status === status).length;
    },
  };

  const notificationRecipients = {
    async findByRole(role) {
      return state.notificationRecipients.get(role) ?? null;
    },
    async save(recipient) {
      state.notificationRecipients.set(recipient.role, recipient);
    },
  };

  const driverContacts = {
    async findById(driverId) {
      return state.driverContacts.get(driverId) ?? null;
    },
    async save(contact) {
      state.driverContacts.set(contact.driver_id, contact);
    },
    async upsertFromEvent({
      driver_id: driverId,
      email,
      event_type: eventType,
      updated_at,
      updated_by,
    }) {
      if (!driverId || !email) {
        return null;
      }
      const current = state.driverContacts.get(driverId) ?? null;
      if (current && current.source === DriverContactSource.ADMIN) {
        return current;
      }
      const updated = {
        driver_id: driverId,
        email,
        active: current?.active ?? true,
        source: DriverContactSource.EVENT,
        updated_at,
        updated_by: updated_by ?? eventType ?? null,
      };
      state.driverContacts.set(driverId, updated);
      return updated;
    },
    async upsertFromDirectory({ driver_id: driverId, email, updated_at, updated_by }) {
      if (!driverId || !email) {
        return null;
      }
      const current = state.driverContacts.get(driverId) ?? null;
      if (current && (current.source === DriverContactSource.ADMIN || current.active !== true)) {
        return current;
      }
      const updated = {
        driver_id: driverId,
        email,
        active: true,
        source: DriverContactSource.API,
        updated_at,
        updated_by: updated_by ?? 'reference-api',
      };
      state.driverContacts.set(driverId, updated);
      return updated;
    },
  };

  const vehicleCatalog = {
    async findById(vehicleId) {
      return state.vehicleCatalog.get(vehicleId) ?? null;
    },
    async upsert(entry) {
      state.vehicleCatalog.set(entry.vehicle_id, entry);
    },
  };

  const driverCatalog = {
    async findById(driverId) {
      return state.driverCatalog.get(driverId) ?? null;
    },
    async save(entry) {
      state.driverCatalog.set(entry.driver_id, entry);
    },
  };

  return {
    alerts,
    notifications,
    processedEvents,
    outboxEvents,
    notificationRecipients,
    driverContacts,
    vehicleCatalog,
    driverCatalog,
  };
};

const createInMemoryUnitOfWork = (state = createInMemoryState()) => {
  const repositories = createInMemoryRepositories(state);
  return {
    state,
    repositories,
    async run(work) {
      const snapshot = {
        alerts: new Map(state.alerts),
        notifications: new Map(state.notifications),
        processedEvents: new Map(state.processedEvents),
        outboxEvents: new Map(state.outboxEvents),
      };
      try {
        return await work(repositories);
      } catch (error) {
        state.alerts = snapshot.alerts;
        state.notifications = snapshot.notifications;
        state.processedEvents = snapshot.processedEvents;
        state.outboxEvents = snapshot.outboxEvents;
        throw error;
      }
    },
  };
};

// Unidad de trabajo del flujo de referencia (G9): revierte processed_events, driver_catalog y
// driver_contacts si el trabajo falla.
const createInMemoryReferenceUnitOfWork = (state = createInMemoryState()) => {
  const repositories = createInMemoryRepositories(state);
  return {
    state,
    repositories,
    async run(work) {
      const snapshot = {
        processedEvents: new Map(state.processedEvents),
        driverCatalog: new Map(state.driverCatalog),
        driverContacts: new Map(state.driverContacts),
      };
      try {
        return await work({
          processedEvents: repositories.processedEvents,
          driverCatalog: repositories.driverCatalog,
          driverContacts: repositories.driverContacts,
        });
      } catch (error) {
        state.processedEvents = snapshot.processedEvents;
        state.driverCatalog = snapshot.driverCatalog;
        state.driverContacts = snapshot.driverContacts;
        throw error;
      }
    },
  };
};

module.exports = {
  createInMemoryReferenceUnitOfWork,
  createInMemoryState,
  createInMemoryRepositories,
  createInMemoryUnitOfWork,
};
