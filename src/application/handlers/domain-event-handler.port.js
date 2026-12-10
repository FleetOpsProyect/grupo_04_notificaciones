/**
 * Contrato de un handler de evento.
 * @typedef {{
 *   eventType: string,
 *   buildPlan: (envelope: object, context?: { display?: object }) => object | null,
 *   references?: (envelope: object) => { vehicle_id?: string|null, new_assignment_id?: string|null }
 * }} DomainEventHandler
 */
module.exports = {};
