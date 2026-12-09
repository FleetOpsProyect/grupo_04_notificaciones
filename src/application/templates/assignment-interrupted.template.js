const { vehicleDetail } = require('./vehicle-label');

const RESULT_TEXT = Object.freeze({
  MANUAL_REQUIRED: 'Debes crear una nueva solicitud de vehículo.',
  AUTOMATIC_FAILED:
    'No fue posible reasignarte un vehículo; debes crear una nueva solicitud de vehículo.',
  AUTOMATIC_SUCCESSFUL: 'Ya tienes un vehículo nuevo asignado.',
});

const buildAssignmentInterruptedTemplate = ({
  assignmentId,
  incidentId,
  reassignmentResult,
  newAssignmentId,
  vehicle = null,
  newAssignmentVehicle = null,
} = {}) => {
  const subject = '[FleetOps] Asignación interrumpida';
  let assignment = 'Tu asignación';
  if (vehicle?.plate) {
    assignment = `Tu asignación del vehículo ${vehicleDetail(vehicle)}`;
  } else if (assignmentId) {
    assignment = `Tu asignación ${assignmentId}`;
  }
  const incident = incidentId ? ` por el incidente ${incidentId}` : '';
  const resultText =
    RESULT_TEXT[reassignmentResult] ??
    'El resultado de la reasignación está pendiente de confirmar por el productor.';
  const lines = [`${assignment} fue interrumpida${incident}.`, resultText];
  if (newAssignmentVehicle?.plate) {
    lines.push(`Nuevo vehículo asignado: ${vehicleDetail(newAssignmentVehicle)}.`);
  } else if (newAssignmentId) {
    lines.push(`Nueva asignación: ${newAssignmentId}.`);
  }
  lines.push('Ingresa a FleetOps para revisar el estado de tu vehículo.');
  return { subject, message: lines.join('\n') };
};

module.exports = { buildAssignmentInterruptedTemplate };
