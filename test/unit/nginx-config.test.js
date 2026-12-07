const fs = require('node:fs');
const path = require('node:path');

const conf = fs
  .readFileSync(path.join(__dirname, '../../deploy/nginx/notifications.conf'), 'utf8')
  .replace(/\r\n/g, '\n');
const PLACEHOLDER = 'REPLACE_WITH_LONG_RANDOM_SECRET';

const internalLocationRegex = () => {
  const match = /location ~\* (\S+) \{\s*return 404;\s*\}/.exec(conf);
  expect(match).not.toBeNull();
  return new RegExp(match[1], 'i');
};

describe('Nginx de Notificaciones (F6-06 y F8)', () => {
  test('bloquea /metrics y /api-docs también con barra final o mayúsculas', () => {
    // Express no distingue mayúsculas ni la barra final: /METRICS y /metrics/ llegan a /metrics.
    const internal = internalLocationRegex();
    for (const blocked of [
      '/metrics',
      '/metrics/',
      '/METRICS',
      '/Metrics/',
      '/api-docs',
      '/api-docs/',
      '/API-DOCS/swagger-ui.css',
    ]) {
      expect(internal.test(blocked)).toBe(true);
    }
    for (const allowed of ['/notifications', '/notifications/status', '/health', '/metricsx']) {
      expect(internal.test(allowed)).toBe(false);
    }
  });

  test('no publica la versión de Nginx y envía HSTS en todas las respuestas', () => {
    expect(conf).toMatch(/^\s*server_tokens off;/m);
    expect(conf).toMatch(
      /add_header Strict-Transport-Security "max-age=\d{8,}"(?:; includeSubDomains)? always;/,
    );
    expect(conf).toMatch(/proxy_hide_header Strict-Transport-Security;/);
  });

  test('valida X-Gateway-Secret con un map que admite rotación sin corte', () => {
    const map = /map \$http_x_gateway_secret \$gateway_secret_ok \{([\s\S]*?)\n\}/.exec(conf);
    expect(map).not.toBeNull();
    expect(map[1]).toMatch(/^\s*default 0;/m);
    // Un secreto de 64 caracteres no cabe en el bucket por defecto y `nginx -t` fallaría.
    expect(Number(/^map_hash_bucket_size (\d+);/m.exec(conf)?.[1])).toBeGreaterThanOrEqual(128);
    expect(conf).toMatch(/if \(\$gateway_secret_ok = 0\) \{\s*return 403;\s*\}/);
  });

  test('no versiona ningún valor real del secreto', () => {
    const map = /map \$http_x_gateway_secret \$gateway_secret_ok \{([\s\S]*?)\n\}/.exec(conf);
    const keys = [...map[1].matchAll(/^\s*"([^"]+)"\s+1;/gm)].map((entry) => entry[1]);
    expect(keys).toEqual([PLACEHOLDER]);
    expect(conf).not.toMatch(/x_gateway_secret\s*!=\s*"(?!REPLACE_)/);
  });
});
