const { DriverContactSource } = require('../../domain/enums');

/**
 * Calcula el contacto del conductor que resulta de un correo recibido por evento.
 * Devuelve null cuando no hay nada que escribir:
 * - el evento no trae correo (nunca se borra el existente);
 * - el contacto lo administra la consola (source=ADMIN).
 * No cambia `active`: activar o desactivar el envío sigue siendo decisión de la consola.
 */
const mergeEventContact = (current, { driver_id: driverId, email, updated_at, updated_by }) => {
  if (!driverId || !email) {
    return null;
  }
  if (current?.source === DriverContactSource.ADMIN) {
    return null;
  }
  if (current) {
    return {
      ...current,
      email,
      source: DriverContactSource.EVENT,
      updated_at,
      updated_by: updated_by ?? null,
    };
  }
  return {
    driver_id: driverId,
    email,
    active: true,
    source: DriverContactSource.EVENT,
    updated_at,
    updated_by: updated_by ?? null,
  };
};

module.exports = { mergeEventContact };
