/**
 * OutboxEventRepository: create(record), claimBatch(now, limit, leaseMs),
 * markPublished(eventId, publishedAt), markFailed(eventId, nextAttemptAt),
 * markDead(eventId, deadAt), countByStatus(status).
 * Se usa dentro de la transacción de negocio para eventos propios.
 *
 * markDead persiste el estado terminal DEAD (con dead_at y next_attempt_at=null)
 * sin borrar el registro; claimBatch solo reclama PENDING, por lo que un DEAD
 * no se vuelve a intentar. "Dead letter" = estado terminal en Firestore.
 */
module.exports = {};
