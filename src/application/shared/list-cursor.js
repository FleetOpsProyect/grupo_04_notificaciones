// F6-02/F6-04: cursor opaco para paginar el listado sin offset. Firestore cobra cada documento
// saltado por offset, así que una página profunda costaba hasta page * size lecturas. El cursor
// guarda la posición del último elemento entregado (created_at + notification_id como desempate,
// porque un mismo evento crea varias notificaciones con la misma fecha) y la consulta siguiente
// arranca justo después, con un costo de size lecturas sin importar la profundidad.

const MAX_CURSOR_LENGTH = 512;
const ISO_INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const NOTIFICATION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

const encodeListCursor = (notification) =>
  Buffer.from(
    JSON.stringify({
      t: notification.created_at.toISOString(),
      id: notification.notification_id,
    }),
    'utf8',
  ).toString('base64url');

/**
 * Devuelve `{ created_at, notification_id }` o `null` si el texto no es un cursor emitido por
 * este servicio. No lanza: la validación HTTP decide el código de error.
 */
const decodeListCursor = (value) => {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_CURSOR_LENGTH) {
    return null;
  }
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    return null;
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }
  const { t: instant, id } = payload;
  if (typeof instant !== 'string' || !ISO_INSTANT_PATTERN.test(instant)) {
    return null;
  }
  if (typeof id !== 'string' || !NOTIFICATION_ID_PATTERN.test(id)) {
    return null;
  }
  const createdAt = new Date(instant);
  if (Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== instant) {
    return null;
  }
  return { created_at: createdAt, notification_id: id };
};

/** Orden del listado: created_at descendente y, a igual fecha, notification_id descendente. */
const compareListOrder = (left, right) => {
  const byDate = right.created_at.getTime() - left.created_at.getTime();
  if (byDate !== 0) {
    return byDate;
  }
  if (left.notification_id === right.notification_id) {
    return 0;
  }
  return left.notification_id < right.notification_id ? 1 : -1;
};

/** true si `notification` va estrictamente después de la posición del cursor. */
const isAfterCursor = (notification, cursor) =>
  compareListOrder(notification, {
    created_at: cursor.created_at,
    notification_id: cursor.notification_id,
  }) > 0;

module.exports = {
  MAX_CURSOR_LENGTH,
  encodeListCursor,
  decodeListCursor,
  compareListOrder,
  isAfterCursor,
};
