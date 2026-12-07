# Monitoreo — Prometheus, Grafana y node_exporter

Monitoreo de `notification-service` en la misma EC2 (Persona 3, externo #3). Prometheus lee
`/metrics` de la app y de node_exporter; Grafana muestra el dashboard y evalúa las alertas.
Nada se publica a Internet: todo escucha en `127.0.0.1` y Grafana se abre por túnel SSH.

## Arquitectura

```text
EC2 (misma instancia)
  Nginx                 :443   origen de API Gateway; /metrics y /api-docs -> 404
  notification-service  :3000  solo 127.0.0.1
  node_exporter         :9100  solo 127.0.0.1
  prometheus            :9090  solo 127.0.0.1  (scrapea 3000 y 9100 cada 15 s)
  grafana               :3001  solo 127.0.0.1  (acceso por túnel SSH)
```

- Los tres contenedores usan `network_mode: host` para alcanzar `127.0.0.1:3000`, porque la app
  publica su puerto solo en loopback. Escuchan en `127.0.0.1` por configuración, no por Docker.
- **No se abre ningún puerto en el Security Group.** Sigue siendo `22`, `80` y `443`.
- `docker-compose.prod.yml` no cambia; el monitoreo es un compose aparte y el CD no lo toca.
- **El monitoreo vive en `/opt/fleetops-monitoring`, no en `/opt/fleetops`, y usa el proyecto
  compose `fleetops-monitoring`.** El CD ejecuta `up -d --remove-orphans` con
  `docker-compose.prod.yml` en `/opt/fleetops` (proyecto `fleetops`): si el monitoreo compartiera
  ese proyecto, el siguiente despliegue borraría Prometheus, Grafana y node_exporter como huérfanos.
  Por eso todos los comandos llevan `-p fleetops-monitoring` y `verify.sh` lo comprueba.
- Para instalarlo **no hace falta pasar nada a `main`**: el CD no despliega el monitoreo. Solo
  necesita la app que ya corre en la EC2 con `/metrics` en `127.0.0.1:3000`. Se recomienda copiar
  los archivos después de mergear el PR en `develop`, para instalar lo revisado.

## Archivos

| Archivo                                           | Uso                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------- |
| `../docker-compose.monitoring.yml`                | Prometheus, node_exporter y Grafana con imágenes fijadas por tag y digest |
| `prometheus/prometheus.yml`                       | Scrape de la app, node_exporter y el propio Prometheus                    |
| `grafana/provisioning/datasources/prometheus.yml` | Datasource `Prometheus` (uid `prometheus`)                                |
| `grafana/provisioning/dashboards/dashboards.yml`  | Carga del dashboard en la carpeta `FleetOps`                              |
| `grafana/provisioning/alerting/alert-rules.yml`   | 8 alertas evaluadas por Grafana                                           |
| `grafana/dashboards/fleetops-notifications.json`  | Dashboard `FleetOps — Notificaciones`                                     |
| `verify.sh`                                       | Verificación de solo lectura en la EC2                                    |

`test/unit/monitoring-config.test.js` valida en CI que todo escuche en loopback, que las imágenes
estén fijadas y que cada métrica del dashboard y de las alertas exista en la app.

## Recursos

Límites por contenedor: Prometheus `384m` y `0.5` CPU, Grafana `256m` y `0.5` CPU, node_exporter
`64m` y `0.2` CPU. Prometheus retiene `15d` con tope de `2GB` en disco. Antes de instalar,
confirmar que la EC2 tiene al menos ~700 MiB de memoria libre y ~3 GB de disco (`free -m`, `df -h /`).
Si no alcanza, no instalar: hace falta una instancia más grande o reducir los límites.

## Instalación en la EC2

Los comandos se ejecutan en la EC2 con el usuario `ec2-user`, dentro de `/opt/fleetops-monitoring`
(salvo el paso 2, que se hace desde tu equipo).

1. **Verificar el estado actual y crear el directorio** (no toca la app):

   ```bash
   docker ps --format '{{.Names}}\t{{.Status}}\t{{.Ports}}'   # app healthy en 127.0.0.1:3000
   sudo ss -lntp | grep -E ':(22|80|443|3000|3001|9090|9100)\s'
   free -m
   df -h /
   curl -fsS http://127.0.0.1:3000/metrics | head -5
   sudo install -d -o ec2-user -g ec2-user /opt/fleetops-monitoring
   ```

2. **Copiar los archivos** del repositorio a `/opt/fleetops-monitoring` (idealmente desde
   `develop`, después de mergear el PR). Desde tu equipo, en la raíz del repositorio:

   ```bash
   scp -i <llave.pem> docker-compose.monitoring.yml ec2-user@<IP_EC2>:/opt/fleetops-monitoring/
   scp -i <llave.pem> -r monitoring ec2-user@<IP_EC2>:/opt/fleetops-monitoring/
   ```

   No copiar estos archivos a `/opt/fleetops`: ese directorio es del CD.

3. **Crear la contraseña de administrador de Grafana** fuera del repositorio y fuera de
   `./secrets` (que monta la app). Grafana corre con el usuario `472`:

   ```bash
   sudo install -d -m 0750 -o 472 -g 472 /opt/fleetops-monitoring/monitoring-secrets
   openssl rand -base64 24 | tr -d '\n' | sudo tee /opt/fleetops-monitoring/monitoring-secrets/grafana_admin_password >/dev/null
   sudo chown 472:472 /opt/fleetops-monitoring/monitoring-secrets/grafana_admin_password
   sudo chmod 0400 /opt/fleetops-monitoring/monitoring-secrets/grafana_admin_password
   ```

   Guardar la contraseña en el gestor del equipo (`sudo cat` del archivo). No pegarla en chats ni
   en documentación.

4. **Validar la configuración** antes de levantar:

   ```bash
   cd /opt/fleetops-monitoring
   docker-compose -p fleetops-monitoring -f docker-compose.monitoring.yml config --quiet && echo "compose OK"
   docker run --rm --entrypoint promtool \
     -v "$PWD/monitoring/prometheus/prometheus.yml:/prometheus.yml:ro" \
     prom/prometheus:v3.15.1 check config /prometheus.yml
   ```

5. **Levantar el monitoreo:**

   ```bash
   docker-compose -p fleetops-monitoring -f docker-compose.monitoring.yml up -d
   docker-compose -p fleetops-monitoring -f docker-compose.monitoring.yml ps
   ```

6. **Verificar** (debe terminar con todo `OK`):

   ```bash
   bash monitoring/verify.sh
   ```

## Acceso a Grafana por túnel SSH

Desde tu equipo (usa el puerto `22`, que ya está abierto):

```bash
ssh -i <llave.pem> -N -L 3001:127.0.0.1:3001 ec2-user@<IP_EC2>
```

Abrir `http://127.0.0.1:3001`, entrar como `admin` con la contraseña del paso 3 y revisar:

- `Connections > Data sources > Prometheus`: `Save & test` responde OK.
- `Dashboards > FleetOps > FleetOps — Notificaciones`: paneles con datos.
- `Alerting > Alert rules > FleetOps`: las 8 alertas en estado `Normal` (o `Firing` si aplica).

Para ver Prometheus (opcional): `ssh -N -L 9090:127.0.0.1:9090 ...` y abrir
`http://127.0.0.1:9090/targets`; `notification-service`, `node` y `prometheus` deben estar `UP`.

## Alertas

| Alerta                            | Condición                                                         | Durante |
| --------------------------------- | ----------------------------------------------------------------- | ------- |
| Servicio caído                    | `up{job="notification-service"} < 1`                              | 2 min   |
| Errores 5xx altos                 | 5xx / total de la API > 5 % (sin `/metrics`, `/health`, `/ready`) | 5 min   |
| Latencia p95 alta                 | p95 de `http_request_duration_seconds` > 2 s                      | 5 min   |
| DLQ con mensajes                  | `dlq_depth > 0`                                                   | 5 min   |
| Outbox pendiente alto             | `outbox_pending > 50`                                             | 10 min  |
| Circuit Breaker de correo abierto | `notification_circuit_breaker_state{state="open"} = 1`            | 5 min   |
| Cola acumulada                    | `queue_depth > 100`                                               | 10 min  |
| Disco bajo en la EC2              | disco libre en `/` < 15 %                                         | 10 min  |

- **Sin contact points externos:** no hay correo, Slack ni webhooks (`GF_SMTP_ENABLED=false`). Las
  alertas se ven en `Alerting > Alert rules`. La política por defecto de Grafana intenta usar su
  contact point de correo y falla sin SMTP; es esperado y no envía nada.
- Los umbrales son iniciales; ajustarlos con la línea base real en `alert-rules.yml` y volver a
  copiar el archivo (`docker-compose -p fleetops-monitoring -f docker-compose.monitoring.yml restart grafana`).
- Para revisar una alerta sin provocar una caída, abrir la regla y usar `Preview`: muestra el
  valor actual de la consulta y si cumpliría la condición. No detener la app en producción para
  probar.

## Operación

- **Persistencia:** `docker-compose -p fleetops-monitoring -f docker-compose.monitoring.yml restart` y confirmar que el
  dashboard, las alertas y los datos recientes siguen (volúmenes `prometheus-data` y `grafana-data`).
- **Consumo:** `docker stats --no-stream`; la alerta de disco cubre el crecimiento de Prometheus.
- **Rotar la contraseña de Grafana:** la variable `__FILE` solo se aplica al crear la base de datos.
  Para cambiarla, actualizar el archivo del paso 3 y aplicarla sin dejarla en el historial:

  ```bash
  sudo cat /opt/fleetops-monitoring/monitoring-secrets/grafana_admin_password |
    docker exec -i fleetops-grafana grafana cli admin reset-admin-password --password-from-stdin
  ```

- **Actualizar versiones:** cambiar tag y digest en `docker-compose.monitoring.yml` (sin `latest`),
  validar con el paso 4 y aplicar con `up -d`.
- **Detener o retirar:** `docker-compose -p fleetops-monitoring -f docker-compose.monitoring.yml down` conserva los datos;
  `down -v` también borra los volúmenes. Detener el monitoreo no afecta a la app.

## Seguridad

- No abrir `3001`, `9090` ni `9100` en el Security Group ni publicarlos por Nginx o API Gateway.
- `/metrics` sigue bloqueado por Nginx (`404`); solo Prometheus lo lee por loopback.
- Grafana: sin acceso anónimo, sin registro de usuarios ni creación de organizaciones, sin
  telemetría ni búsqueda de actualizaciones.
- Las métricas no contienen correos, IDs de notificación ni contenido; los paneles no agregan
  consultas con datos personales.
- Fuera de alcance: CloudWatch para la edad exacta del mensaje más antiguo, Alertmanager y
  notificaciones externas, blackbox exporter y exposición de Grafana por API Gateway.
