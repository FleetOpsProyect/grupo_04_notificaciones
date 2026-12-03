const {
  createFirestoreRecipientDirectory,
  RECIPIENT_DIRECTORY_CACHE_TTL_MS,
} = require('../../src/adapters/out/firestore/firestore-recipient.directory');
const { RecipientRole } = require('../../src/domain/enums');

const FALLBACK_RECIPIENTS = {
  FLEET_ADMINISTRATOR: 'admin-env@example.com',
  MAINTENANCE_TECHNICIAN: 'tecnico-env@example.com',
  MANAGEMENT: 'gerencia-env@example.com',
};

const createHarness = ({
  findByRole = jest.fn().mockResolvedValue(null),
  findById = jest.fn().mockResolvedValue(null),
  fallbackRecipients = FALLBACK_RECIPIENTS,
  ttlMs,
} = {}) => {
  let current = new Date('2026-11-26T12:00:00.000Z');
  const clock = { now: () => new Date(current.getTime()) };
  const logger = { warn: jest.fn() };
  const directory = createFirestoreRecipientDirectory({
    notificationRecipientRepository: { findByRole },
    driverContactRepository: { findById },
    fallbackRecipients,
    clock,
    ttlMs,
    logger,
  });

  return {
    directory,
    findByRole,
    findById,
    logger,
    advance(ms) {
      current = new Date(current.getTime() + ms);
    },
  };
};

describe('FirestoreRecipientDirectory', () => {
  test('resuelve un rol fijo activo desde Firestore', async () => {
    const findByRole = jest.fn().mockResolvedValue({
      role: RecipientRole.FLEET_ADMINISTRATOR,
      email: 'admin-firestore@example.com',
      active: true,
    });
    const { directory } = createHarness({ findByRole });

    await expect(directory.resolve(RecipientRole.FLEET_ADMINISTRATOR, {})).resolves.toBe(
      'admin-firestore@example.com',
    );
    expect(findByRole).toHaveBeenCalledWith(RecipientRole.FLEET_ADMINISTRATOR);
  });

  test('usa el fallback de entorno cuando el rol está inactivo', async () => {
    const findByRole = jest.fn().mockResolvedValue({
      role: RecipientRole.MAINTENANCE_TECHNICIAN,
      email: 'tecnico-firestore@example.com',
      active: false,
    });
    const { directory } = createHarness({ findByRole });

    await expect(directory.resolve(RecipientRole.MAINTENANCE_TECHNICIAN, {})).resolves.toBe(
      'tecnico-env@example.com',
    );
  });

  test('usa el fallback de entorno cuando el rol no existe', async () => {
    const { directory } = createHarness();

    await expect(directory.resolve(RecipientRole.MANAGEMENT, {})).resolves.toBe(
      'gerencia-env@example.com',
    );
  });

  test('retorna null cuando no hay rol ni fallback de entorno', async () => {
    const { directory } = createHarness({
      fallbackRecipients: { MANAGEMENT: null },
    });

    await expect(directory.resolve(RecipientRole.MANAGEMENT, {})).resolves.toBeNull();
  });

  test('usa el fallback de entorno si Firestore falla', async () => {
    const error = Object.assign(new Error('firestore caído'), { name: 'Unavailable', code: 14 });
    const findByRole = jest.fn().mockRejectedValue(error);
    const { directory, logger } = createHarness({ findByRole });

    await expect(directory.resolve(RecipientRole.FLEET_ADMINISTRATOR, {})).resolves.toBe(
      'admin-env@example.com',
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        recipient_role: RecipientRole.FLEET_ADMINISTRATOR,
        error_name: 'Unavailable',
        error_code: 14,
      }),
      expect.stringContaining('fallback'),
    );
  });

  test('cachea la resolución de rol durante 30 segundos', async () => {
    const findByRole = jest
      .fn()
      .mockResolvedValueOnce({
        role: RecipientRole.FLEET_ADMINISTRATOR,
        email: 'primero@example.com',
        active: true,
      })
      .mockResolvedValueOnce({
        role: RecipientRole.FLEET_ADMINISTRATOR,
        email: 'segundo@example.com',
        active: true,
      });
    const { directory, advance } = createHarness({ findByRole });

    await expect(directory.resolve(RecipientRole.FLEET_ADMINISTRATOR, {})).resolves.toBe(
      'primero@example.com',
    );
    await expect(directory.resolve(RecipientRole.FLEET_ADMINISTRATOR, {})).resolves.toBe(
      'primero@example.com',
    );
    expect(findByRole).toHaveBeenCalledTimes(1);

    advance(RECIPIENT_DIRECTORY_CACHE_TTL_MS - 1);
    await expect(directory.resolve(RecipientRole.FLEET_ADMINISTRATOR, {})).resolves.toBe(
      'primero@example.com',
    );
    expect(findByRole).toHaveBeenCalledTimes(1);

    advance(1);
    await expect(directory.resolve(RecipientRole.FLEET_ADMINISTRATOR, {})).resolves.toBe(
      'segundo@example.com',
    );
    expect(findByRole).toHaveBeenCalledTimes(2);
  });

  test('prioriza el snapshot de la notificación sobre Firestore', async () => {
    const { directory, findByRole, findById } = createHarness();

    await expect(
      directory.resolve(RecipientRole.FLEET_ADMINISTRATOR, {
        recipient_email: 'snapshot@example.com',
      }),
    ).resolves.toBe('snapshot@example.com');
    await expect(
      directory.resolve(RecipientRole.DRIVER, {
        recipient_email: 'driver-snapshot@example.com',
        recipient_user_id: 'drv-1',
      }),
    ).resolves.toBe('driver-snapshot@example.com');
    expect(findByRole).not.toHaveBeenCalled();
    expect(findById).not.toHaveBeenCalled();
  });

  test('EMPLOYEE usa el correo del evento y no consulta Firestore', async () => {
    const { directory, findByRole, findById } = createHarness();

    await expect(
      directory.resolve(RecipientRole.EMPLOYEE, { recipient_email: 'empleado@example.com' }),
    ).resolves.toBe('empleado@example.com');
    await expect(directory.resolve(RecipientRole.EMPLOYEE, {})).resolves.toBeNull();
    expect(findByRole).not.toHaveBeenCalled();
    expect(findById).not.toHaveBeenCalled();
  });

  test('resuelve un conductor activo desde driver_contacts', async () => {
    const findById = jest.fn().mockResolvedValue({
      driver_id: 'drv-1',
      email: 'conductor@example.com',
      active: true,
    });
    const { directory } = createHarness({ findById });

    await expect(
      directory.resolve(RecipientRole.DRIVER, { recipient_user_id: 'drv-1' }),
    ).resolves.toBe('conductor@example.com');
    expect(findById).toHaveBeenCalledWith('drv-1');
  });

  test('un conductor inactivo no usa fallback de entorno', async () => {
    const findById = jest.fn().mockResolvedValue({
      driver_id: 'drv-1',
      email: 'conductor@example.com',
      active: false,
    });
    const { directory } = createHarness({ findById });

    await expect(
      directory.resolve(RecipientRole.DRIVER, { recipient_user_id: 'drv-1' }),
    ).resolves.toBeNull();
  });

  test('un conductor inexistente o sin id retorna null', async () => {
    const { directory } = createHarness();

    await expect(
      directory.resolve(RecipientRole.DRIVER, { recipient_user_id: 'drv-inexistente' }),
    ).resolves.toBeNull();
    await expect(directory.resolve(RecipientRole.DRIVER, {})).resolves.toBeNull();
  });

  test('un fallo de Firestore al resolver conductor retorna null', async () => {
    const findById = jest.fn().mockRejectedValue(new Error('firestore caído'));
    const { directory, logger } = createHarness({ findById });

    await expect(
      directory.resolve(RecipientRole.DRIVER, { recipient_user_id: 'drv-1' }),
    ).resolves.toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ driver_id: 'drv-1', error_name: 'Error' }),
      expect.stringContaining('fallback'),
    );
  });

  test('cachea la resolución de conductor durante 30 segundos', async () => {
    const findById = jest
      .fn()
      .mockResolvedValueOnce({ driver_id: 'drv-1', email: 'uno@example.com', active: true })
      .mockResolvedValueOnce({ driver_id: 'drv-1', email: 'dos@example.com', active: true });
    const { directory, advance } = createHarness({ findById });

    await directory.resolve(RecipientRole.DRIVER, { recipient_user_id: 'drv-1' });
    await directory.resolve(RecipientRole.DRIVER, { recipient_user_id: 'drv-1' });
    expect(findById).toHaveBeenCalledTimes(1);

    advance(RECIPIENT_DIRECTORY_CACHE_TTL_MS);
    await expect(
      directory.resolve(RecipientRole.DRIVER, { recipient_user_id: 'drv-1' }),
    ).resolves.toBe('dos@example.com');
    expect(findById).toHaveBeenCalledTimes(2);
  });
});
