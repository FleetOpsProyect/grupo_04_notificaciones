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
- El Security Group solo abre `22`, `80` y `443`; el puerto `3000` no se expone.
- Prometheus debe scrapear `http://127.0.0.1:3000/metrics` por loopback; `/metrics`
  no se publica por Nginx.

## Archivos

- `notifications.conf`: copia saneada de `/etc/nginx/conf.d/notifications.conf`.
  El valor real del header está reemplazado por `REPLACE_WITH_LONG_RANDOM_SECRET`.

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

# Endpoints internos bloqueados
curl -i https://fleetops-notifications.duckdns.org/metrics   # 404
curl -i https://fleetops-notifications.duckdns.org/api-docs  # 404

# El contenedor no debe responder desde Internet
curl -sS -i --max-time 10 http://3.136.91.254:3000/health    # timeout
```

Desde la EC2, el contenedor y las métricas siguen accesibles por loopback:

```bash
curl -sS -i http://127.0.0.1:3000/health
curl -sS -i http://127.0.0.1:3000/ready
curl -sS http://127.0.0.1:3000/metrics | head
```

## Rotación del secreto

1. Generar un valor largo y aleatorio.
2. Actualizarlo en `/etc/nginx/conf.d/notifications.conf`.
3. Actualizar el valor del header `x-gateway-secret` en todas las integraciones de
   Notificaciones en API Gateway.
4. `sudo nginx -t && sudo systemctl reload nginx`.
5. Probar `/health` con el header nuevo y confirmar que sin header sigue dando `403`.

No guardar el secreto en el repositorio, en capturas, en dashboards ni en logs.

## Notas de operación

- Nginx y Certbot se administran manualmente en la EC2; el CD solo despliega el
  contenedor y copia `docker-compose.prod.yml`.
- La renovación automática de Certbot mantiene el puerto `80` abierto.
- Un `403` en `/health` o `/ready` suele significar header ausente o distinto.
- Un `502` suele indicar que el contenedor no está healthy o no escucha en
  `127.0.0.1:3000`; revisar `docker-compose ps` y los logs del contenedor.
- `/metrics` debe seguir fuera de Internet y fuera de las rutas públicas de API Gateway.
