# Acceso a Grafana y Prometheus

Guía paso a paso para entrar desde tu equipo a Grafana y a Prometheus, que corren en la EC2 de
`notification-service`. La instalación está en [README.md](README.md).

Ninguno de los dos está publicado en Internet: escuchan solo en `127.0.0.1` dentro de la EC2 y el
Security Group solo abre `22`, `80` y `443` (verificado 2026-12-08). Para verlos se abre un **túnel SSH**: tu equipo
reenvía un puerto local (por ejemplo `127.0.0.1:3001`) a ese mismo puerto dentro de la EC2, a
través de la conexión SSH por el puerto `22`.

```text
Tu navegador ──> 127.0.0.1:3001 (tu equipo) ══ túnel SSH :22 ══> 127.0.0.1:3001 (Grafana en la EC2)
Tu navegador ──> 127.0.0.1:9090 (tu equipo) ══ túnel SSH :22 ══> 127.0.0.1:9090 (Prometheus en la EC2)
```

| Dato               | Valor                                                                           |
| ------------------ | ------------------------------------------------------------------------------- |
| IP de la EC2       | `3.136.91.254` (Elastic IP)                                                     |
| Usuario SSH        | `ec2-user`                                                                      |
| Grafana            | `http://127.0.0.1:3001` con el túnel abierto; usuario `admin`                   |
| Prometheus         | `http://127.0.0.1:9090` con el túnel abierto; sin login                         |
| Contraseña Grafana | En la EC2: `/opt/fleetops-monitoring/monitoring-secrets/grafana_admin_password` |

Los comandos están para **PowerShell en Windows**. Al final de cada paso hay la variante para
Linux o macOS cuando cambia algo.

## 1. Lo que necesitas

- **La llave privada de la EC2** (`.pem`). Pídesela al responsable de la EC2 por un canal privado.
  Nunca la subas al repositorio, a AWS CloudShell, a un chat ni a una carpeta compartida.
- **El cliente OpenSSH.** Windows 10 y 11 ya lo traen: `ssh -V` en PowerShell debe mostrar una
  versión. En Linux y macOS viene instalado.
- **Un navegador** en el mismo equipo donde abres el túnel.
- **Los puertos `3001` y `9090` libres en tu equipo** (si no, ver
  [Problemas comunes](#7-problemas-comunes)).

## 2. Preparar la llave (una sola vez)

OpenSSH rechaza una llave que otros usuarios o programas pueden leer (`UNPROTECTED PRIVATE KEY
FILE` o `Bad permissions`). Por eso se copia a tu carpeta `.ssh` y se deja legible solo para ti.

En PowerShell, cambiando `<ruta de la llave>` por la ruta completa del archivo `.pem` que te
dieron (el archivo, no la carpeta que lo contiene):

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.ssh" | Out-Null
Copy-Item "<ruta de la llave>" "$env:USERPROFILE\.ssh\fleetops-ec2.pem"
icacls "$env:USERPROFILE\.ssh\fleetops-ec2.pem" /inheritance:r /grant:r "${env:USERNAME}:R"
```

`icacls` debe terminar con `Successfully processed 1 files`. Desde ahora usa siempre esa copia.

Linux o macOS:

```bash
mkdir -p ~/.ssh && cp "<ruta de la llave>" ~/.ssh/fleetops-ec2.pem && chmod 400 ~/.ssh/fleetops-ec2.pem
```

## 3. Comprobar que entras a la EC2

```powershell
ssh -i "$env:USERPROFILE\.ssh\fleetops-ec2.pem" ec2-user@3.136.91.254
```

- **La primera vez** pregunta `Are you sure you want to continue connecting (yes/no/[fingerprint])?`.
  Antes de responder, comprueba que la huella sea
  `ED25519 SHA256:/NjWesyoBCJTj4ghWpgbFs12mTqv0/IwSs+3+pc5/js` (registrada el 2026-12-06). Si
  coincide, escribe la palabra completa `yes`; si no coincide, no sigas y avisa al equipo.
- Ya dentro, el prompt debe ser **`[ec2-user@ip-172-31-14-143 ~]$`**. Si dice `cloudshell-user`,
  estás en AWS CloudShell (la terminal de la consola de AWS), no en la EC2.
- Para salir: `exit`.

Linux o macOS: el mismo comando con `-i ~/.ssh/fleetops-ec2.pem`.

## 4. Grafana

### 4.1 Copiar la contraseña sin mostrarla

La contraseña de `admin` está en un archivo de la EC2 que solo puede leer `root` o el usuario de
Grafana. Este comando la lee por SSH y la deja **directamente en tu portapapeles**, sin
imprimirla en la pantalla (desde PowerShell en tu equipo, no dentro de la EC2):

```powershell
ssh -i "$env:USERPROFILE\.ssh\fleetops-ec2.pem" ec2-user@3.136.91.254 "sudo cat /opt/fleetops-monitoring/monitoring-secrets/grafana_admin_password" | Set-Clipboard
```

Pégala en el gestor de contraseñas del equipo y luego copia cualquier otro texto para sacarla
del portapapeles. Si usas el historial del portapapeles de Windows (`Win + V`), bórrala de ahí.
No la pegues en chats, issues ni documentos.

Linux o macOS: cambia `| Set-Clipboard` por `| pbcopy` (macOS) o `| xclip -selection clipboard`
(Linux), con `-i ~/.ssh/fleetops-ec2.pem`.

Si responde `Is a directory`, la instalación quedó mal: ver
[Si Grafana arrancó sin el archivo de la contraseña](README.md#si-grafana-arrancó-sin-el-archivo-de-la-contraseña).

### 4.2 Abrir el túnel

En una ventana de PowerShell **que vas a dejar abierta**:

```powershell
ssh -i "$env:USERPROFILE\.ssh\fleetops-ec2.pem" -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=60 -L 3001:127.0.0.1:3001 ec2-user@3.136.91.254
```

| Parte del comando             | Para qué sirve                                                         |
| ----------------------------- | ---------------------------------------------------------------------- |
| `-N`                          | Solo el túnel: no abre una terminal en la EC2                          |
| `-L 3001:127.0.0.1:3001`      | Tu `127.0.0.1:3001` se reenvía al `127.0.0.1:3001` de la EC2 (Grafana) |
| `-o ExitOnForwardFailure=yes` | Si el puerto local está ocupado, falla en vez de quedarse sin túnel    |
| `-o ServerAliveInterval=60`   | Mantiene viva la conexión si no la usas un rato                        |

**No muestra nada y se queda "colgado": eso es lo normal.** El túnel funciona mientras esa
ventana siga abierta. Para cerrarlo: `Ctrl + C` en esa ventana.

### 4.3 Entrar

1. En el navegador abre **`http://127.0.0.1:3001`** (no el dominio ni la IP pública).
2. Usuario `admin` y la contraseña del paso 4.1.
3. Grafana no pide cambiarla: ya no es la de fábrica.

### 4.4 Qué revisar

| Dónde (menú de la izquierda)                        | Qué debe verse                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `Connections > Data sources > Prometheus`           | Abajo, `Save & test` responde que la consulta a Prometheus funciona                   |
| `Dashboards > FleetOps > FleetOps — Notificaciones` | Paneles con datos: servicio, notificaciones, cola/outbox, Circuit Breaker, M2M y host |
| `Alerting > Alert rules`, carpeta `FleetOps`        | Las 10 alertas, normalmente en `Normal`                                               |

**El dashboard.** Arriba a la derecha se elige el rango de tiempo (por ejemplo `Last 6 hours`) y
el refresco automático. Si un panel dice `No data`, amplía el rango: algunas métricas solo
aparecen cuando hay tráfico. Los paneles del host salen de node_exporter.

**Las alertas.** Estados posibles:

| Estado              | Significado                                                             |
| ------------------- | ----------------------------------------------------------------------- |
| `Normal`            | La condición no se cumple                                               |
| `Pending`           | La condición se cumple, pero aún no durante el tiempo `for` de la regla |
| `Firing`/`Alerting` | La condición se cumple hace más del tiempo `for`: revisar               |
| `No data`/`Error`   | La consulta no devolvió datos o falló; revisar Prometheus (sección 5)   |

Las alertas **no envían correos ni mensajes**: solo se ven aquí. Para ver por qué una regla está
como está, ábrela y usa `Preview` o la vista de la consulta.

**Consultas propias.** En `Explore`, elige el datasource `Prometheus`, cambia a modo `Code` y
escribe cualquiera de las consultas de la sección 5.3.

**No edites lo provisionado.** El dashboard y las alertas se cargan desde archivos
(`monitoring/grafana/...`): la interfaz no deja guardarlos y cualquier cambio manual se
perdería. Para cambiarlos: editar el archivo en el repositorio, PR a `develop` y volver a copiar
los archivos a la EC2 (ver [README.md](README.md)). Si varias personas van a entrar, es mejor
que `admin` cree usuarios propios con rol `Viewer` en `Administration > Users and access > Users`
en vez de compartir la contraseña de `admin`.

## 5. Prometheus

Prometheus **no tiene login**: lo único que lo protege es que solo escucha en `127.0.0.1` de la
EC2 y que para llegar hace falta la llave SSH. Por eso nunca se publica ni se abre su puerto.

### 5.1 Abrir el túnel

```powershell
ssh -i "$env:USERPROFILE\.ssh\fleetops-ec2.pem" -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=60 -L 9090:127.0.0.1:9090 ec2-user@3.136.91.254
```

Para tener **Grafana y Prometheus a la vez** con un solo túnel:

```powershell
ssh -i "$env:USERPROFILE\.ssh\fleetops-ec2.pem" -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=60 -L 3001:127.0.0.1:3001 -L 9090:127.0.0.1:9090 ec2-user@3.136.91.254
```

Linux o macOS: los mismos comandos con `-i ~/.ssh/fleetops-ec2.pem`, por ejemplo:

```bash
ssh -i ~/.ssh/fleetops-ec2.pem -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=60 -L 3001:127.0.0.1:3001 -L 9090:127.0.0.1:9090 ec2-user@3.136.91.254
```

### 5.2 Qué revisar

Abre **`http://127.0.0.1:9090`** (Prometheus v3 entra a la página `Query`).

| Página                                 | Qué debe verse                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------ |
| `Status > Target health` (`/targets`)  | `notification-service`, `node` y `prometheus` en `UP`, con el último scrape reciente |
| `Status > Runtime & build information` | Versión `3.15.1` y la retención (`15d`, tope `1GB`)                                  |
| `Status > TSDB status`                 | Cantidad de series; sirve para vigilar el crecimiento                                |
| `Status > Configuration`               | La configuración cargada (`monitoring/prometheus/prometheus.yml`)                    |
| `Alerts`                               | Vacía: **es lo esperado**, las alertas se evalúan en Grafana                         |

Si un target está `DOWN`, la columna de error dice por qué. Desde la EC2 también se puede
comprobar todo con `bash monitoring/verify.sh` (en `/opt/fleetops-monitoring`).

### 5.3 Consultas de ejemplo

En la página `Query`, pega una consulta, pulsa `Execute` y mira la pestaña `Table` (valor actual)
o `Graph` (evolución en el tiempo). Una consulta a la vez.

Estado de los tres targets (`1` = arriba, `0` = caído):

```promql
up{job=~"notification-service|node|prometheus"}
```

Peticiones por segundo a la API, por ruta (sin `/metrics`, `/health` ni `/ready`):

```promql
sum by (route) (rate(http_requests_total{job="notification-service",route!~"/metrics|/health|/ready"}[5m]))
```

Proporción de respuestas 5xx (la alerta salta por encima de `0.05`):

```promql
sum(rate(http_requests_total{job="notification-service",route!~"/metrics|/health|/ready",status=~"5.."}[5m])) / sum(rate(http_requests_total{job="notification-service",route!~"/metrics|/health|/ready"}[5m]))
```

Latencia p95 en segundos (la alerta salta por encima de `2`):

```promql
histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{job="notification-service",route!~"/metrics|/health|/ready"}[5m])))
```

Mensajes en la cola, en la DLQ y pendientes en el outbox:

```promql
queue_depth{job="notification-service"}
```

```promql
dlq_depth{job="notification-service"}
```

```promql
outbox_pending{job="notification-service"}
```

Envíos de correo en la última hora, por resultado:

```promql
sum by (result) (increase(notifications_delivery_total{job="notification-service"}[1h]))
```

Estado del Circuit Breaker de correo (vale `1` el estado actual: `closed`, `open` o `halfOpen`):

```promql
notification_circuit_breaker_state{job="notification-service"}
```

Estado del Circuit Breaker de cada servicio de referencia (G7 `vehicles`, G9 `drivers`, G2
`assignments`); muestra solo el estado activo:

```promql
max by (service, state) (reference_circuit_breaker_state{job="notification-service"}) == 1
```

Consultas HTTP del enriquecimiento M2M en la última hora, por servicio y resultado (`success`
confirma que el token de Cognito y el API Gateway responden):

```promql
sum by (service, result) (increase(reference_http_requests_total{job="notification-service"}[1h]))
```

Avisos que salieron sin enriquecer (fallbacks) y origen del correo del conductor:

```promql
sum by (reason) (increase(reference_enrichment_fallback_total{job="notification-service"}[1h]))
```

```promql
sum by (source) (increase(recipient_email_resolution_total{job="notification-service"}[1h]))
```

Memoria disponible de la EC2, en proporción (`0.2` = 20 %):

```promql
node_memory_MemAvailable_bytes{job="node"} / node_memory_MemTotal_bytes{job="node"}
```

Disco libre en `/`, en proporción (la alerta salta por debajo de `0.15`):

```promql
node_filesystem_avail_bytes{job="node",mountpoint="/",fstype!~"tmpfs|overlay|squashfs"} / node_filesystem_size_bytes{job="node",mountpoint="/",fstype!~"tmpfs|overlay|squashfs"}
```

Si una consulta no devuelve nada (`Empty query result`), la métrica todavía no tiene datos
(por ejemplo, no ha habido envíos) o el rango es corto: prueba con `[1h]` en lugar de `[5m]`.

## 6. Cerrar

- `Ctrl + C` en la ventana del túnel. Ciérralo cuando termines: mientras esté abierto, cualquier
  programa de tu equipo puede llegar a Grafana y a Prometheus por `127.0.0.1`.
- Comprobar que no quedó ningún túnel escuchando en tu equipo (no debe mostrar nada):

```powershell
Get-NetTCPConnection -LocalPort 3001,9090 -State Listen -ErrorAction SilentlyContinue
```

## 7. Problemas comunes

| Síntoma                                                                   | Causa y solución                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WARNING: UNPROTECTED PRIVATE KEY FILE!` o `Bad permissions`              | La llave tiene permisos para otros usuarios. Repetir el paso 2 y usar la copia de `.ssh`.                                                                                                                                                                                       |
| `Load key ...: bad permissions` apuntando a una carpeta                   | `-i` debe apuntar al archivo `.pem`, no a la carpeta que lo contiene.                                                                                                                                                                                                           |
| `Permission denied (publickey,...)`                                       | Llave equivocada o usuario distinto de `ec2-user`.                                                                                                                                                                                                                              |
| `Connection timed out` al conectar                                        | Tu red bloquea el puerto `22` o cambió la IP. Probar otra red y confirmar la IP con el equipo.                                                                                                                                                                                  |
| `bind [127.0.0.1]:3001: Address already in use` o `cannot listen to port` | Ya hay algo en ese puerto de tu equipo (otro túnel abierto, otro Grafana). Ver qué es con `Get-NetTCPConnection -LocalPort 3001 -State Listen` y cerrarlo. Para Prometheus también se puede usar otro puerto local: `-L 19090:127.0.0.1:9090` y abrir `http://127.0.0.1:19090`. |
| El navegador dice `ERR_CONNECTION_REFUSED` o "no se puede acceder"        | El túnel no está abierto (la ventana se cerró o falló), o el contenedor está caído: en la EC2, `bash monitoring/verify.sh`.                                                                                                                                                     |
| El túnel se corta al rato                                                 | La red cerró la conexión inactiva. Volver a abrirlo; `-o ServerAliveInterval=60` lo hace menos frecuente.                                                                                                                                                                       |
| El prompt dice `cloudshell-user`                                          | Estás en AWS CloudShell, no en la EC2. Conectarte desde tu equipo con el paso 3.                                                                                                                                                                                                |
| Grafana no acepta la contraseña                                           | Volver a copiarla con el paso 4.1 (sin espacios al pegar). Tras varios intentos fallidos Grafana bloquea `admin` unos minutos: esperar y reintentar.                                                                                                                            |
| `cat: ... Is a directory` al copiar la contraseña                         | La instalación creó una carpeta en lugar del archivo: ver [README.md](README.md#si-grafana-arrancó-sin-el-archivo-de-la-contraseña).                                                                                                                                            |
| Paneles o alertas en `No data`                                            | Revisar en Prometheus `Status > Target health`; si todo está `UP`, ampliar el rango de tiempo.                                                                                                                                                                                  |

## 8. Reglas de seguridad

- No abrir `3001`, `9090` ni `9100` en el Security Group ni publicarlos por Nginx o API Gateway.
- En el túnel usar siempre la forma `-L <puerto>:127.0.0.1:<puerto>`, que escucha solo en tu
  equipo. No agregar `-g` ni una dirección delante del primer puerto: expondría Grafana y
  Prometheus a tu red local.
- La llave `.pem` y la contraseña de Grafana no van en el repositorio, en CloudShell, en chats ni
  en capturas de pantalla.
- Cerrar los túneles al terminar.
