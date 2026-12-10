const { ReferenceDataError, ReferenceErrorCode, isAbortError } = require('./reference-data.errors');

const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const SHORT_TOKEN_THRESHOLD_MS = 2 * REFRESH_MARGIN_MS;

/**
 * Token OAuth2 client_credentials de Cognito, cacheado en memoria (nunca persistido ni logueado).
 * - Se reutiliza hasta 5 minutos antes de expirar (la mitad de la vida si dura menos de 10 min).
 * - Single-flight: peticiones concurrentes comparten la misma solicitud de token.
 */
const createM2mTokenProvider = ({
  tokenUrl,
  clientId,
  clientSecret,
  timeoutMs = 1000,
  fetchImpl = globalThis.fetch,
  clock = { now: () => new Date() },
  logger = null,
}) => {
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  let cached = null;
  let inFlight = null;

  const computeExpiry = (expiresInSeconds, nowMs) => {
    const lifetimeMs = Number(expiresInSeconds) * 1000;
    const usableMs =
      lifetimeMs > SHORT_TOKEN_THRESHOLD_MS ? lifetimeMs - REFRESH_MARGIN_MS : lifetimeMs / 2;
    return nowMs + usableMs;
  };

  const requestToken = async () => {
    let response;
    try {
      response = await fetchImpl(tokenUrl, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: 'grant_type=client_credentials',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new ReferenceDataError('No fue posible obtener el token M2M', {
        code: isAbortError(error) ? ReferenceErrorCode.TIMEOUT : ReferenceErrorCode.NETWORK_ERROR,
        service: 'token',
      });
    }

    if (!response.ok) {
      logger?.error({ service: 'token', status: response.status }, 'Cognito rechazó el token M2M');
      throw new ReferenceDataError('Cognito rechazó la solicitud de token', {
        code:
          response.status === 400 || response.status === 401
            ? ReferenceErrorCode.UNAUTHORIZED
            : ReferenceErrorCode.TOKEN_ERROR,
        service: 'token',
        status: response.status,
      });
    }

    let body;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    const accessToken = body?.access_token;
    const expiresIn = Number(body?.expires_in);
    if (typeof accessToken !== 'string' || accessToken === '' || !(expiresIn > 0)) {
      throw new ReferenceDataError('Respuesta de token inválida', {
        code: ReferenceErrorCode.INVALID_RESPONSE,
        service: 'token',
      });
    }
    return { accessToken, expiresAt: computeExpiry(expiresIn, clock.now().getTime()) };
  };

  const getToken = async () => {
    if (cached && cached.expiresAt > clock.now().getTime()) {
      return cached.accessToken;
    }
    if (!inFlight) {
      inFlight = requestToken()
        .then((token) => {
          cached = token;
          return token.accessToken;
        })
        .finally(() => {
          inFlight = null;
        });
    }
    return inFlight;
  };

  // Solo invalida si el token rechazado es el vigente: evita descartar uno recién renovado.
  const invalidate = (token) => {
    if (cached && (token === undefined || cached.accessToken === token)) {
      cached = null;
    }
  };

  return { getToken, invalidate };
};

module.exports = { createM2mTokenProvider, REFRESH_MARGIN_MS };
