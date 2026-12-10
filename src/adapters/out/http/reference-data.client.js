const CircuitBreaker = require('opossum');
const { getCorrelationId } = require('../../../observability/request-context');
const { ReferenceDataError, ReferenceErrorCode, isAbortError } = require('./reference-data.errors');

const SERVICES = Object.freeze({
  vehicles: 'vehicles',
  drivers: 'drivers',
  assignments: 'assignments',
});

const text = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

// Proyecciones: solo los campos que Notificaciones usa. Nunca phone ni document_number.
const projectVehicle = (body) => ({
  vehicle_id: text(body?.vehicle_id),
  plate: text(body?.plate),
  brand: text(body?.brand),
  model: text(body?.model),
  status: text(body?.status),
  deleted: body?.deleted === true,
});

const projectDriver = (body) => ({
  id: text(body?.id),
  full_name: text(body?.full_name),
  email: text(body?.email),
  status: text(body?.status),
});

// Listado de G9 para el backfill: agrega full_name; sigue sin phone ni document_number.
const projectDriverSummary = (body) => ({
  id: text(body?.id),
  full_name: text(body?.full_name),
  email: text(body?.email),
  status: text(body?.status),
});

const toNonNegativeInteger = (value, fallback) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
};

const projectDriverPage = (body) => {
  const content = Array.isArray(body?.content) ? body.content : [];
  return {
    items: content.map(projectDriverSummary).filter((item) => item.id),
    page: toNonNegativeInteger(body?.page, null),
    size: toNonNegativeInteger(body?.size, null),
    total: toNonNegativeInteger(body?.total, null),
  };
};

const projectAssignment = (body) => ({
  id: text(body?.id),
  vehicle_id: text(body?.vehicle_id),
  driver_id: text(body?.driver_id),
  status: text(body?.status),
});

const discardBody = async (response) => {
  try {
    await response.body?.cancel?.();
  } catch {
    // El cuerpo no se usa; un fallo al descartarlo no cambia el resultado.
  }
};

/**
 * Cliente HTTP de solo lectura hacia G7/G9/G2 a través del API Gateway con token M2M.
 * - 404 → null; 403 → renueva el token y reintenta una sola vez.
 * - 401, 5xx, timeout, red → ReferenceDataError (el llamador hace fallback).
 * - Un Circuit Breaker por servicio; no envía X-Gateway-Secret ni loguea tokens o cuerpos.
 */
const createReferenceDataClient = ({
  apiGatewayUrl,
  tokenProvider,
  timeoutMs = 1000,
  circuitBreakerThreshold = 5,
  circuitBreakerResetMs = 30000,
  fetchImpl = globalThis.fetch,
  metrics = null,
  logger = null,
}) => {
  const baseUrl = String(apiGatewayUrl).replace(/\/+$/, '');

  const countRequest = (service, result) => {
    metrics?.referenceHttpRequests?.inc({ service, result });
  };

  const send = async (url, token, signal) => {
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    };
    const correlationId = getCorrelationId();
    if (correlationId) {
      headers['X-Correlation-Id'] = correlationId;
    }
    const signals = [AbortSignal.timeout(timeoutMs)];
    if (signal) {
      signals.push(signal);
    }
    return fetchImpl(url, { method: 'GET', headers, signal: AbortSignal.any(signals) });
  };

  const execute = async (service, path, signal) => {
    const url = `${baseUrl}${path}`;
    let token = await tokenProvider.getToken();
    let response;
    try {
      response = await send(url, token, signal);
      if (response.status === 403) {
        await discardBody(response);
        tokenProvider.invalidate(token);
        token = await tokenProvider.getToken();
        response = await send(url, token, signal);
      }
    } catch (error) {
      if (error instanceof ReferenceDataError) {
        throw error;
      }
      throw new ReferenceDataError(`Fallo de red al consultar ${service}`, {
        code: isAbortError(error) ? ReferenceErrorCode.TIMEOUT : ReferenceErrorCode.NETWORK_ERROR,
        service,
      });
    }

    if (response.status === 404) {
      await discardBody(response);
      return { notFound: true };
    }
    if (!response.ok) {
      await discardBody(response);
      let code = ReferenceErrorCode.UPSTREAM_ERROR;
      if (response.status === 401) {
        tokenProvider.invalidate(token);
        code = ReferenceErrorCode.UNAUTHORIZED;
      } else if (response.status === 403) {
        code = ReferenceErrorCode.FORBIDDEN;
      }
      throw new ReferenceDataError(`${service} respondió ${response.status}`, {
        code,
        service,
        status: response.status,
      });
    }

    try {
      return { body: await response.json() };
    } catch {
      throw new ReferenceDataError(`Respuesta inválida de ${service}`, {
        code: ReferenceErrorCode.INVALID_RESPONSE,
        service,
        status: response.status,
      });
    }
  };

  const breakers = new Map();
  const breakerFor = (service) => {
    if (!breakers.has(service)) {
      const breaker = new CircuitBreaker((path, signal) => execute(service, path, signal), {
        timeout: false,
        errorThresholdPercentage: 50,
        volumeThreshold: circuitBreakerThreshold,
        resetTimeout: circuitBreakerResetMs,
        rollingCountTimeout: Math.max(circuitBreakerResetMs, 10000),
        // Un corte por presupuesto del evento (signal del llamador) no es culpa del servicio.
        errorFilter: (_error, _path, signal) => signal?.aborted === true,
      });
      const setState = (state) => metrics?.setReferenceCircuitBreakerState?.(service, state);
      breaker.on('open', () => {
        setState('open');
        logger?.warn({ service }, 'Circuit Breaker de referencia abierto');
      });
      breaker.on('halfOpen', () => setState('halfOpen'));
      breaker.on('close', () => {
        setState('closed');
        logger?.info({ service }, 'Circuit Breaker de referencia cerrado');
      });
      setState('closed');
      breakers.set(service, breaker);
    }
    return breakers.get(service);
  };

  const RESULT_BY_CODE = Object.freeze({
    [ReferenceErrorCode.UNAUTHORIZED]: 'unauthorized',
    [ReferenceErrorCode.FORBIDDEN]: 'forbidden',
    [ReferenceErrorCode.TIMEOUT]: 'timeout',
    [ReferenceErrorCode.CIRCUIT_OPEN]: 'circuit_open',
  });

  const get = async (service, path, project, signal) => {
    try {
      const result = await breakerFor(service).fire(path, signal);
      if (result.notFound) {
        countRequest(service, 'not_found');
        return null;
      }
      countRequest(service, 'success');
      return project(result.body);
    } catch (error) {
      const failure =
        error?.code === 'EOPENBREAKER'
          ? new ReferenceDataError(`Circuit Breaker de ${service} abierto`, {
              code: ReferenceErrorCode.CIRCUIT_OPEN,
              service,
            })
          : error instanceof ReferenceDataError
            ? error
            : new ReferenceDataError(`Fallo inesperado al consultar ${service}`, { service });
      countRequest(service, RESULT_BY_CODE[failure.code] ?? 'error');
      throw failure;
    }
  };

  const idPath = (prefix, id) => `${prefix}/${encodeURIComponent(String(id))}`;

  return {
    getVehicle: (vehicleId, { signal } = {}) =>
      get(SERVICES.vehicles, idPath('/vehicles', vehicleId), projectVehicle, signal),
    getDriver: (driverId, { signal } = {}) =>
      get(SERVICES.drivers, idPath('/drivers', driverId), projectDriver, signal),
    // GET /drivers?page=&size= (G9 pagina desde 0). Solo lo usa el backfill de conductores.
    listDrivers: ({ page = 0, size = 100 } = {}, { signal } = {}) =>
      get(
        SERVICES.drivers,
        `/drivers?page=${encodeURIComponent(String(page))}&size=${encodeURIComponent(String(size))}`,
        projectDriverPage,
        signal,
      ),
    getAssignment: (assignmentId, { signal } = {}) =>
      get(SERVICES.assignments, idPath('/assignment', assignmentId), projectAssignment, signal),
    breakers,
  };
};

module.exports = {
  createReferenceDataClient,
  projectVehicle,
  projectDriver,
  projectDriverSummary,
  projectDriverPage,
  projectAssignment,
  SERVICES,
};
