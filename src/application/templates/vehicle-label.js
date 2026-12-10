/**
 * Regla de presentación de vehículos: `display ?? id`.
 * - Asunto: solo la placa (o el UUID si no hay datos).
 * - Mensaje: placa con marca y modelo, p. ej. "ABC123 (Renault Logan)".
 */
const vehicleLabel = (display, vehicleId) => display?.plate ?? vehicleId;

const vehicleDetail = (display, vehicleId) => {
  if (!display?.plate) {
    return vehicleId;
  }
  const description = [display.brand, display.model].filter(Boolean).join(' ');
  return description ? `${display.plate} (${description})` : display.plate;
};

module.exports = { vehicleLabel, vehicleDetail };
