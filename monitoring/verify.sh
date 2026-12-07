#!/usr/bin/env bash
# Verificación del monitoreo en la EC2 (Persona 3). Solo lectura: no cambia nada.
# Uso: bash monitoring/verify.sh   (desde /opt/fleetops-monitoring)
set -uo pipefail

fail=0
ok() { echo "OK    $1"; }
ko() {
  echo "FALLO $1"
  fail=1
}
check() {
  local name="$1"
  shift
  if "$@" >/dev/null 2>&1; then ok "$name"; else ko "$name"; fi
}

check 'app /metrics por loopback (127.0.0.1:3000)' curl -fsS --max-time 5 http://127.0.0.1:3000/metrics
check 'node_exporter (127.0.0.1:9100)' curl -fsS --max-time 5 http://127.0.0.1:9100/metrics
check 'Prometheus listo (127.0.0.1:9090)' curl -fsS --max-time 5 http://127.0.0.1:9090/-/ready
check 'Grafana sano (127.0.0.1:3001)' curl -fsS --max-time 5 http://127.0.0.1:3001/api/health

# La contraseña de Grafana debe ser un archivo con contenido (si faltaba al hacer `up`, Docker
# podía crear una carpeta vacía) y Grafana no debe aceptar la contraseña por defecto.
# Nota: es un intento fallido de login; no correr este script en bucle.
check 'secreto de Grafana montado como archivo con contenido' \
  docker exec fleetops-grafana test -s /run/secrets/grafana_admin_password
default_login="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -u admin:admin \
  http://127.0.0.1:3001/api/user || true)"
if [ "$default_login" = '401' ]; then
  ok 'Grafana rechaza admin/admin (HTTP 401)'
else
  ko "Grafana respondió HTTP $default_login a admin/admin (se esperaba 401)"
fi

# El CD hace `up -d --remove-orphans` en el proyecto `fleetops`: el monitoreo debe estar en otro.
for container in fleetops-prometheus fleetops-node-exporter fleetops-grafana; do
  project="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' \
    "$container" 2>/dev/null || true)"
  if [ "$project" = 'fleetops-monitoring' ]; then
    ok "$container en el proyecto fleetops-monitoring"
  else
    ko "$container está en el proyecto '${project:-ninguno}' (debe ser fleetops-monitoring)"
  fi
done

targets="$(curl -fsS --max-time 5 'http://127.0.0.1:9090/api/v1/targets?state=active' 2>/dev/null || true)"
up="$(grep -o '"health":"up"' <<<"$targets" | wc -l)"
total="$(grep -o '"health":"' <<<"$targets" | wc -l)"
if [ "$total" -ge 3 ] && [ "$up" -eq "$total" ]; then
  ok "targets de Prometheus UP ($up/$total)"
else
  ko "targets de Prometheus UP ($up/$total)"
fi

# Memoria del host: en una t3.micro hace falta swap y la app debe conservar margen.
mem_total="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)"
mem_available="$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)"
swap_total="$(awk '/^SwapTotal:/ {print $2}' /proc/meminfo)"
if [ "$swap_total" -gt 0 ] || [ "$mem_total" -ge 1572864 ]; then
  ok "swap activo ($((swap_total / 1024)) MiB) o memoria suficiente sin swap"
else
  ko "sin swap en una instancia de menos de 1,5 GiB (crear el swap de la guía)"
fi
if [ "$mem_available" -ge 102400 ]; then
  ok "memoria disponible $((mem_available / 1024)) MiB (mínimo 100 MiB)"
else
  ko "memoria disponible $((mem_available / 1024)) MiB, por debajo de 100 MiB"
fi

# Ningún puerto del servicio ni del monitoreo debe escuchar fuera de loopback.
exposed="$(ss -Hlnt | awk '{print $4}' | grep -E ':(3000|3001|9090|9100)$' |
  grep -vE '^(127\.0\.0\.1|\[::1\]):' || true)"
if [ -z "$exposed" ]; then
  ok '3000, 3001, 9090 y 9100 solo escuchan en loopback'
else
  ko "puertos expuestos fuera de loopback: $exposed"
fi

# Nginx no debe publicar /metrics (se prueba contra el propio Nginx, con el dominio real).
domain="${NOTIFICATIONS_DOMAIN:-fleetops-notifications.duckdns.org}"
status="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 \
  --resolve "$domain:443:127.0.0.1" "https://$domain/metrics" || true)"
if [ "$status" = '404' ] || [ "$status" = '403' ]; then
  ok "Nginx bloquea /metrics (HTTP $status)"
else
  ko "Nginx respondió HTTP $status a /metrics (se esperaba 404)"
fi

exit "$fail"
