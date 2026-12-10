const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');
const { createMetrics } = require('../../src/observability/metrics');

// Persona 3: valida la configuración versionada de Prometheus, Grafana y node_exporter sin
// levantar contenedores. Si una métrica de la app cambia de nombre, esta prueba avisa antes de
// que el dashboard o una alerta queden sin datos.

const ROOT = path.join(__dirname, '..', '..');
const readText = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const readYaml = (relative) => YAML.parse(readText(relative));

const compose = readYaml('docker-compose.monitoring.yml');
const prometheus = readYaml('monitoring/prometheus/prometheus.yml');
const datasources = readYaml('monitoring/grafana/provisioning/datasources/prometheus.yml');
const dashboardsProvider = readYaml('monitoring/grafana/provisioning/dashboards/dashboards.yml');
const alerting = readYaml('monitoring/grafana/provisioning/alerting/alert-rules.yml');
const dashboard = JSON.parse(readText('monitoring/grafana/dashboards/fleetops-notifications.json'));

const NODE_EXPORTER_METRICS = new Set([
  'node_cpu_seconds_total',
  'node_memory_MemAvailable_bytes',
  'node_memory_MemTotal_bytes',
  'node_filesystem_avail_bytes',
  'node_filesystem_size_bytes',
  'node_network_receive_bytes_total',
  'node_network_transmit_bytes_total',
  'node_load1',
  'node_load5',
  'node_load15',
]);

const knownMetricNames = async () => {
  const { registry } = createMetrics();
  const names = new Set(['up', ...NODE_EXPORTER_METRICS]);
  for (const metric of await registry.getMetricsAsJSON()) {
    names.add(metric.name);
    if (metric.type === 'histogram') {
      for (const suffix of ['_bucket', '_sum', '_count']) {
        names.add(`${metric.name}${suffix}`);
      }
    }
  }
  return names;
};

// Toda métrica de las consultas aparece con selector: nombre{...}.
const metricNamesIn = (expr) =>
  [...expr.matchAll(/([A-Za-z_:][A-Za-z0-9_:]*)\{/g)].map((match) => match[1]);

const dashboardPanels = dashboard.panels.filter((panel) => panel.type !== 'row');
const dashboardExpressions = dashboardPanels.flatMap((panel) =>
  panel.targets.map((target) => target.expr),
);
const alertRules = alerting.groups.flatMap((group) => group.rules);
const alertExpressions = alertRules.map(
  (rule) => rule.data.find((query) => query.datasourceUid === 'prometheus').model.expr,
);

describe('monitoreo: red y seguridad (Persona 3)', () => {
  const services = Object.entries(compose.services);

  test('define Prometheus, node_exporter y Grafana sin publicar puertos', () => {
    expect(Object.keys(compose.services).sort()).toEqual([
      'grafana',
      'node-exporter',
      'prometheus',
    ]);
    for (const [, service] of services) {
      expect(service.network_mode).toBe('host');
      expect(service.ports).toBeUndefined();
    }
  });

  test('cada servicio escucha solo en loopback', () => {
    expect(compose.services.prometheus.command).toContain('--web.listen-address=127.0.0.1:9090');
    expect(compose.services['node-exporter'].command).toContain(
      '--web.listen-address=127.0.0.1:9100',
    );
    expect(compose.services.grafana.environment).toMatchObject({
      GF_SERVER_HTTP_ADDR: '127.0.0.1',
      GF_SERVER_HTTP_PORT: '3001',
    });
  });

  test('usa imágenes con tag fijo y digest, sin latest', () => {
    for (const [, service] of services) {
      expect(service.image).toMatch(/:v?\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/);
      expect(service.image).not.toContain('latest');
    }
  });

  test('Grafana sin acceso anónimo, sin registro y con la contraseña fuera del repositorio', () => {
    const { environment, volumes } = compose.services.grafana;
    expect(environment.GF_AUTH_ANONYMOUS_ENABLED).toBe('false');
    expect(environment.GF_USERS_ALLOW_SIGN_UP).toBe('false');
    expect(environment.GF_SMTP_ENABLED).toBe('false');
    expect(environment.GF_SECURITY_ADMIN_PASSWORD).toBeUndefined();
    expect(environment.GF_SECURITY_ADMIN_PASSWORD__FILE).toBe(
      '/run/secrets/grafana_admin_password',
    );
    // Sintaxis larga sin create_host_path: si el archivo falta, `up` falla en vez de que Docker
    // cree una carpeta vacía con ese nombre y Grafana arranque con la contraseña por defecto.
    const secretMounts = volumes.filter((volume) =>
      JSON.stringify(volume).includes('grafana_admin_password'),
    );
    expect(secretMounts).toEqual([
      {
        type: 'bind',
        source: './monitoring-secrets/grafana_admin_password',
        target: '/run/secrets/grafana_admin_password',
        read_only: true,
        bind: { create_host_path: false },
      },
    ]);
  });

  test('limita memoria y retención para no afectar a la app en la misma EC2', () => {
    for (const [, service] of services) {
      expect(service.mem_limit).toMatch(/^\d+m$/);
    }
    expect(compose.services.prometheus.command).toEqual(
      expect.arrayContaining([
        '--storage.tsdb.retention.time=15d',
        '--storage.tsdb.retention.size=1GB',
      ]),
    );
  });

  test('Prometheus solo consulta targets en 127.0.0.1', () => {
    const targets = prometheus.scrape_configs.flatMap((job) =>
      job.static_configs.flatMap((config) => config.targets),
    );
    expect(targets).toEqual(['127.0.0.1:3000', '127.0.0.1:9100', '127.0.0.1:9090']);
    const app = prometheus.scrape_configs.find((job) => job.job_name === 'notification-service');
    expect(app.metrics_path).toBe('/metrics');
  });
});

describe('monitoreo: provisioning de Grafana (Persona 3)', () => {
  test('el datasource apunta al Prometheus local con uid estable', () => {
    expect(datasources.datasources).toEqual([
      expect.objectContaining({
        uid: 'prometheus',
        url: 'http://127.0.0.1:9090',
        type: 'prometheus',
      }),
    ]);
  });

  test('el dashboard se carga desde la ruta montada en el contenedor', () => {
    const [provider] = dashboardsProvider.providers;
    expect(provider.options.path).toBe('/etc/grafana/dashboards');
    expect(compose.services.grafana.volumes).toContain(
      './monitoring/grafana/dashboards:/etc/grafana/dashboards:ro',
    );
  });

  test('el dashboard tiene ids únicos y usa solo el datasource provisionado', () => {
    const ids = dashboard.panels.map((panel) => panel.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const panel of dashboardPanels) {
      expect(panel.datasource).toEqual({ type: 'prometheus', uid: 'prometheus' });
      expect(panel.targets.length).toBeGreaterThan(0);
    }
  });

  test('define las 10 alertas del plan sin contact points ni políticas externas', () => {
    expect(alertRules.map((rule) => rule.title)).toEqual([
      'Servicio caído',
      'Errores 5xx altos',
      'Latencia p95 alta',
      'DLQ con mensajes',
      'Outbox pendiente alto',
      'Circuit Breaker de correo abierto',
      'Circuit Breaker de referencia abierto',
      'Fallbacks de enriquecimiento altos',
      'Cola acumulada',
      'Disco bajo en la EC2',
    ]);
    const uids = alertRules.map((rule) => rule.uid);
    expect(new Set(uids).size).toBe(uids.length);
    for (const uid of uids) {
      expect(uid.length).toBeLessThanOrEqual(40);
    }
    expect(alerting.contactPoints).toBeUndefined();
    expect(alerting.policies).toBeUndefined();
  });

  test('cada alerta evalúa una consulta, un reduce y un umbral', () => {
    for (const rule of alertRules) {
      expect(rule.condition).toBe('C');
      expect(rule.data.map((query) => query.refId)).toEqual(['A', 'B', 'C']);
      expect(rule.data[0].datasourceUid).toBe('prometheus');
      expect(rule.data[2].model.type).toBe('threshold');
    }
  });
});

describe('monitoreo: métricas referenciadas (Persona 3)', () => {
  test('el dashboard y las alertas solo usan métricas que existen', async () => {
    const known = await knownMetricNames();
    const used = new Set(
      [...dashboardExpressions, ...alertExpressions].flatMap((expr) => metricNamesIn(expr)),
    );

    expect(used.size).toBeGreaterThan(10);
    expect([...used].filter((name) => !known.has(name))).toEqual([]);
  });

  test('las consultas de la app se limitan al job de notification-service', () => {
    const appExpressions = [...dashboardExpressions, ...alertExpressions].filter(
      (expr) => !/node_|^1 - avg\(rate\(node/.test(expr),
    );
    for (const expr of appExpressions) {
      expect(expr).toContain('job="notification-service"');
    }
  });
});

describe('monitoreo: convivencia con el CD (Persona 3)', () => {
  // El CD ejecuta `up -d --remove-orphans` en /opt/fleetops con el proyecto `fleetops`. Si el
  // monitoreo compartiera ese proyecto, cada despliegue borraría sus contenedores como huérfanos.
  const guide = readText('monitoring/README.md');
  const verifyScript = readText('monitoring/verify.sh');
  const cd = readText('.github/workflows/cd.yml');

  test('el CD sigue usando --remove-orphans en /opt/fleetops (motivo del proyecto aparte)', () => {
    expect(cd).toContain('cd /opt/fleetops');
    expect(cd).toContain('--remove-orphans');
  });

  test('cada comando de la guía usa el proyecto fleetops-monitoring', () => {
    const commands = guide.match(/docker-compose[^\n`]*docker-compose\.monitoring\.yml/g);
    expect(commands.length).toBeGreaterThanOrEqual(5);
    for (const command of commands) {
      expect(command).toContain('-p fleetops-monitoring');
    }
  });

  test('la guía instala en /opt/fleetops-monitoring y no en el directorio del CD', () => {
    expect(guide).toContain('ec2-user@<IP_EC2>:/opt/fleetops-monitoring/');
    expect(guide).not.toMatch(/ec2-user@<IP_EC2>:\/opt\/fleetops\//);
    expect(guide).not.toContain('/opt/fleetops/monitoring-secrets');
  });

  test('verify.sh comprueba el proyecto compose de los contenedores', () => {
    expect(verifyScript).toContain('com.docker.compose.project');
    for (const container of ['fleetops-prometheus', 'fleetops-node-exporter', 'fleetops-grafana']) {
      expect(verifyScript).toContain(container);
      expect(compose.services[container.replace('fleetops-', '')].container_name).toBe(container);
    }
  });
});

describe('monitoreo: EC2 t3.micro (Persona 3)', () => {
  // La EC2 es una t3.micro: 913 MiB usables y ~335 MiB disponibles con la app, sin swap. El
  // monitoreo debe caber con límites bajos y swap, sin dejar a la app sin memoria.
  const guide = readText('monitoring/README.md');
  const verifyScript = readText('monitoring/verify.sh');
  const mebibytes = (limit) => Number.parseInt(limit, 10);

  test('los límites de memoria suman como máximo 544 MiB', () => {
    expect(mebibytes(compose.services.prometheus.mem_limit)).toBeLessThanOrEqual(256);
    expect(mebibytes(compose.services.grafana.mem_limit)).toBeLessThanOrEqual(256);
    expect(mebibytes(compose.services['node-exporter'].mem_limit)).toBeLessThanOrEqual(32);
    const total = Object.values(compose.services).reduce(
      (sum, service) => sum + mebibytes(service.mem_limit),
      0,
    );
    expect(total).toBeLessThanOrEqual(544);
  });

  test('Grafana libera memoria antes de llegar a su límite (GOMEMLIMIT)', () => {
    const { environment, mem_limit: limit } = compose.services.grafana;
    expect(environment.GOMEMLIMIT).toMatch(/^\d+MiB$/);
    expect(mebibytes(environment.GOMEMLIMIT)).toBeLessThan(mebibytes(limit));
  });

  test('la guía crea un swap de 1 GiB persistente y explica cómo retirarlo', () => {
    expect(guide).toContain('sudo dd if=/dev/zero of=/swapfile bs=1M count=1024');
    expect(guide).toContain('sudo mkswap /swapfile');
    expect(guide).toContain('sudo swapon /swapfile');
    expect(guide).toContain('/swapfile swap swap defaults 0 0');
    expect(guide).toContain('vm.swappiness=10');
    expect(guide).toContain('sudo swapoff /swapfile');
  });

  test('la alerta de disco cita la retención real de Prometheus', () => {
    const disk = alertRules.find((rule) => rule.title === 'Disco bajo en la EC2');
    expect(disk.annotations.description).toContain('15d/1GB');
  });

  test('verify.sh comprueba el swap y la memoria disponible', () => {
    expect(verifyScript).toContain('SwapTotal');
    expect(verifyScript).toContain('MemAvailable');
  });
});

describe('monitoreo: secreto de Grafana (Persona 3)', () => {
  // En la primera instalación el archivo de la contraseña no existía al hacer `up -d`: Docker creó
  // una carpeta con ese nombre y Grafana arrancó con admin/admin sin que verify.sh lo notara.
  const guide = readText('monitoring/README.md');
  const verifyScript = readText('monitoring/verify.sh');
  const secret = '/opt/fleetops-monitoring/monitoring-secrets/grafana_admin_password';

  test('verify.sh comprueba que el secreto montado sea un archivo con contenido', () => {
    expect(verifyScript).toContain(
      'docker exec fleetops-grafana test -s /run/secrets/grafana_admin_password',
    );
  });

  test('verify.sh comprueba que Grafana rechace admin/admin', () => {
    expect(verifyScript).toContain('admin:admin');
    expect(verifyScript).toMatch(/= '401'/);
  });

  test('la guía crea la contraseña en un solo comando y la comprueba antes de levantar', () => {
    const step3 = guide.slice(
      guide.indexOf('3. **Crear la contraseña'),
      guide.indexOf('4. **Validar'),
    );
    expect(step3).toContain(`sudo test -s ${secret}`);
    expect(
      step3
        .match(/```bash\n([\s\S]*?)```/)[1]
        .trim()
        .split('\n').length,
    ).toBe(1);
  });

  test('la guía explica cómo recuperarse si Docker creó una carpeta en lugar del archivo', () => {
    expect(guide).toContain(`sudo rmdir ${secret}`);
    expect(guide).toContain('docker volume rm fleetops-monitoring_grafana-data');
  });
});

describe('monitoreo: guía de acceso a Prometheus y Grafana (Persona 3)', () => {
  const accessPath = path.join(ROOT, 'monitoring', 'ACCESO.md');
  const access = fs.existsSync(accessPath) ? fs.readFileSync(accessPath, 'utf8') : '';
  const sshCommands = access.match(/^\s*ssh .*$/gm) ?? [];
  const promqlExamples = [...access.matchAll(/```promql\n([\s\S]*?)```/g)].map((m) => m[1]);

  test('existe y está enlazada desde la guía de monitoreo y el README principal', () => {
    expect(access.length).toBeGreaterThan(0);
    expect(readText('monitoring/README.md')).toContain('(ACCESO.md)');
    expect(readText('README.md')).toContain('(monitoring/ACCESO.md)');
  });

  test('abre túneles a Grafana (3001) y Prometheus (9090) solo hacia loopback', () => {
    expect(access).toContain('-L 3001:127.0.0.1:3001');
    expect(access).toContain('-L 9090:127.0.0.1:9090');
    // Sin dirección delante del primer puerto, el túnel escucha solo en el equipo local.
    for (const forward of access.match(/-L [^\s`]+/g) ?? []) {
      expect(forward).toMatch(/^-L [^:]+:127\.0\.0\.1:[^:]+$/);
    }
    expect(access).not.toMatch(/0\.0\.0\.0:\d+:127/);
    expect(sshCommands.some((command) => / -g( |$)/.test(command))).toBe(false);
  });

  test('cada comando ssh usa ec2-user, la llave fuera del repositorio y la Elastic IP', () => {
    expect(sshCommands.length).toBeGreaterThanOrEqual(4);
    for (const command of sshCommands) {
      expect(command).toMatch(/-i "?(\$env:USERPROFILE\\.ssh|~\/\.ssh)/);
      expect(command).toContain('ec2-user@3.136.91.254');
    }
  });

  test('obtiene la contraseña de Grafana sin mostrarla y protege la llave en Windows', () => {
    expect(access).toContain('| Set-Clipboard');
    expect(access).toContain('icacls');
  });

  test('los ejemplos de PromQL solo usan métricas que existen', async () => {
    const known = await knownMetricNames();
    const used = promqlExamples.flatMap((example) => metricNamesIn(example));
    expect(promqlExamples.length).toBeGreaterThanOrEqual(5);
    expect(used.filter((name) => !known.has(name))).toEqual([]);
  });
});
