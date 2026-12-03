const { z } = require('zod');
const { isIsoDateTime } = require('../shared/time');

const identifier = z.string().trim().min(1).max(128);
const optionalIdentifier = identifier.optional();
const shortText = z.string().trim().min(1).max(100);
const optionalShortText = shortText.optional();
const mediumText = z.string().trim().min(1).max(200);
const optionalMediumText = mediumText.optional();
const emailText = z.string().trim().min(1).max(254);
const optionalEmailText = emailText.optional();

const numericString = (value) =>
  typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
const requiredNumber = z.preprocess(numericString, z.number());
const requiredInteger = z.preprocess(numericString, z.number().int());
const requiredNonNegativeInteger = z.preprocess(numericString, z.number().int().min(0));

const isoDate = (message) =>
  z
    .string()
    .trim()
    .max(100)
    .refine((value) => !Number.isNaN(Date.parse(value)), { message });
const optionalIsoDate = (message) => isoDate(message).optional();

const ISO_CALENDAR_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const isValidCalendarDate = (value) => {
  if (!ISO_CALENDAR_DATE_PATTERN.test(value)) {
    return false;
  }
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
};
const isStrictIsoDate = (value) =>
  isValidCalendarDate(value) || (isIsoDateTime(value) && isValidCalendarDate(value.slice(0, 10)));
const isoDateStrict = (message) =>
  z
    .string()
    .trim()
    .max(100)
    .refine((value) => isStrictIsoDate(value), { message });

module.exports = {
  identifier,
  optionalIdentifier,
  shortText,
  optionalShortText,
  mediumText,
  optionalMediumText,
  emailText,
  optionalEmailText,
  requiredNumber,
  requiredInteger,
  requiredNonNegativeInteger,
  isoDate,
  optionalIsoDate,
  isoDateStrict,
};
