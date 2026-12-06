const {
  listQuerySchema,
  manualNotificationSchema,
  parseBody,
  parseParameters,
} = require('../../src/adapters/in/http/schemas/notification.schemas');
const { InvalidDataError, InvalidParametersError } = require('../../src/domain/errors');

const manualBody = {
  type: 'GENERAL',
  severity: 'INFO',
  recipient_role: 'MANAGEMENT',
  message: 'Mensaje',
};

describe('esquemas HTTP con texto UTF-16 mal formado (F6-08)', () => {
  test('el listado rechaza reference_id con surrogate no emparejado', () => {
    let caught;
    try {
      parseParameters(listQuerySchema, { reference_id: 'f6-\ud800' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(InvalidParametersError);
    expect(caught.errors).toContainEqual({ campo: 'reference_id', codigo: 'INVALID_UNICODE' });
  });

  test('el cuerpo manual conserva los códigos de Zod para otros errores', () => {
    let caught;
    try {
      parseBody(manualNotificationSchema, { ...manualBody, message: '' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(InvalidDataError);
    expect(caught.errors).toContainEqual({ campo: 'message', codigo: 'too_small' });
  });

  test('el cuerpo manual acepta texto bien formado con pares surrogate', () => {
    expect(
      parseBody(manualNotificationSchema, { ...manualBody, reference_id: 'REF-\u{1F69A}' }),
    ).toMatchObject({ reference_id: 'REF-\u{1F69A}' });
  });
});
