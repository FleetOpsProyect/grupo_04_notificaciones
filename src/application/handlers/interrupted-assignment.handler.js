const { z } = require('zod');
const { Type, Severity, RecipientRole } = require('../../domain/enums');
const {
  isValidRecipientEmail,
  normalizeRecipientEmail,
} = require('../../domain/value-objects/recipient-email');
const { createNotificationPlan } = require('../shared/notification-plan');
const {
  buildAssignmentInterruptedTemplate,
} = require('../templates/assignment-interrupted.template');
const { parseEventData } = require('./event-data');
const { identifier, optionalIdentifier, emailText } = require('./event-fields');

const eventType = 'interrupted_assignment_event';
const assignmentDataSchema = z
  .object({
    assignment_id: identifier,
    vehicle_id: identifier,
    driver_id: identifier,
    employee_id: identifier,
    employee_email: emailText.refine((value) => isValidRecipientEmail(value), {
      message: 'employee_email debe ser un correo válido',
    }),
    incident_id: identifier,
    reassignment_result: z.enum(['MANUAL_REQUIRED', 'AUTOMATIC_SUCCESSFUL', 'AUTOMATIC_FAILED']),
    new_assignment_id: optionalIdentifier,
  })
  .passthrough();

const references = (envelope) => {
  const data = parseEventData(assignmentDataSchema, envelope.data, eventType);
  return { vehicle_id: data.vehicle_id, new_assignment_id: data.new_assignment_id ?? null };
};

const buildPlan = (envelope, context = {}) => {
  const data = parseEventData(assignmentDataSchema, envelope.data, eventType);
  const recipientEmail = normalizeRecipientEmail(data.employee_email);
  const severity =
    data.reassignment_result === 'AUTOMATIC_SUCCESSFUL' ? Severity.INFO : Severity.WARNING;
  const template = buildAssignmentInterruptedTemplate({
    assignmentId: data.assignment_id,
    incidentId: data.incident_id,
    reassignmentResult: data.reassignment_result,
    newAssignmentId: data.new_assignment_id,
    vehicle: context.display?.vehicle ?? null,
    newAssignmentVehicle: data.new_assignment_id
      ? (context.display?.newAssignmentVehicle ?? null)
      : null,
  });
  return createNotificationPlan({
    alert: {
      source_event_type: eventType,
      event_id: envelope.event_id,
      type: Type.ASSIGNMENT,
      severity,
      reference_id: data.assignment_id,
    },
    notifications: [
      {
        recipient_role: RecipientRole.EMPLOYEE,
        recipient_user_id: data.employee_id ?? null,
        recipient_email: recipientEmail,
        subject: template.subject,
        message: template.message,
        reference_id: data.assignment_id,
      },
    ],
  });
};

module.exports = { eventType, buildPlan, references, assignmentDataSchema };
