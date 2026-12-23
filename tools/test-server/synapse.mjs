#!/usr/bin/env node
/**
 * Writes a Synapse config and `.generated/env.json`, for machines without Docker (the macOS runners
 * of the iOS preview). `synapse_homeserver` has to be installed; seed.mjs works against it as usual.
 *
 *   node tools/test-server/synapse.mjs
 *   synapse_homeserver -c tools/test-server/.generated/synapse/homeserver.yaml
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const generated = join(dirname(fileURLToPath(import.meta.url)), '.generated');
const data = join(generated, 'synapse');
const host = '127.0.0.1';
const serverName = 'mudrix.test';
const homeserver = `http://${host}:6167`;
const secret = () => randomBytes(24).toString('hex');
mkdirSync(data, { recursive: true });

const unlimited = { per_second: 1000, burst_count: 1000 };
const config = {
  server_name: serverName,
  public_baseurl: `${homeserver}/`,
  report_stats: false,
  pid_file: join(data, 'homeserver.pid'),
  listeners: [
    {
      port: 6167,
      type: 'http',
      bind_addresses: [host],
      resources: [{ names: ['client', 'media'] }],
    },
  ],
  database: { name: 'sqlite3', args: { database: join(data, 'homeserver.db') } },
  media_store_path: join(data, 'media'),
  signing_key_path: join(data, 'signing.key'),
  log_config: join(data, 'log.yaml'),
  enable_registration: true,
  enable_registration_without_verification: true,
  registration_shared_secret: secret(),
  macaroon_secret_key: secret(),
  form_secret: secret(),
  trusted_key_servers: [],
  rc_message: unlimited,
  rc_registration: unlimited,
  rc_login: { address: unlimited, account: unlimited, failed_attempts: unlimited },
  rc_joins: { local: unlimited, remote: unlimited },
  rc_joins_per_room: unlimited,
  rc_invites: { per_room: unlimited, per_user: unlimited, per_issuer: unlimited },
  rc_room_creation: unlimited,
  rc_presence: { per_user: unlimited },
};
const logging = {
  version: 1,
  formatters: { plain: { format: '%(asctime)s %(levelname)s %(name)s %(message)s' } },
  handlers: { console: { class: 'logging.StreamHandler', formatter: 'plain' } },
  root: { level: 'WARNING', handlers: ['console'] },
};
// JSON is YAML
writeFileSync(join(data, 'homeserver.yaml'), JSON.stringify(config, null, 2));
writeFileSync(join(data, 'log.yaml'), JSON.stringify(logging, null, 2));
writeFileSync(
  join(data, 'signing.key'),
  `ed25519 a_test ${randomBytes(32).toString('base64').replace(/=+$/, '')}\n`
);
writeFileSync(
  join(generated, 'env.json'),
  `${JSON.stringify({ host, serverName, homeserver }, null, 2)}\n`
);
console.log(join(data, 'homeserver.yaml'));
