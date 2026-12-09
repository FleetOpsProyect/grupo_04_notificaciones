# Proxy inverso con Nginx — Notificaciones

Configuración de referencia del proxy HTTPS que recibe las peticiones de API Gateway
en la EC2 y las reenvía al contenedor de Notificaciones.

## Arquitectura

```text
Frontend / Cognito
        |
        v
API Gateway (us-east-1)
  header X-Gateway-Secret
        |
        v  HTTPS 443
Nginx (EC2 us-east-2)
  fleetops-notifications.duckdns.org
        |
        v  HTTP 127.0.0.1:3000
contenedor notification-service
```

- La EC2 usa la Elastic IP `3.136.91.254`; DuckDNS apunta allí.
- El contenedor publica únicamente `127.0.0.1:3000:3000`.
- El Security Group solo abre `22`, `80` y `443` (verificado 2026-12-08; `22` desde `0.0.0.0/0` como riesgo aceptado; salida sin restricción); el puerto `3000` no se expone.
- Prometheus debe scrapear `http://127.0.0.1:3000/metrics` por loopback; `/metrics`
  no se publica por Nginx.

## Archivos

- `notifications.conf`: copia saneada de `/etc/nginx/conf.d/notifications.conf`.
  El valor real del header está reemplazado por `REPLACE_WITH_LONG_RANDOM_SECRET`.

Desde F8 (2026-12-07) la configuración:

- Valida `X-Gateway-Secret` con un `map` (`$gateway_secret_ok`), que acepta más de un valor
  durante una rotación y así evita el corte entre el cambio en Nginx y el de API Gateway.
- Bloquea `/metrics` y `/api-docs` con una regex que no distingue mayúsculas y acepta la barra
  final. Express responde `/METRICS` y `/metrics/` igual que `/metrics`; con la coincidencia
  exacta anterior (`location = /metrics`), esas variantes pasaban al control del header y,
  con el header correcto, llegaban a la app.
- No publica la versión de Nginx (`server_tokens off`) y envía `Strict-Transport-Security`
  también en los `403`/`404` que genera Nginx.

No se versiona el secreto. En la EC2 el archivo debe ser `root:root` y modo `600`.

## Instalación o actualización

1. Copiar la configuración y reemplazar el placeholder:

   ```bash
   # Desde tu equipo
   scp deploy/nginx/notifications.conf ec2-user@3.136.91.254:/tmp/notifications.conf

   # En la EC2
   sudo cp /tmp/notifications.conf /etc/nginx/conf.d/notifications.conf
   sudoedit /etc/nginx/conf.d/notifications.conf
   # Reemplazar REPLACE_WITH_LONG_RANDOM_SECRET por el valor real.
   sudo chown root:root /etc/nginx/conf.d/notifications.conf
   sudo chmod 600 /etc/nginx/conf.d/notifications.conf
   ```

2. Configurar en API Gateway, en todas las integraciones de Notificaciones, el header:

   ```text
   x-gateway-secret: <mismo valor>
   ```

3. Validar y recargar:

   ```bash
   sudo nginx -t
   sudo systemctl reload nginx
   ```

4. Si el certificado aún no existe (servidor nuevo), emitirlo primero con Certbot:

   ```bash
   sudo certbot --nginx -d fleetops-notifications.duckdns.org \
     --non-interactive --agree-tos -m <correo> --redirect
   ```

   El archivo versionado ya contiene las rutas de certificado y las líneas que
   administra Certbot; en una instalación desde cero, aplicarlo después de emitir
   el certificado o dejar que Certbot agregue el bloque TLS.

## Aplicar el endurecimiento F8 sobre la configuración anterior

La EC2 tiene la versión con `if ($http_x_gateway_secret != "...")`. Estos pasos conservan el
secreto actual sin mostrarlo en pantalla. No requieren cambios en API Gateway.

```bash
# Desde tu equipo (Git Bash), en la raíz del repositorio
scp -i ~/.ssh/<llave>.pem deploy/nginx/notifications.conf ec2-user@3.136.91.254:/tmp/notifications.conf
```

```bash
# En la EC2: pegar el bloque completo (es un solo if, bash lo lee entero antes de ejecutarlo).
# El respaldo queda fuera de conf.d, porque todo lo que está en conf.d se carga.
if BACKUP="/etc/nginx/notifications.conf.bak-$(date +%Y%m%d%H%M)" \
  && sudo cp /etc/nginx/conf.d/notifications.conf "$BACKUP" && sudo chmod 600 "$BACKUP" \
  && SECRET="$(sudo grep -oP 'http_x_gateway_secret != "\K[^"]+' /etc/nginx/conf.d/notifications.conf)" \
  && [ -n "$SECRET" ]; then
  echo "Respaldo: $BACKUP. Secreto leído (${#SECRET} caracteres, no se muestra)"
  sudo install -o root -g root -m 600 /tmp/notifications.conf /etc/nginx/conf.d/notifications.conf
  sudo S="$SECRET" python3 -c 'import os; p = "/etc/nginx/conf.d/notifications.conf"; t = open(p).read(); open(p, "w").write(t.replace("REPLACE_WITH_LONG_RANDOM_SECRET", os.environ["S"]))'
  echo "Placeholders restantes: $(sudo grep -c REPLACE_WITH_LONG_RANDOM_SECRET /etc/nginx/conf.d/notifications.conf)"
  if sudo nginx -t; then
    sudo systemctl reload nginx && echo "Nginx recargado con la configuración F8"
  else
    sudo cp "$BACKUP" /etc/nginx/conf.d/notifications.conf && echo "nginx -t falló: se restauró el respaldo"
  fi
else
  echo "No se pudo respaldar o leer el secreto actual: no se cambió nada"
fi
unset SECRET; rm -f /tmp/notifications.conf
```

"Placeholders restantes" debe ser `0`. Si `nginx -t` falla, el bloque deja el archivo anterior y
Nginx sigue funcionando como antes; copiar aquí el error de `nginx -t` para revisarlo.
Después, ejecutar la verificación de la sección siguiente.

## Verificación

```bash
# HTTP debe redirigir a HTTPS
curl -I http://fleetops-notifications.duckdns.org/health

# Sin header: 403 esperado
curl -i https://fleetops-notifications.duckdns.org/health

# Con header: 200
read -r -s GATEWAY_SECRET
curl -i -H "X-Gateway-Secret: ${GATEWAY_SECRET}" \
  https://fleetops-notifications.duckdns.org/health
curl -i -H "X-Gateway-Secret: ${GATEWAY_SECRET}" \
  https://fleetops-notifications.duckdns.org/ready
unset GATEWAY_SECRET

# Endpoints internos bloqueados, también con barra final o mayúsculas
for p in /metrics /metrics/ /METRICS /api-docs /api-docs/; do
  printf '%-10s ' "$p"; curl -s -o /dev/null -w '%{http_code}\n' "https://fleetops-notifications.duckdns.org$p"
done                                                          # 404 en todas

# Sin versión de Nginx y con HSTS
curl -sI https://fleetops-notifications.duckdns.org/health | grep -iE '^(server|strict-transport-security):'
# server: nginx   (sin número de versión)
# strict-transport-security: max-age=31536000

# El contenedor no debe responder desde Internet
curl -sS -i --max-time 10 http://3.136.91.254:3000/health    # timeout
```

Desde la EC2, el contenedor y las métricas siguen accesibles por loopback:

```bash
curl -sS -i http://127.0.0.1:3000/health
curl -sS -i http://127.0.0.1:3000/ready
curl -sS http://127.0.0.1:3000/metrics | head
```

## Rotación del secreto (sin corte)

El `map` acepta el valor anterior y el nuevo mientras dura el cambio. Así API Gateway nunca
recibe `403` entre el paso de Nginx y el de Gateway.

1. Generar el valor nuevo en tu equipo (`openssl rand -hex 32`) y guardarlo en el gestor de
   contraseñas del equipo. No pegarlo en chats, issues ni capturas.
2. En la EC2, agregar el valor nuevo como **segunda** línea del `map` y recargar:

   ```bash
   sudoedit /etc/nginx/conf.d/notifications.conf
   #   map $http_x_gateway_secret $gateway_secret_ok {
   #       default 0;
   #       "<valor anterior>" 1;
   #       "<valor nuevo>" 1;
   #   }
   sudo nginx -t && sudo systemctl reload nginx
   ```

3. Comprobar que el valor nuevo ya funciona: `read -r -s GATEWAY_SECRET` (pegar el nuevo) y
   `curl -s -o /dev/null -w '%{http_code}\n' -H "X-Gateway-Secret: ${GATEWAY_SECRET}" https://fleetops-notifications.duckdns.org/health`
   → `200`.
4. En API Gateway, cambiar `x-gateway-secret` al valor nuevo en **todas** las integraciones de
   Notificaciones y desplegar la etapa. Probar desde el frontend (status, listado, detalle).
5. En la EC2, borrar la línea del valor anterior, `sudo nginx -t && sudo systemctl reload nginx`.
6. Verificar: valor anterior → `403`, valor nuevo → `200`, sin header → `403`. `unset GATEWAY_SECRET`.
7. Registrar la fecha de la rotación (sin el valor) en la bitácora de operación.

Rotar cuando alguien con acceso deja el equipo, si el valor pudo quedar expuesto (log, captura,
chat) y, como rutina, al cierre de cada entrega. No guardar el secreto en el repositorio, en
capturas, en dashboards ni en logs.

## Renovación del certificado (Certbot)

El certificado de Let's Encrypt dura 90 días. El vigente se emitió el 2026-12-06 y vence el
**2027-03-06**; Certbot intenta renovarlo desde 30 días antes (alrededor del 2027-02-04).

Requisitos para que la renovación funcione: puerto `80` abierto en el Security Group, DuckDNS
apuntando a la Elastic IP `3.136.91.254` y Nginx activo.

```bash
# En la EC2: tarea programada de renovación (timer de systemd o cron)
systemctl list-timers --all | grep -i certbot || sudo crontab -l 2>/dev/null | grep -i certbot

# Certificados y fecha de vencimiento
sudo certbot certificates

# Prueba de renovación sin cambiar nada (usa el entorno de pruebas de Let's Encrypt)
sudo certbot renew --dry-run

# Instalador nginx: Certbot recarga Nginx después de renovar
sudo grep -E '^(authenticator|installer)' /etc/letsencrypt/renewal/fleetops-notifications.duckdns.org.conf
```

Desde tu equipo, la fecha de vencimiento que ve un cliente:

```bash
echo | openssl s_client -connect fleetops-notifications.duckdns.org:443 \
  -servername fleetops-notifications.duckdns.org 2>/dev/null | openssl x509 -noout -enddate
```

Si no hay timer ni cron, crear el timer del paquete (`sudo systemctl enable --now certbot-renew.timer`)
o una entrada de cron con `certbot renew --quiet`. Si `--dry-run` falla, revisar en este orden:
DNS de DuckDNS, regla del puerto `80`, `sudo nginx -t` y `/var/log/letsencrypt/letsencrypt.log`.
Revisar el vencimiento una vez al mes y, sin falta, en la semana del 2027-02-04.

## Notas de operación

- Nginx y Certbot se administran manualmente en la EC2; el CD solo despliega el
  contenedor y copia `docker-compose.prod.yml`.
- La renovación automática de Certbot mantiene el puerto `80` abierto.
- Un `403` en `/health` o `/ready` suele significar header ausente o distinto.
- Un `502` suele indicar que el contenedor no está healthy o no escucha en
  `127.0.0.1:3000`; revisar `docker-compose ps` y los logs del contenedor.
- `/metrics` debe seguir fuera de Internet y fuera de las rutas públicas de API Gateway.
- Si Certbot reescribe el archivo, confirmar que siguen el `map`, `server_tokens off`, la
  cabecera HSTS y el bloqueo por regex (`sudo nginx -T | grep -nE 'gateway_secret_ok|server_tokens|Strict-Transport|metrics'`).
