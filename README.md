# FleetOps Notification Service

Arquetipo funcional del microservicio de Notificaciones de FleetOps (Grupo 04). Implementa el
núcleo de la Fase D sobre una arquitectura hexagonal: dominio y aplicación puros, adaptadores de
entrada/salida y composición explícita.

El arquetipo incluye integración y entrega continua: GitHub Actions valida calidad e integración
SQS con LocalStack, publica la imagen Docker y la despliega en EC2. Docker también se usa para
levantar LocalStack (SQS/SNS) en desarrollo y pruebas de integración.

## Requisitos

- Node.js `>=24.22.1`; CI y `.nvmrc` fijan `24.22.1`
- npm
- Firestore (emulador o proyecto administrado) para persistencia real
- Docker para LocalStack (SQS/SNS) en desarrollo y pruebas de integración

## Configuración local

```bash
npm ci
cp .env.example .env
npm start
```

Por defecto el servicio usa `EMAIL_PROVIDER=console`, por lo que no envía correos reales. Para
Firestore local configure `FIRESTORE_EMULATOR_HOST` y `FIREBASE_PROJECT_ID`.

### Correo con Gmail SMTP

Para envío real configure `EMAIL_PROVIDER=smtp` y una cuenta Gmail dedicada con verificación en dos
pasos. Genere un App Password de 16 caracteres y configúrelo en `SMTP_PASSWORD`. No use la contraseña
normal de Google ni la cuenta institucional.

```env
EMAIL_PROVIDER=smtp
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_REQUIRE_TLS=true
SMTP_USER=fleetops.notificaciones@gmail.com
SMTP_PASSWORD=<app-password>
EMAIL_FROM=fleetops.notificaciones@gmail.com
EMAIL_TIMEOUT_MS=10000
```

Gmail reescribe el `From`, por lo que `EMAIL_FROM` debe ser la misma cuenta de `SMTP_USER`. El envío
tiene límites aproximados de 500 destinatarios/día y 100 destinatarios por mensaje. Gmail SMTP **no
ofrece idempotencia**: si el proceso cae después de enviar y antes de marcar `SENT`, un reintento puede
duplicar el correo. Se acepta entrega al menos una vez y se documenta como limitación. El smoke local y en EC2 se validó el 2026-11-25.

Prueba local:

```bash
npm run email:smoke -- ivan.morales.ds@gmail.com
```

El smoke no debe ejecutarse en CI ni con credenciales reales en el repositorio.

### Integración SQS/SNS con LocalStack

La suite de integración usa Amazon SQS estándar y SNS en LocalStack.

```bash
docker compose -f docker-compose.localstack.yml up -d
npm run sqs:setup:localstack
npm run test:integration
```

`sqs:setup:localstack` crea recursos estándar. Si el `.env` local apunta a URLs de una ejecución anterior a V1.6, regenérelo con los recursos nuevos antes de ejecutar las pruebas: esas URLs ya no existen.

`npm test` omite la suite de integración. Para ejecutarla se necesita LocalStack en `AWS_ENDPOINT_URL` (por defecto `http://127.0.0.1:4566`) y las variables `SQS_*` del `.env`.

Antes de ejecutar cualquier suite de integración, detenga el servicio local (`npm run dev` o `npm start`). El consumidor y el scheduler en ejecución comparten la misma cola y proyecto de Firestore, por lo que pueden consumir eventos de prueba o despachar notificaciones pendientes y volver las pruebas intermitentes.

Publicar eventos de prueba y verificar el resultado:

```bash
npm run sqs:publish -- incident
npm run sqs:publish -- minor-incident
npm run sqs:publish -- fuel
npm run sqs:publish -- invalid-envelope
npm run firestore:event -- <event_id>
npm run firestore:cleanup -- <event_id>
```

La suite de integración SQS crea colas temporales propias, valida procesamiento, DLQ por sobre inválido, DLQ por error permanente y el paso a DLQ tras 4 recepciones fallidas.

La creación de los índices de Firestore requiere permisos de `datastore.indexes.create`:

```bash
npm run firestore:indexes
```

La suite de integración de Firestore usa el proyecto real configurado en `.env`, crea documentos con IDs únicos y los elimina al finalizar. Incluye repositorios y el flujo manual HTTP/scheduler con correo simulado:

```bash
npm run test:integration:firestore
npm run test:integration:all   # SQS y Firestore en secuencia
```

Ejecute las suites en secuencia, no en paralelo. Si el servicio local sigue activo, su scheduler puede reclamar y marcar `SENT` las notificaciones `PENDING` creadas por la prueba.

Variables relevantes:

| Variable                           | Uso                                                                                                 |
| ---------------------------------- | --------------------------------------------------------------------------------------------------- |
| `PORT`                             | Puerto HTTP, `3000` por defecto                                                                     |
| `FIREBASE_PROJECT_ID`              | Proyecto Firestore                                                                                  |
| `FIRESTORE_EMULATOR_HOST`          | Emulador local de Firestore                                                                         |
| `SQS_QUEUE_URL`, `SQS_DLQ_URL`     | Colas SQS estándar del servicio                                                                     |
| `SQS_MAX_RECEIVE_COUNT`            | Recepciones antes de DLQ, `4` por defecto                                                           |
| `EVENT_SOURCE_ALLOWLIST`           | Allowlist opcional de `source`; vacía = deshabilitada                                               |
| `SNS_NOTIFICATION_TOPIC_ARN`       | Topic SNS propio para eventos `notification_*`                                                      |
| `EMAIL_PROVIDER`                   | `console` o `smtp`                                                                                  |
| `SMTP_HOST` / `SMTP_PORT`          | Servidor SMTP; Gmail `smtp.gmail.com` / `587`                                                       |
| `SMTP_SECURE` / `SMTP_REQUIRE_TLS` | TLS; para Gmail `false` / `true`                                                                    |
| `SMTP_USER` / `SMTP_PASSWORD`      | Cuenta Gmail y App Password de 16 caracteres                                                        |
| `EMAIL_FROM`                       | Remitente; para Gmail debe ser igual a `SMTP_USER`                                                  |
| `EMAIL_RETRY_DELAYS_MS`            | Backoff de correo, por defecto `30000,120000,600000`                                                |
| `EMAIL_CB_FAILURE_THRESHOLD`       | Fallos para abrir el Circuit Breaker, `5` por defecto                                               |
| `EMAIL_RECIPIENT_DOMAIN_ALLOWLIST` | Allowlist opcional de dominios de destino; vacía = solo se rechazan destinos de origen `MANUAL`     |
| `CONSUMER_RETRY_DELAYS_MS`         | Esperas del consumidor, por defecto `2000,10000,30000`                                              |
| `DISPATCH_INTERVAL_MS`             | Frecuencia del scheduler, `10000` por defecto                                                       |
| `OUTBOX_POLL_INTERVAL_MS`          | Frecuencia del publicador Outbox, `2000` por defecto                                                |
| `OUTBOX_MAX_ATTEMPTS`              | Intentos máximos de publicación del Outbox; al agotarlos el evento pasa a `DEAD`, `4` por defecto   |
| `METRICS_REFRESH_INTERVAL_MS`      | Refresco de los gauges de cola/DLQ/outbox, `15000` por defecto                                      |
| `METRICS_QUERY_TIMEOUT_MS`         | Timeout de cada consulta de métricas, `2000` por defecto                                            |
| `RECIPIENT_*`                      | Correos de los roles fijos; **fallback** cuando `notification_recipients` no existe o está inactivo |

### Simulación local

`npm run simulate:local` ejecuta una simulación end-to-end sin productores reales. El orquestador levanta LocalStack (SQS/SNS) y el Firestore Emulator si no están corriendo, crea los recursos y siembra el directorio de destinatarios con datos ficticios (`@example.invalid`), inicia el servicio en el puerto `3100` con `EMAIL_PROVIDER=console`, publica los escenarios v8, verifica los resultados y detiene el servicio al finalizar. Solo se detienen LocalStack y el emulador si el propio orquestador los levantó.

Prerrequisitos:

- Node.js `>=24.22.1` y npm.
- Docker para LocalStack (`docker-compose.localstack.yml`).
- Java para el Firestore Emulator (la primera ejecución descarga `firebase-tools`).

Comandos:

```bash
npm ci
npm run simulate:local          # levanta infraestructura, simula y limpia
npm run simulate:local -- --keep # deja LocalStack y Firestore Emulator en ejecución
npm run simulate:reference       # igual, con enriquecimiento y eventos de G9 activados
```

Resultados esperados: `11` notificaciones `SENT` (2 de incidente grave, 1 de incidente leve, 1 de asignación, 2 de documento de conductor por vencer, 1 de documento de vehículo vencido, 2 de mantenimiento y 2 de combustible), `11` eventos de outbox `notification_created_event` en `PUBLISHED`, `+2` en `critical_alerts_pending` y `2` mensajes en la DLQ (`INVALID_ENVELOPE` e `INVALID_EVENT_DATA`). El propio orquestador falla con código distinto de cero si alguna verificación no se cumple.

`npm run simulate:reference` corre lo mismo con `REFERENCE_ENRICHMENT_ENABLED=true` y `REFERENCE_EVENTS_ENABLED=true` contra un Cognito/API Gateway falso en `127.0.0.1` (`scripts/lib/fake-reference-gateway.js`; fuera de producción las URL de referencia aceptan `http` solo hacia loopback). Además de los escenarios anteriores verifica: placa en documento y combustible, correo del conductor resuelto por G9 y guardado con `source = API`, placa de `new_assignment_id`, nombre del conductor en la licencia y el incidente, fallback al UUID con G7 respondiendo `500` sin pasar por la DLQ, los tres eventos de G9 (uno por el topic SNS), evento viejo `STALE`, duplicado, contacto `ADMIN` intacto, evento inválido en la DLQ con `INVALID_EVENT_DATA`, cero alertas por eventos de G9, el backfill y que todas las consultas llevan Bearer y ninguna `X-Gateway-Secret`.

Limpieza: el servicio se detiene siempre; use `--keep` si necesita inspeccionar las colas o el emulador después de la corrida. La simulación nunca usa el proyecto real de Firebase ni credenciales reales.

### Destinatarios dinámicos

Los correos de los roles fijos (Administrador, Técnico, Gerencia) se resuelven en la colección
`notification_recipients` de Firestore, con las variables `RECIPIENT_*` como fallback: cambiarlos por
consola no exige reiniciar el contenedor. Los contactos de conductores se resuelven con el `driver_email`
del evento o con la colección `driver_contacts` (caché alimentada por eventos; los registros con
`source = ADMIN` no se sobrescriben). El correo resuelto se guarda como **snapshot**
(`recipient_email`) al crear la notificación y el despacho lo usa; si no se resuelve, la notificación
queda `FAILED` con `RECIPIENT_NOT_CONFIGURED` sin perder la alerta.

El aviso al conductor aplica a documentos con `owner_type = DRIVER` (Administrador + conductor) y a
combustible cuando el evento trae `driver_id`. Los incidentes no notifican al conductor y la asignación
interrumpida sigue notificando al empleado con `employee_email` (guarda `recipient_user_id = employee_id`).

### Enriquecimiento de referencias (G7/G9/G2)

Con `REFERENCE_ENRICHMENT_ENABLED=true` el servicio consulta, solo con `GET` y a través del API Gateway,
datos que los eventos no traen. Usa un token M2M de Cognito (`client_credentials`), que guarda en
memoria y renueva 5 minutos antes de que venza:

- **Vehículos (G7, `GET /vehicles/{id}`):** la placa va en el asunto y `placa (marca modelo)` en el
  mensaje de combustible, incidentes, mantenimiento, documentos de vehículo y asignación interrumpida.
  La caché es `vehicle_catalog/{vehicle_id}` en Firestore (TTL `REFERENCE_VEHICLE_CACHE_TTL_MS`), más
  una caché en memoria.
- **Asignación nueva (G2, `GET /assignment/{id}`):** con `new_assignment_id` se obtiene el `vehicle_id`
  y su placa.
- **Nombre del conductor (G9):** en documentos de conductor e incidentes el texto muestra el
  `full_name` en lugar del `driver_id`. Se lee primero de `driver_catalog` (lo mantienen los eventos
  de G9 y el backfill) y, si no está, de `GET /drivers/{id}`; sin nombre se conserva el UUID. El
  mensaje de incidente ya no incluye el id de asignación.
- **Correo del conductor (G9, `GET /drivers/{id}`):** solo si el evento no trae `driver_email` y no
  hay correo en `driver_contacts`. Aplica también a `POST /notifications` con rol `DRIVER`. El correo
  se guarda en `driver_contacts` con `source = API` y se refresca pasado
  `REFERENCE_DRIVER_CACHE_TTL_MS`. Los contactos `ADMIN` no se sobrescriben y, si un contacto está
  desactivado (`active = false`), no se consulta G9.

El enriquecimiento es un complemento y no una dependencia crítica:

- Cada consulta tiene timeout (`REFERENCE_HTTP_TIMEOUT_MS`), hay un Circuit Breaker por servicio y
  todo el evento tiene un presupuesto total (`REFERENCE_ENRICHMENT_BUDGET_MS`).
- Si G7/G9/G2 fallan, la notificación se crea como antes (UUID en el texto, o `FAILED` /
  `400 RECIPIENT_NOT_CONFIGURED` si no hay correo) y el evento **no** va a la DLQ.
- Las consultas ocurren fuera de la transacción y no se hacen para eventos inválidos ni duplicados.
- Con el flag apagado no se crea ningún cliente HTTP y el comportamiento es idéntico al anterior.
- `API_GATEWAY_URL`, `M2M_TOKEN_URL`, `M2M_CLIENT_ID` y `M2M_CLIENT_SECRET` solo son obligatorias con
  el flag activo.
- Métricas: `reference_http_requests_total`, `reference_cache_total`,
  `reference_enrichment_fallback_total`, `recipient_email_resolution_total` y
  `reference_circuit_breaker_state`.
- No se envía `X-Gateway-Secret` a otros servicios. No se guardan ni registran en logs `phone`,
  `document_number`, tokens ni secretos.

### Eventos de conductores de G9 (referencia)

Con `REFERENCE_EVENTS_ENABLED=true`, los eventos `driver_activated_event`, `driver_blocked_event` y
`driver_updated_event` que llegan por la misma `notifications_queue` (suscrita a
`fleetops_driver_events`) actualizan datos de referencia **sin crear alertas, notificaciones ni
eventos de outbox**. Con el flag apagado se ignoran como antes.

- En una sola transacción: deduplicación por `processed_events`, `driver_catalog/{driver_id}`
  (`full_name`, `active` aproximado: `activated` = `true`, `blocked` = `false`, `updated` lo conserva;
  `last_event_*`) y `driver_contacts` con `source = EVENT`.
- `email` es opcional en el evento: si falta o es inválido, se conserva el correo guardado. Los
  contactos `ADMIN` no se sobrescriben y `active` del contacto no cambia (lo decide la consola).
- Un evento con `occurred_at` anterior al último aplicado solo se marca procesado (`stale`).
- Un dato inválido va a `notifications_dlq` (`INVALID_EVENT_DATA`); los fallos de Firestore se
  reintentan como el resto de eventos. No requiere credenciales M2M.
- Métrica: `reference_events_processed_total{event_type,result}` (`PROCESSED`, `DUPLICATE`, `STALE`).
- Backfill único para los conductores que no cambien: `npm run backfill:drivers -- --dry-run` y luego
  sin `--dry-run` (en la EC2: `docker exec <contenedor> node scripts/backfill-driver-contacts.js`).
  Recorre `GET /drivers` con el token M2M, escribe `driver_catalog` y `driver_contacts`
  (`source = API`), no pisa `ADMIN` ni contactos desactivados y es idempotente.

## Endpoints

| Método | Ruta                                 | Descripción                                                                |
| ------ | ------------------------------------ | -------------------------------------------------------------------------- |
| `POST` | `/notifications`                     | Crea alerta y notificación manual; admite `DRIVER` con `recipient_user_id` |
| `GET`  | `/notifications/status`              | Conteos agregados                                                          |
| `GET`  | `/notifications`                     | Listado con filtros (incluye `DRIVER`), paginación y resumen               |
| `GET`  | `/notifications/:id`                 | Detalle con `recipient_user_id` y correo enmascarado                       |
| `PUT`  | `/notifications/:id/acknowledgement` | Reconocimiento idempotente                                                 |
| `GET`  | `/health`                            | Liveness                                                                   |
| `GET`  | `/ready`                             | Readiness; `503` solo si Firestore falla                                   |
| `GET`  | `/metrics`                           | Métricas Prometheus                                                        |
| `GET`  | `/api-docs`                          | Swagger UI si `ENABLE_SWAGGER=true`; deshabilitado por defecto             |

Para `recipient_role = DRIVER`, `POST /notifications` exige `recipient_user_id` (driver_id) y resuelve el
correo **solo** desde `driver_contacts`; sin correo resoluble (contacto inexistente, inactivo o sin
correo) responde `400` con un mensaje genérico y `errores[{campo: recipient_user_id, codigo:
RECIPIENT_NOT_CONFIGURED}]`. La diferencia `201`/`400` revela si el conductor tiene contacto: es un
efecto colateral aceptado (F6-05); el correo solo se muestra enmascarado, el rate limiting se delega
al API Gateway y los rechazos se cuentan en `manual_notifications_rejected_total{reason}` y se
registran con `correlation_id`, sin `driver_id` ni correo. `recipient_email` ya no se acepta en ningún rol: si se envía, responde
`400` con `RECIPIENT_EMAIL_NOT_ALLOWED` y no se crea la notificación (corrección F7 de
`STRIX-02/F6-01`). Los demás roles no aceptan `recipient_user_id`, y `EMPLOYEE` sigue rechazado.

Como defensa en profundidad, el puerto de correo aplica una política de destinatarios: sin
`EMAIL_RECIPIENT_DOMAIN_ALLOWLIST` rechaza los destinos de origen `MANUAL` (notificaciones heredadas
con correo elegido por el llamante) y, si la allowlist se configura, solo entrega a sus dominios. El
rechazo es permanente: la notificación queda `FAILED` con `RECIPIENT_NOT_ALLOWED`.

Contrato completo: `openapi/notification-service.yaml` (v1.5.0).

## Flujo principal

1. SQS entrega un sobre con `event_id`, `event_type`, `version`, `occurred_at`, `source`,
   `correlation_id` y `data`.
2. El registry resuelve uno de los siete eventos con aviso (más el alias de combustible).
   Con `REFERENCE_EVENTS_ENABLED=true`, los tres eventos de conductores de G9 van antes a
   `ProcessReferenceEvent` (sin alertas ni notificaciones; ver _Eventos de conductores de G9_).
3. `ProcessDomainEvent` valida el sobre, resuelve el correo de cada destinatario con el directorio
   (`notification_recipients` / `driver_contacts`, fallback `RECIPIENT_*`) y, en una transacción, crea la
   alerta, sus notificaciones con el snapshot del correo, `processed_events/{event_id}` y los
   `notification_created_event` en la outbox. Tras el commit hace upsert best-effort de `driver_contacts`.
4. El scheduler toma notificaciones `PENDING` vencidas, reserva con lease y envía el correo usando el
   snapshot guardado.
5. Los fallos transitorios se reprograman; los permanentes o el agotamiento de intentos dejan
   `FAILED`. Un Circuit Breaker abierto libera la reserva y conserva `PENDING`.
6. `PUT /acknowledgement` actualiza la alerta y todas sus notificaciones a `ACKNOWLEDGED`.

## Comandos

```bash
npm test                  # unitarias, API y E2E con dobles en memoria
npm run test:integration  # integración SQS/SNS contra LocalStack
npm run test:integration:firestore # integración Firestore contra proyecto real
npm run test:integration:all # SQS y Firestore en secuencia
npm run test:coverage     # cobertura del núcleo
npm run lint              # ESLint
npm run format:check      # Prettier
npm run openapi:validate  # Swagger Parser
npm run sqs:setup:localstack # Crea colas y topic SNS estándar en LocalStack
npm run sqs:publish          # Publica un evento de prueba
npm run firestore:event   # Inspecciona un evento procesado
npm run firestore:cleanup # Elimina datos de un evento de prueba
npm run firestore:indexes # Despliega los índices compuestos
npm run backfill:drivers  # Backfill de driver_catalog/driver_contacts desde G9 (--dry-run)
```

## Estructura

```text
src/
  domain/          entidades, enums, errores, políticas y value objects
  application/     handlers, plantillas, puertos y casos de uso
  adapters/in/     HTTP, SQS y scheduler
  adapters/out/    Firestore, correo, directorio, SQS DLQ y SNS
  observability/   logs, métricas y readiness
  config/          entorno, composición y cierre ordenado
  main.js
openapi/
scripts/
test/
```

## Decisiones y límites conocidos

- CommonJS, Node.js y Jest; sin transpilación.
- Consultas de listado con filtros compuestos usan índices; si falta el índice de una combinación
  (`FAILED_PRECONDITION`), se ejecuta un fallback acotado a 500 documentos y se registra la
  combinación exacta de filtros para guiar la creación del índice faltante. Si Firestore no está
  disponible, el listado responde `503` sin intentar el fallback (F6-04).
- El listado exige `page * size <= 10000`. Para páginas profundas conviene `cursor`: cada respuesta
  trae `next_cursor` (o `null` si no hay más) y la página siguiente no usa offset, así que su costo
  no crece con la profundidad (F6-02/F6-04).
- Por listado se consultan la página, el total y solo los conteos del resumen que el filtro no
  determina, en paralelo: 10 consultas sin filtros del resumen y 2 cuando se filtra por severidad,
  estado de entrega y reconocimiento.
- El índice `delivery_status + next_attempt_at` y el de outbox están creados y el flujo
  `SQS -> Firestore -> scheduler -> correo console -> outbox -> SNS` funciona. Los 9 índices
  compuestos están creados y en `READY`; la cuenta de servicio no tiene permiso para crearlos por script.
- La autenticación/RBAC se delega al API Gateway; este servicio no valida JWT.
- Las únicas llamadas HTTP salientes son los `GET` de solo lectura del enriquecimiento (G7/G9/G2),
  apagadas por defecto y con fallback; ver _Enriquecimiento de referencias_.
- Los errores de cliente no se reportan como caída de dependencia (F6-08): textos con surrogates
  UTF-16 no emparejados responden `400` (`INVALID_UNICODE`) sin llegar a Firestore; cuerpo mayor a
  100 kB responde `413`; charset o `Content-Encoding` no soportados responden `415`; un dato rechazado
  por Firestore (`INVALID_ARGUMENT`) responde `400`. `503` queda reservado para fallos de
  disponibilidad.
- `notification_recipients` y `driver_contacts` se administran por consola de Firestore (sin endpoint
  administrativo por ahora); la edición por consola no deja auditoría fuerte de identidad. Las reglas de
  Firestore (`firestore.rules`) bloquean el acceso de clientes a ambas colecciones y no restringen el
  Admin SDK ni la consola; están aplicadas en el emulador y su despliegue al proyecto real es un paso
  manual del equipo, igual que la carga de los 3 roles (`scripts/firestore-seed-directory.js`).
- El Outbox limita las publicaciones fallidas con `OUTBOX_MAX_ATTEMPTS` (4 por defecto) y persiste un
  estado terminal `DEAD` (dead letter lógico en Firestore, sin cola física nueva); el registro se
  conserva para auditoría.
- `/metrics` expone `queue_depth`, `dlq_depth`, `outbox_pending`, el conteo de notificaciones por evento
  y `outbox_dead_total`; `oldest_message_age_seconds` sale de CloudWatch
  (`AWS/SQS` `ApproximateAgeOfOldestMessage`, `GetMetricStatistics` una vez por minuto y por cola) cuando
  `CLOUDWATCH_QUEUE_AGE_ENABLED=true`; desactivado, es mejor esfuerzo y reporta `0` porque SQS no expone
  ese dato en `GetQueueAttributes`. Si CloudWatch falla o aún no tiene datos, se conserva el último valor. `manual_notifications_rejected_total{reason}`
  (`RECIPIENT_NOT_CONFIGURED`, `RECIPIENT_EMAIL_NOT_ALLOWED`) permite alertar sobre enumeración de
  contactos o intentos de elegir el destino del correo.
- El correo del conductor (`driver_email` en eventos y snapshot) es dato personal: se enmascara en logs y
  respuestas y no viaja en los eventos propios ni en la outbox.
- Los contratos de varios eventos siguen pendientes. Los handlers toleran campos opcionales y los
  eventos sin contrato se ignoran explícitamente.
- La cobertura objetivo del núcleo está configurada en 90 % de líneas/funciones/statements y 85 %
  de ramas.
- CI ejecuta lint, formato, OpenAPI, pruebas con cobertura, integración SQS contra LocalStack y SonarCloud. El CD publica la imagen y despliega en EC2.
- Las suites de integración se ejecutan localmente con `npm run test:integration`, `npm run test:integration:firestore` o ambas en secuencia con `npm run test:integration:all`.

## Despliegue (CD)

El CD se dispara con **push a `main`** (después del merge `develop → main`) o manualmente con `workflow_dispatch`.

### Flujo

1. `verify`: `npm ci`, lint, formato, OpenAPI y cobertura.
2. `build`: imagen Docker `linux/amd64` publicada en Docker Hub con tags `<sha>` y `latest`.
3. `deploy`: copia `docker-compose.prod.yml` a `/opt/fleetops`, ejecuta `docker-compose pull/up` y verifica `/health` y `/ready` desde la propia instancia. El compose publica el contenedor solo en `127.0.0.1:3000`; Nginx es la entrada HTTPS. Si falla, vuelve a la imagen anterior.

### Secretos en GitHub

| Secreto              | Valor                                    |
| -------------------- | ---------------------------------------- |
| `DOCKERHUB_USERNAME` | `camilom959`                             |
| `DOCKERHUB_TOKEN`    | token con permiso de escritura           |
| `EC2_HOST`           | Elastic IP o DNS público de la instancia |
| `EC2_USER`           | `ec2-user`                               |
| `EC2_SSH_KEY`        | contenido del `.pem`                     |
| `EC2_PORT`           | opcional, `22` por defecto               |

El repositorio de Docker Hub es público, por lo que la EC2 no necesita `docker login`. La instancia usa el binario `docker-compose` (con guion), no el plugin `docker compose`.

### Preparar la EC2 (Amazon Linux 2023)

```bash
# Desde la instancia, con el repositorio clonado o copiando el script
./deploy/ec2-bootstrap.sh
```

Luego:

```bash
sudo mkdir -p /opt/fleetops/secrets
sudo chown -R ec2-user:ec2-user /opt/fleetops
# Copiar el JSON de Firestore
sudo chown 1000:1000 /opt/fleetops/secrets/<firebase>.json
sudo chmod 600 /opt/fleetops/secrets/<firebase>.json
# Copiar .env.production.example como /opt/fleetops/.env y completar valores
```

### Rol IAM de la instancia

Crear el rol con la política de `deploy/aws/ec2-sqs-sns-policy.json` y asociarlo al instance profile:

```bash
aws iam create-role --role-name fleetops-notification-ec2   --assume-role-policy-document file://deploy/aws/ec2-trust-policy.json

aws iam put-role-policy --role-name fleetops-notification-ec2   --policy-name fleetops-notification-sqs-sns   --policy-document file://deploy/aws/ec2-sqs-sns-policy.json

aws iam create-instance-profile --instance-profile-name fleetops-notification-ec2
aws iam add-role-to-instance-profile --instance-profile-name fleetops-notification-ec2   --role-name fleetops-notification-ec2

aws ec2 associate-iam-instance-profile --instance-id <INSTANCE_ID>   --iam-instance-profile Name=fleetops-notification-ec2
```

La aplicación usa el rol de instancia; **no** configure `AWS_ACCESS_KEY_ID` ni `AWS_SECRET_ACCESS_KEY` en producción.

La política incluye `cloudwatch:GetMetricStatistics` (solo lectura; la acción no admite restricción por recurso) para la edad exacta del mensaje más antiguo. Después de actualizar la política del rol, activar `CLOUDWATCH_QUEUE_AGE_ENABLED=true` en el `.env` de la EC2 y recrear el contenedor. Son dos consultas por minuto (cola y DLQ), dentro del millón de solicitudes de API gratis al mes de CloudWatch (`GetMetricData` no entra en esa capa; por eso no se usa).

### Proxy inverso y HTTPS

La EC2 usa la Elastic IP `3.136.91.254`. El tráfico entra por API Gateway (Cognito + roles) y llega al origen HTTPS `https://fleetops-notifications.duckdns.org`; Nginx termina TLS y reenvía a `http://127.0.0.1:3000`. El contenedor no se publica en todas las interfaces.

- Nginx escucha `80` (redirección/ACME) y `443` (TLS con Let's Encrypt/Certbot).
- API Gateway agrega el header `X-Gateway-Secret` en las integraciones de Notificaciones; Nginx responde `403` si falta o no coincide. Esto evita saltarse el Gateway llamando directo al dominio.
- `/metrics` y `/api-docs` responden `404` por Nginx, también con barra final o en mayúsculas (Express no distingue esas variantes). `/health` y `/ready` también exigen el header; el smoke del CD no pasa por Nginx porque consulta `127.0.0.1:3000`.
- Nginx no publica su versión (`server_tokens off`) y envía `Strict-Transport-Security`. El header se valida con un `map` que permite rotar el secreto sin corte; la renovación de Certbot y la rotación están en [`deploy/nginx/README.md`](deploy/nginx/README.md).
- El dominio DuckDNS es el origen del Gateway, no la URL pública que consume el frontend. La API pública sigue siendo el invoke URL de API Gateway.
- Configuración versionada y pasos de instalación/rotación: [`deploy/nginx/README.md`](deploy/nginx/README.md) y [`deploy/nginx/notifications.conf`](deploy/nginx/notifications.conf).

### Security group

- `22/tcp` desde `0.0.0.0/0` (riesgo aceptado; no se endurece por decisión del equipo).
- `80/tcp` desde Internet para Certbot y la redirección a HTTPS.
- `443/tcp` desde Internet para API Gateway y las verificaciones con header.
- `3000/tcp` no se abre en el Security Group: el contenedor solo escucha en `127.0.0.1:3000` y Prometheus lo consulta por loopback.
- `18080/tcp` y `19100/tcp` no se abren: las reglas heredadas de `cAdvisor`/`node-exporter` se retiraron el 2026-12-08.
- `3001/tcp` (Grafana), `9090/tcp` (Prometheus) y `9100/tcp` (node_exporter) tampoco se abren: escuchan en `127.0.0.1` y Grafana se consulta por túnel SSH.
- Salida sin restricción (`0.0.0.0/0`, todos los protocolos).

### Monitoreo

Prometheus, Grafana y node_exporter corren en la misma EC2 con un compose aparte (`docker-compose.monitoring.yml`), sin tocar `docker-compose.prod.yml` ni el CD. Se instalan a mano en `/opt/fleetops-monitoring` con el proyecto `fleetops-monitoring`, porque el CD ejecuta `--remove-orphans` sobre el proyecto `fleetops` y borraría contenedores ajenos a la app. Todo escucha en `127.0.0.1`: Prometheus lee `http://127.0.0.1:3000/metrics` y `127.0.0.1:9100`, y Grafana (`127.0.0.1:3001`) se abre por túnel SSH. El dashboard y 8 alertas se cargan por provisioning; las alertas se ven en Grafana, sin contact points externos. Instalación, verificación y operación: [`monitoring/README.md`](monitoring/README.md). Cómo entrar a Grafana y a Prometheus por túnel SSH, paso a paso: [`monitoring/ACCESO.md`](monitoring/ACCESO.md).

### Primer despliegue y rollback

1. Abrir PR `develop → main` y mergear.
2. Verificar la ejecución del workflow CD.
3. Comprobar `docker-compose ps`, `/health` y `/ready` en la instancia.
4. Verificar que `docker port fleetops-notification-service` muestre `127.0.0.1:3000` y que el dominio HTTPS responda con el header del Gateway.
5. `.current_image` guarda el tag desplegado y `.previous_image` el anterior; el CD hace rollback automático si el smoke falla.

## Contribución

Las reglas de ramas, commits y pull requests están en `CONTRIBUTING.md`.

## Documentación relacionada

- Guía de contribución: `CONTRIBUTING.md`
- Índice documental: `docs/README.md`
- Estado actual: `docs/estado/estado-actual.md`
- Backlog: `docs/estado/backlog.md`
- Arquitectura vigente: `docs/arquitectura/descripcion_arquitectura_notificaciones_G04-V1.6.md`
- DAS V1.6 (vigente para contratos/API desde el 2026-12-05; broker SNS/SQS estándar): `docs/fuentes/G04_DAS_Notificaciones_V1.6.docx` (con `das_v16.txt` y `G04_DAS_Notificaciones_V1.6.pdf` como derivados). La arquitectura V1.6 describe la implementación vigente.
- V1.5 FIFO y V1.5 Estándar (históricas, no normativas): `docs/archive/V1.5/` con los sufijos `_FIFO` y `_Estandar` (`G04_DAS_Notificaciones_V1.5_FIFO.docx/pdf`, `G04_DAS_Notificaciones_V1.5_Estandar.docx/pdf`, `das_v15_FIFO.txt` y `das_v15_Estandar.txt`).
- Product Backlog vigente: `docs/fuentes/G04_20261207_ProductBacklog_FleetOps_Notificaciones_V1.9.xlsx` (broker SNS/SQS estándar; agrega BC-14 a BC-17 de F6–F8). La V1.8 queda histórica en `docs/fuentes/`. La V1.7 FIFO queda histórica en `docs/archive/V1.5/G04_20261202_ProductBacklog_FleetOps_Notificaciones_V1.7_FIFO.xlsx`.
- Plan de destinatarios dinámicos: `docs/plan-destinatarios-dinamicos.md`
- Operación y CD: `docs/operacion/estado-despliegue-cd.md`
- Historial de cambios: `docs/historial/changelog-arquetipo-sqs-sns.md`
- Plan de migración archivado: `docs/archive/migraciones/plan-cambio-kafka-a-sqs-sns.md`
- Estado histórico de Fase D: `docs/archive/V1.0/estado-implementacion-fase-d.md`
