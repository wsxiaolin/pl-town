import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import assert from 'node:assert/strict';

// Error text is currently the shared city protocol discriminator. A new server
// rejection needs a safe localized client mapping, including its retry policy.
// These city modules own business rejection messages. The selected outer HTTP
// failures below also need localized text, but cannot resolve an earlier attempt
// whose response was lost: they do not confirm its saved city receipt.
function checkCityErrorMappings() {
  const cityErrorClient = readFileSync(new URL('../../web/src/city/cityGovernanceClient.ts', import.meta.url), 'utf8');
  const clientKeys = new Set([...cityErrorClient.matchAll(/^\s*(['"])((?:\\.|(?!\1)[^\\\r\n])*)\1\s*:/gm)].map((match) => match[2]));
  for (const file of ['cityGovernance.ts', 'cityGovernanceRouter.ts']) {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
    const errors = [...source.matchAll(/(?:new HttpBodyError\s*\(\s*|\berror\s*:\s*)(['"`])((?:\\.|(?!\1)[^\\\r\n])*)\1/g)];
    assert.ok(errors.length > 0, `City error mapping contract: no literal errors found in ${file}`);
    for (const [, , message] of errors) {
      assert.ok(clientKeys.has(message), `City error mapping contract: ${file} has no client mapping for ${message}`);
    }
  }
  const httpSource = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const httpErrors = new Set([...httpSource.matchAll(/\berror\s*:\s*(['"`])((?:\\.|(?!\1)[^\\\r\n])*)\1/g)].map((match) => match[2]));
  for (const message of ['Too many requests', 'Request origin is not allowed', 'Internal server error']) {
    assert.ok(httpErrors.has(message), `City error mapping contract: outer HTTP error changed: ${message}`);
    assert.ok(clientKeys.has(message), `City error mapping contract: outer HTTP error has no client mapping: ${message}`);
  }
}

const port = 8791;
const dataDir = mkdtempSync(join(tmpdir(), 'minicity-server-'));
const productionConfigCheck = spawnSync(process.execPath, ['--input-type=module', '-e', "import('./dist/config.js')"], {
  cwd: new URL('..', import.meta.url),
  env: { ...process.env, NODE_ENV: 'production', DATA_DIR: dataDir, ADMIN_USERNAME: '', ADMIN_PASSWORD: '', ADMIN_ACCOUNTS_JSON: '', ALLOWED_ORIGINS: '' },
  encoding: 'utf8', timeout: 5_000,
});
if (productionConfigCheck.status === 0 || !`${productionConfigCheck.stdout}${productionConfigCheck.stderr}`.includes('Production requires')) {
  throw new Error('Production configuration must fail closed when administrator credentials and origins are missing');
}
const multiAdminConfigCheck = spawnSync(process.execPath, ['--input-type=module', '-e', "import('./dist/config.js').then((config) => console.log(`${config.ADMIN_ENABLED}:${config.ADMIN_ACCOUNTS.length}`))"], {
  cwd: new URL('..', import.meta.url),
  env: {
    ...process.env, NODE_ENV: 'production', DATA_DIR: dataDir, ADMIN_USERNAME: '', ADMIN_PASSWORD: '',
    ADMIN_ACCOUNTS_JSON: JSON.stringify({ operator: 'json-only-operator-password', reviewer: 'json-only-reviewer-password' }),
    ALLOWED_ORIGINS: 'https://city.example.com', BIGMODEL_API_KEY: 'integration-api-key',
  },
  encoding: 'utf8', timeout: 5_000,
});
if (multiAdminConfigCheck.status !== 0 || !multiAdminConfigCheck.stdout.includes('true:2')) {
  throw new Error(`Production configuration must support JSON-only administrator accounts:\n${multiAdminConfigCheck.stderr}`);
}
const noModerationKeyConfigCheck = spawnSync(process.execPath, ['--input-type=module', '-e', "import('./dist/config.js').then((config) => console.log(`${config.IS_PRODUCTION}`))"], {
  cwd: new URL('..', import.meta.url),
  env: {
    ...process.env, NODE_ENV: 'production', DATA_DIR: dataDir, ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'admin-password-12345678',
    ADMIN_ACCOUNTS_JSON: '', ALLOWED_ORIGINS: 'https://city.example.com', BIGMODEL_API_KEY: '',
  },
  encoding: 'utf8', timeout: 5_000,
});
if (noModerationKeyConfigCheck.status !== 0) {
  throw new Error(`Production configuration must load without BIGMODEL_API_KEY (chat moderation is optional):\n${noModerationKeyConfigCheck.stderr}`);
}
const insecureModerationUrlConfigCheck = spawnSync(process.execPath, ['--input-type=module', '-e', "import('./dist/config.js')"], {
  cwd: new URL('..', import.meta.url),
  env: {
    ...process.env, NODE_ENV: 'production', DATA_DIR: dataDir, ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'admin-password-12345678',
    ADMIN_ACCOUNTS_JSON: '', ALLOWED_ORIGINS: 'https://city.example.com', BIGMODEL_API_KEY: 'integration-api-key',
    BIGMODEL_MODERATION_URL: 'http://127.0.0.1:8792/moderations',
  },
  encoding: 'utf8', timeout: 5_000,
});
if (insecureModerationUrlConfigCheck.status === 0 || !`${insecureModerationUrlConfigCheck.stdout}${insecureModerationUrlConfigCheck.stderr}`.includes('HTTPS BIGMODEL_MODERATION_URL')) {
  throw new Error('Production configuration must reject a non-HTTPS BIGMODEL_MODERATION_URL when moderation is configured');
}
const ossIncompleteConfigCheck = spawnSync(process.execPath, ['--input-type=module', '-e', "import('./dist/config.js')"], {
  cwd: new URL('..', import.meta.url),
  env: {
    ...process.env, NODE_ENV: 'production', DATA_DIR: dataDir, ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'admin-password-12345678',
    ADMIN_ACCOUNTS_JSON: '', ALLOWED_ORIGINS: 'https://city.example.com', OSS_ENABLED: 'true', OSS_REGION: 'oss-cn-shanghai',
    OSS_BUCKET: 'bucket', OSS_ACCESS_KEY_ID: 'key-id', OSS_ACCESS_KEY_SECRET: '', BIGMODEL_API_KEY: 'integration-api-key',
  },
  encoding: 'utf8', timeout: 5_000,
});
if (ossIncompleteConfigCheck.status === 0 || !`${ossIncompleteConfigCheck.stdout}${ossIncompleteConfigCheck.stderr}`.includes('OSS_ENABLED requires')) {
  throw new Error('Production configuration must fail closed when OSS is enabled with incomplete credentials');
}
const ossEnabledConfigCheck = spawnSync(process.execPath, ['--input-type=module', '-e', "import('./dist/config.js').then((config) => console.log(`${config.OFFSITE_BACKUP_ENABLED}`))"], {
  cwd: new URL('..', import.meta.url),
  env: {
    ...process.env, NODE_ENV: 'production', DATA_DIR: dataDir, ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'admin-password-12345678',
    ADMIN_ACCOUNTS_JSON: '', ALLOWED_ORIGINS: 'https://city.example.com', OSS_ENABLED: 'true', OSS_REGION: 'oss-cn-shanghai',
    OSS_BUCKET: 'bucket', OSS_ACCESS_KEY_ID: 'key-id', OSS_ACCESS_KEY_SECRET: 'key-secret', BIGMODEL_API_KEY: 'integration-api-key',
  },
  encoding: 'utf8', timeout: 5_000,
});
if (ossEnabledConfigCheck.status !== 0 || !ossEnabledConfigCheck.stdout.includes('true')) {
  throw new Error(`Production configuration must enable off-site backups with complete OSS credentials:\n${ossEnabledConfigCheck.stderr}`);
}
const ossRestoreRequiresConfigCheck = spawnSync(process.execPath, ['--input-type=module', '-e', "import('./dist/config.js')"], {
  cwd: new URL('..', import.meta.url),
  env: {
    ...process.env, NODE_ENV: 'production', DATA_DIR: dataDir, ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'admin-password-12345678',
    ADMIN_ACCOUNTS_JSON: '', ALLOWED_ORIGINS: 'https://city.example.com', OSS_ENABLED: 'false', OSS_RESTORE_ON_EMPTY_START: 'true',
    BIGMODEL_API_KEY: 'integration-api-key',
  },
  encoding: 'utf8', timeout: 5_000,
});
if (ossRestoreRequiresConfigCheck.status === 0 || !`${ossRestoreRequiresConfigCheck.stdout}${ossRestoreRequiresConfigCheck.stderr}`.includes('require OSS to be configured')) {
  throw new Error('OSS_RESTORE_ON_EMPTY_START must fail closed when OSS is not configured');
}
const deployTokenShortConfigCheck = spawnSync(process.execPath, ['--input-type=module', '-e', "import('./dist/config.js')"], {
  cwd: new URL('..', import.meta.url),
  env: {
    ...process.env, NODE_ENV: 'production', DATA_DIR: dataDir, ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'admin-password-12345678',
    ADMIN_ACCOUNTS_JSON: '', ALLOWED_ORIGINS: 'https://city.example.com', OSS_ENABLED: 'true', OSS_REGION: 'oss-cn-shanghai',
    OSS_BUCKET: 'bucket', OSS_ACCESS_KEY_ID: 'key-id', OSS_ACCESS_KEY_SECRET: 'key-secret', DEPLOY_SNAPSHOT_TOKEN: 'too-short',
    BIGMODEL_API_KEY: 'integration-api-key',
  },
  encoding: 'utf8', timeout: 5_000,
});
if (deployTokenShortConfigCheck.status === 0 || !`${deployTokenShortConfigCheck.stdout}${deployTokenShortConfigCheck.stderr}`.includes('DEPLOY_SNAPSHOT_TOKEN must contain at least 32 characters')) {
  throw new Error('DEPLOY_SNAPSHOT_TOKEN shorter than 32 characters must fail closed');
}
const deployTokenRequiresOssConfigCheck = spawnSync(process.execPath, ['--input-type=module', '-e', "import('./dist/config.js')"], {
  cwd: new URL('..', import.meta.url),
  env: {
    ...process.env, NODE_ENV: 'production', DATA_DIR: dataDir, ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'admin-password-12345678',
    ADMIN_ACCOUNTS_JSON: '', ALLOWED_ORIGINS: 'https://city.example.com', OSS_ENABLED: 'false',
    DEPLOY_SNAPSHOT_TOKEN: 'deploy-snapshot-token-32-chars-ok', BIGMODEL_API_KEY: 'integration-api-key',
  },
  encoding: 'utf8', timeout: 5_000,
});
if (deployTokenRequiresOssConfigCheck.status === 0 || !`${deployTokenRequiresOssConfigCheck.stdout}${deployTokenRequiresOssConfigCheck.stderr}`.includes('DEPLOY_SNAPSHOT_TOKEN requires OSS')) {
  throw new Error('DEPLOY_SNAPSHOT_TOKEN must fail closed when OSS is not configured');
}
const ephemeralOssConfigCheck = spawnSync(process.execPath, ['--input-type=module', '-e', "import('./dist/config.js').then((config) => console.log(`${config.OSS_RESTORE_ON_EMPTY_START}:${config.OSS_UPLOAD_ON_SHUTDOWN}:${config.DEPLOY_SNAPSHOT_TOKEN.length}`))"], {
  cwd: new URL('..', import.meta.url),
  env: {
    ...process.env, NODE_ENV: 'production', DATA_DIR: dataDir, ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'admin-password-12345678',
    ADMIN_ACCOUNTS_JSON: '', ALLOWED_ORIGINS: 'https://city.example.com', OSS_ENABLED: 'true', OSS_REGION: 'oss-cn-shanghai',
    OSS_BUCKET: 'bucket', OSS_ACCESS_KEY_ID: 'key-id', OSS_ACCESS_KEY_SECRET: 'key-secret',
    OSS_RESTORE_ON_EMPTY_START: 'true', OSS_UPLOAD_ON_SHUTDOWN: 'true',
    DEPLOY_SNAPSHOT_TOKEN: 'deploy-snapshot-token-32-chars-ok', BIGMODEL_API_KEY: 'integration-api-key',
  },
  encoding: 'utf8', timeout: 5_000,
});
if (ephemeralOssConfigCheck.status !== 0 || !ephemeralOssConfigCheck.stdout.includes('true:true:')) {
  throw new Error(`Ephemeral OSS restore/upload flags must load with complete credentials:\n${ephemeralOssConfigCheck.stderr}\n${ephemeralOssConfigCheck.stdout}`);
}
const moderationPort = 8792;
const moderationRequests = [];
const moderationServer = createServer(async (request, response) => {
  let raw = '';
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw);
  moderationRequests.push({ authorization: request.headers.authorization, body });
  if (request.headers.authorization !== 'Bearer integration-api-key') {
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { code: 'unauthorized' } }));
    return;
  }
  const riskTypes = body.input === 'integration-blocked' ? ['test-policy-violation'] : [];
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({
    id: `moderation-${moderationRequests.length}`,
    request_id: `request-${moderationRequests.length}`,
    result_list: [{ content_type: 'text', risk_type: riskTypes }],
  }));
});
await new Promise((resolve, reject) => {
  moderationServer.once('error', reject);
  moderationServer.listen(moderationPort, '127.0.0.1', resolve);
});
// Stub of the Physics Lab community API: GetUser answers existence (Status
// 200 with the owner or Status 404), Authenticate answers credential checks.
// Only 'TakenPlResident' exists upstream, owned by owner@example.com.
const physicsLabPort = 8794;
const physicsLabServer = createServer(async (request, response) => {
  let raw = '';
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw || '{}');
  const reply = (status, payload) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(payload)); };
  if (request.url === '/Users/GetUser') {
    if (body.Name === 'TakenPlResident') return reply(200, { Status: 200, Message: '', Data: { User: { ID: 'pl-owner-1', Nickname: 'TakenPlResident' } } });
    return reply(404, { Status: 404, Message: 'Standard.404', Data: null });
  }
  if (request.url === '/Users/Authenticate') {
    // Anonymous session (Login/Password null) is what the server uses for
    // public nickname lookups; it must return usable Token/AuthCode headers.
    if (body.Login == null && body.Password == null) {
      return reply(200, { Status: 200, Message: '', Token: 'stub-token', AuthCode: 'stub-auth-code', Data: null });
    }
    const accounts = {
      'owner@example.com': { password: 'pl-owner-password', user: { ID: 'pl-owner-1', Nickname: 'TakenPlResident' } },
      'other@example.com': { password: 'pl-other-password', user: { ID: 'pl-other-1', Nickname: 'OtherPlResident' } },
    };
    const account = accounts[body.Login];
    if (account && body.Password === account.password) return reply(200, { Status: 200, Message: '', Token: 'stub-token', AuthCode: 'stub-auth-code', Data: { User: account.user } });
    return reply(403, { Status: 403, Message: 'Login.Password.Invalid', Data: null });
  }
  return reply(404, { Status: 404, Message: 'Standard.404', Data: null });
});
await new Promise((resolve, reject) => {
  physicsLabServer.once('error', reject);
  physicsLabServer.listen(physicsLabPort, '127.0.0.1', resolve);
});
// Verify fresh-town access before preparing the established town used by this
// suite's shopping and story scenarios. No test resident is needed for rejection.
const establishedTown = spawnSync(process.execPath, ['--input-type=module', '-e', `
  const assert = (await import('node:assert/strict')).default;
  const { db, closeDatabase, recordBuildingVisit, purchaseBuilding } = await import('./dist/db.js');
  const { isBuildingUnlockable } = await import('./dist/progression.js');
  const { CITY_CONSTRUCTION_CONFIG: config } = await import('./dist/data/cityConstructionConfig.js');
  assert.equal(isBuildingUnlockable('library'), false);
  assert.throws(() => recordBuildingVisit('fresh-town-access-check', 'library'), /Building is not built/);
  assert.throws(() => purchaseBuilding('fresh-town-access-check', 'library', 0), /Building is not built/);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM users').get().count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM player_progress').get().count, 0);
  // Leave one project pending for real WebSocket access/error checks below.
  for (const project of config.projects.filter((entry) => entry.buildingId && entry.buildingId !== 'library')) {
    db.prepare('UPDATE city_projects SET funded = ?, built = 1 WHERE id = ?').run(project.cost, project.id);
  }
  // A pre-email resident: nickname + password with email NULL. Must still sign in.
  const { scryptSync, randomBytes } = await import('node:crypto');
  const salt = randomBytes(16);
  const derived = scryptSync('legacy-password-1234', salt, 64);
  const passwordHash = salt.toString('hex') + ':' + derived.toString('hex');
  const stamp = new Date().toISOString();
  db.prepare('INSERT INTO users (id, nickname, email, password_hash, token_hash, session_expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('legacy-resident-id', 'LegacyResident', null, passwordHash, 'legacy-token-hash', '2099-01-01T00:00:00.000Z', stamp, stamp);
  closeDatabase();
`], { cwd: new URL('..', import.meta.url), env: { ...process.env, NODE_ENV: 'test', DATA_DIR: dataDir }, encoding: 'utf8', timeout: 10_000 });
if (establishedTown.status !== 0) throw new Error(establishedTown.stderr || establishedTown.stdout
  || establishedTown.error?.message || `Established town fixture failed: signal=${establishedTown.signal}, status=${establishedTown.status}`);
const server = spawn(process.execPath, ['dist/index.js'], {
  cwd: new URL('..', import.meta.url),
  env: {
    ...process.env, PORT: String(port), DATA_DIR: dataDir,
    ADMIN_USERNAME: 'operator', ADMIN_PASSWORD: 'integration-admin-password',
    ADMIN_ACCOUNTS_JSON: JSON.stringify({ reviewer: 'integration-reviewer-password' }),
    AUTO_BACKUP_ENABLED: 'false', ALLOWED_ORIGINS: `http://127.0.0.1:${port}`,
    // The suite signs up more residents than the production per-IP default.
    MAX_REGISTRATIONS_PER_IP: '12',
    PHYSICS_LAB_API_BASE: `http://127.0.0.1:${physicsLabPort}`,
    BIGMODEL_API_KEY: 'integration-api-key', BIGMODEL_MODERATION_URL: `http://127.0.0.1:${moderationPort}/moderations`,
  },
  stdio: ['ignore', 'pipe', 'inherit'],
});
let serverStartupOutput = '';
server.stdout.on('data', (chunk) => {
  serverStartupOutput = `${serverStartupOutput}${chunk}`.slice(-16_384);
});

const RESIDENT_PASSWORD = 'resident-password-1234';
// Email is the account credential; derive a stable one from the display name so
// repeated connections for the same resident hit the same account.
const emailFor = (name) => `${name.toLowerCase().normalize('NFKC').replace(/[^a-z0-9]+/g, '-') || 'resident'}@example.com`;

const connect = (name, options = {}) => new Promise((resolve, reject) => {
  const email = options.email ?? emailFor(name);
  const password = options.password ?? RESIDENT_PASSWORD;
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  const messages = [];
  let ready = false;
  const timeout = setTimeout(() => { socket.terminate(); reject(new Error(`Timed out waiting for hello for ${name}`)); }, 5_000);
  socket.on('message', (raw) => {
    const message = JSON.parse(raw);
    messages.push(message);
    if (message.type === 'hello') { ready = true; clearTimeout(timeout); resolve({ socket, hello: message, messages }); }
    // Only pre-hello errors are authentication failures; gameplay errors
    // arriving after `hello` belong to the scenario under test.
    else if (message.type === 'error' && !ready) { clearTimeout(timeout); socket.terminate(); reject(new Error(`Unexpected auth error for ${name}: ${message.message}`)); }
  });
  socket.on('error', (event) => { clearTimeout(timeout); reject(event); });
  socket.on('open', () => socket.send(JSON.stringify({ type: 'hello', email, password, name })));
});

const connectExpectingError = (name, options = {}) => new Promise((resolve, reject) => {
  const email = options.email ?? emailFor(name);
  const password = options.password ?? RESIDENT_PASSWORD;
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  const timeout = setTimeout(() => { socket.terminate(); reject(new Error(`Timed out waiting for auth error for ${name}`)); }, 5_000);
  socket.on('message', (raw) => {
    const message = JSON.parse(raw);
    if (message.type === 'error') { clearTimeout(timeout); socket.close(); resolve(message); }
    else if (message.type === 'hello') { clearTimeout(timeout); socket.terminate(); reject(new Error(`${name} unexpectedly signed in instead of being rejected`)); }
  });
  socket.on('error', (event) => { clearTimeout(timeout); reject(event); });
  socket.on('open', () => socket.send(JSON.stringify({ type: 'hello', email, password, name })));
});

const rejectedWebSocketOrigin = () => new Promise((resolve, reject) => {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`, { origin: 'https://evil.example' });
  const timeout = setTimeout(() => { socket.terminate(); reject(new Error('Timed out waiting for rejected WebSocket origin')); }, 3_000);
  socket.once('unexpected-response', (_request, response) => {
    clearTimeout(timeout); response.resume(); resolve(response.statusCode);
  });
  socket.once('open', () => { clearTimeout(timeout); socket.close(); reject(new Error('Untrusted WebSocket origin was accepted')); });
  socket.once('error', () => { /* unexpected-response is authoritative */ });
});

const waitForClose = (client) => new Promise((resolve, reject) => {
  if (client.socket.readyState === client.socket.CLOSED) return resolve();
  const timeout = setTimeout(() => reject(new Error('Timed out waiting for socket close')), 3_000);
  client.socket.once('close', () => { clearTimeout(timeout); resolve(); });
});

const waitFor = (client, type, predicate = () => true, since = 0) => {
  const callSite = new Error().stack?.split('\n')[2]?.trim() ?? 'unknown';
  return new Promise((resolve, reject) => {
    // `since` scopes the history scan to messages after a recorded index so a
    // repeated action never matches the response of an earlier identical one.
    const existing = client.messages.slice(Math.max(0, since)).find((message) => message.type === type && predicate(message));
    if (existing) return resolve(existing);
    const timeout = setTimeout(() => { writeFileSync(join(tmpdir(), 'server-startup-dump.log'), serverStartupOutput); reject(new Error(`Timed out waiting for ${type} (client=${client.hello?.user?.nickname ?? 'unknown'}, recent=[${client.messages.slice(-4).map((message) => `${message.type}:${message.message ?? message.event?.type ?? ''}`).join(' | ')}], called=${callSite})`)); }, 15_000);
    const listener = (raw) => {
      const message = JSON.parse(raw);
      if (message.type !== type || !predicate(message)) return;
      clearTimeout(timeout);
      client.socket.off('message', listener);
      resolve(message);
    };
    client.socket.on('message', listener);
  });
};

const send = (client, message) => client.socket.send(JSON.stringify(message));
const waitForServer = () => new Promise((resolve, reject) => {
  if (serverStartupOutput.includes('listening')) {
    resolve();
    return;
  }
  const cleanup = () => {
    clearTimeout(timeout);
    server.stdout.off('data', onData);
    server.off('exit', onExit);
  };
  const onData = (chunk) => {
    if (!chunk.toString().includes('listening')) return;
    cleanup();
    resolve();
  };
  const onExit = (code, signal) => {
    cleanup();
    reject(new Error(`Server exited before startup (code=${code}, signal=${signal}): ${serverStartupOutput}`));
  };
  const timeout = setTimeout(() => {
    cleanup();
    reject(new Error(`Server did not start: ${serverStartupOutput}`));
  }, 5_000);
  server.stdout.on('data', onData);
  server.once('exit', onExit);
  if (serverStartupOutput.includes('listening')) {
    cleanup();
    resolve();
  }
});

const poll = async (operation, predicate, description) => {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const value = await operation();
    if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${description}`);
};

let alice;
let bob;
let charlie;
let requester;
try {
  checkCityErrorMappings();
  await waitForServer();

  if (await rejectedWebSocketOrigin() !== 401) throw new Error('Untrusted WebSocket origins must be rejected during the handshake');

  const adminOrigin = `http://127.0.0.1:${port}`;
  const adminBase = `${adminOrigin}/admin/api`;
  const unauthenticated = await fetch(`${adminBase}/overview`);
  if (unauthenticated.status !== 401 || unauthenticated.headers.get('cache-control') !== 'no-store') throw new Error('Admin API must reject unauthenticated requests without caching');

  // The admin HTML shell must never be cached, and it must reference the
  // fingerprinted asset URLs so that updated JS/CSS is served immediately
  // after a deploy rather than from a stale long-lived cache.
  const adminHtmlResponse = await fetch(`${adminOrigin}/admin/`);
  if (!adminHtmlResponse.ok || adminHtmlResponse.headers.get('cache-control') !== 'no-store') throw new Error('Admin HTML shell must never be cached');
  const adminHtml = await adminHtmlResponse.text();
  const versionedRefs = [...adminHtml.matchAll(/\/admin\/(app\.js|styles\.css)\?v=([0-9a-f]{16})/g)];
  if (versionedRefs.length !== 2) throw new Error('Admin HTML must fingerprint app.js and styles.css with a ?v= hash');
  const cssVersion = versionedRefs.find((match) => match[1] === 'styles.css')[2];
  const jsVersion = versionedRefs.find((match) => match[1] === 'app.js')[2];
  for (const [path, version] of [['/admin/styles.css', cssVersion], ['/admin/app.js', jsVersion]]) {
    const assetResponse = await fetch(`${adminOrigin}${path}?v=${version}`);
    if (!assetResponse.ok) throw new Error(`Admin asset ${path} must be served with a ?v= fingerprint`);
    const cacheControl = assetResponse.headers.get('cache-control') ?? '';
    if (!cacheControl.includes('immutable') || !cacheControl.includes('max-age=31536000')) throw new Error(`Admin asset ${path} must be cached immutably; got "${cacheControl}"`);
  }

  const rejectedOrigin = await fetch(`${adminBase}/login`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ username: 'operator', password: 'integration-admin-password' }),
  });
  if (rejectedOrigin.status !== 403) throw new Error('Admin sign-in must reject untrusted origins');
  const login = await fetch(`${adminBase}/login`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ username: 'operator', password: 'integration-admin-password' }),
  });
  const loginPayload = await login.json();
  const cookie = login.headers.get('set-cookie')?.split(';', 1)[0];
  if (!login.ok || !cookie || !loginPayload.csrf || !login.headers.get('set-cookie')?.includes('HttpOnly')) throw new Error('Admin sign-in must issue an HttpOnly session and CSRF token');
  const reviewerLogin = await fetch(`${adminBase}/login`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ username: 'reviewer', password: 'integration-reviewer-password' }),
  });
  const reviewerPayload = await reviewerLogin.json();
  if (!reviewerLogin.ok || reviewerPayload.actor !== 'reviewer' || !reviewerPayload.csrf || !reviewerLogin.headers.get('set-cookie')) throw new Error('Each configured administrator account must be able to sign in independently');
  const missingCsrf = await fetch(`${adminBase}/backups`, { method: 'POST', headers: { cookie, origin: adminOrigin } });
  if (missingCsrf.status !== 403) throw new Error('Admin mutations must require CSRF verification');
  const invalidJsonRequest = await fetch(`${adminOrigin}/town-api/works/query`, {
    method: 'POST', headers: { origin: adminOrigin }, body: '{}',
  });
  if (invalidJsonRequest.status !== 415) throw new Error('JSON proxy endpoints must enforce Content-Type');

  alice = await connect('Alice');
  bob = await connect('Bob');
  await waitFor(alice, 'player.joined', (message) => message.player.id === bob.hello.user.id);
  charlie = await connect('Charlie');
  await waitFor(alice, 'player.joined', (message) => message.player.id === charlie.hello.user.id);

  if (alice.hello.weather !== 'clear') throw new Error(`New residents must receive the current server weather, got ${alice.hello.weather}`);
  const initialWeather = await fetch(`${adminBase}/weather`, { headers: { cookie } });
  const initialWeatherPayload = await initialWeather.json();
  if (!initialWeather.ok || initialWeatherPayload.weather !== 'clear') throw new Error('Admin weather GET must return the current server weather');
  const weatherUpdate = await fetch(`${adminBase}/weather`, {
    method: 'POST',
    headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ weather: 'rain' }),
  });
  const weatherUpdatePayload = await weatherUpdate.json();
  if (!weatherUpdate.ok || weatherUpdatePayload.weather !== 'rain') throw new Error('Admin weather POST must accept a valid weather value');
  for (const client of [alice, bob, charlie]) {
    const weatherMessage = await waitFor(client, 'world.weather', (message) => message.weather === 'rain');
    if (weatherMessage.weather !== 'rain') throw new Error('Weather updates must broadcast the new server weather');
  }
  const restoredWeather = await fetch(`${adminBase}/weather`, {
    method: 'POST',
    headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ weather: 'clear' }),
  });
  if (!restoredWeather.ok) throw new Error('Integration setup must restore the default server weather');

  // World config: GET exposes weather + resolved building unlock states, and
  // an override opens a story-locked building and broadcasts the new catalog.
  const worldState = await fetch(`${adminBase}/world`, { headers: { cookie } });
  const worldPayload = await worldState.json();
  if (!worldState.ok || worldPayload.weather?.value !== 'clear' || typeof worldPayload.weather?.autoBroadcast !== 'boolean') throw new Error('Admin world GET must expose the persisted weather config');
  const yearTownCatalog = worldPayload.yearTownCatalog;
  const sceneUrl = `${adminOrigin}/town-api/scene-mode`;
  const writeMode = (minimal, authHeaders) => fetch(`${adminBase}/world/scene-mode`, {
    method: 'POST', headers: { origin: adminOrigin, 'content-type': 'application/json', ...authHeaders },
    body: JSON.stringify({ minimal }),
  });
  const adminHeaders = { cookie, 'x-csrf-token': loginPayload.csrf };
  const initialScene = await fetch(sceneUrl);
  assert.equal(initialScene.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await initialScene.json(), { minimal: true });
  assert.deepEqual(alice.hello.sceneMode, { minimal: true });
  assert.deepEqual(worldPayload.sceneMode, { minimal: true });
  assert.equal((await writeMode(false, {})).status, 401);
  assert.equal((await writeMode(false, { cookie })).status, 403);
  assert.deepEqual(await (await writeMode(false, adminHeaders)).json(), { minimal: false });
  assert.equal((await writeMode('true', adminHeaders)).status, 400);
  assert.deepEqual(await (await fetch(sceneUrl)).json(), { minimal: false });
  await waitFor(alice, 'world.scene-mode', (message) => message.minimal === false);
  if (!Array.isArray(yearTownCatalog) || yearTownCatalog.length !== 115) throw new Error('Admin world GET must expose the 115-entry year-town catalog');
  const townSample = yearTownCatalog.find((entry) => entry.id === 'yt-w2022-01');
  if (!townSample || townSample.townId !== 'island-2022' || townSample.num !== '2201' || typeof townSample.x !== 'number' || typeof townSample.z !== 'number' || typeof townSample.storyLocked !== 'boolean') throw new Error('Admin world year-town catalog entries must keep the YearTownCatalogEntry structure');
  if (yearTownCatalog.some((entry) => typeof entry.id !== 'string' || typeof entry.label !== 'string' || typeof entry.townId !== 'string')) throw new Error('Admin world year-town catalog entries must be fully labeled');
  const litreview = worldPayload.states?.find((state) => state.id === 'litreview');
  if (!litreview || litreview.state !== 'locked' || litreview.defaultState !== 'locked') throw new Error('Admin world GET must resolve litreview as locked by default');
  const openLitreview = await fetch(`${adminBase}/world/buildings`, {
    method: 'POST',
    headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ overrides: { litreview: 'open' } }),
  });
  const openPayload = await openLitreview.json();
  if (!openLitreview.ok || openPayload.overrides?.litreview !== 'open') throw new Error('Admin building overrides must persist an open override');
  const openedState = openPayload.states?.find((state) => state.id === 'litreview');
  if (openedState?.state !== 'open') throw new Error('An open override must resolve the building as globally unlocked');
  const catalogMessage = await waitFor(alice, 'world.catalog', (message) => Array.isArray(message.catalog?.globallyUnlockedBuildings));
  if (!catalogMessage.catalog.globallyUnlockedBuildings.includes('litreview')) throw new Error('Saving overrides must broadcast a catalog with the globally unlocked building');
  const lockedWeather = await fetch(`${adminBase}/world/weather`, {
    method: 'POST',
    headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ weather: 'snow', autoBroadcast: false }),
  });
  const lockedWeatherPayload = await lockedWeather.json();
  if (!lockedWeather.ok || lockedWeatherPayload.weather?.value !== 'snow' || lockedWeatherPayload.weather?.autoBroadcast !== false) throw new Error('Admin world weather must persist the broadcast toggle');
  const restoredWorld = await fetch(`${adminBase}/world/weather`, {
    method: 'POST',
    headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ weather: 'clear', autoBroadcast: true }),
  });
  const clearedOverrides = await fetch(`${adminBase}/world/buildings`, {
    method: 'POST',
    headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ overrides: {} }),
  });
  if (!restoredWorld.ok || !clearedOverrides.ok) throw new Error('Integration setup must restore the default world config');

  const overview = await fetch(`${adminBase}/overview`, { headers: { cookie } });
  const overviewPayload = await overview.json();
  if (!overview.ok || overviewPayload.summary.users !== 4 || overviewPayload.online !== 3 || !overviewPayload.integrity.ok) throw new Error('Admin overview must report live and persisted health');
  const backupResponse = await fetch(`${adminBase}/backups`, {
    method: 'POST', headers: { cookie, origin: adminOrigin, 'x-csrf-token': loginPayload.csrf },
  });
  const backupPayload = await backupResponse.json();
  if (backupResponse.status !== 201 || !backupPayload.backup?.name || backupPayload.backup.bytes <= 0) throw new Error('Admin API must create a verified online database backup');
  const sidecarPath = join(dataDir, 'backups', `${backupPayload.backup.name}.manifest.json`);
  const sidecar = existsSync(sidecarPath) ? JSON.parse(readFileSync(sidecarPath, 'utf8')) : null;
  if (!sidecar || sidecar.name !== backupPayload.backup.name || sidecar.sha256 !== backupPayload.backup.sha256) throw new Error('Verified backups must include an immutable checksum sidecar');
  const backupDownload = await fetch(`${adminBase}/backups/${backupPayload.backup.name}`, { headers: { cookie } });
  if (!backupDownload.ok || !backupDownload.headers.get('content-type')?.includes('sqlite') || (await backupDownload.arrayBuffer()).byteLength <= 0) throw new Error('Admin API must download a database backup');
  const backupVerify = await fetch(`${adminBase}/backups/${backupPayload.backup.name}/verify`, {
    method: 'POST', headers: { cookie, origin: adminOrigin, 'x-csrf-token': loginPayload.csrf },
  });
  const backupVerifyPayload = await backupVerify.json();
  if (!backupVerify.ok || !backupVerifyPayload.backup?.verified || backupVerifyPayload.backup.sha256 !== backupPayload.backup.sha256) throw new Error('Admin API must re-verify backup integrity and checksum');

  // Off-site OSS backups: without OSS_ENABLED the endpoints must fail closed,
  // while the authenticated overview must report the feature as disabled.
  const offsiteDisabled = await fetch(`${adminBase}/offsite/backups`, { headers: { cookie } });
  if (offsiteDisabled.status !== 503) throw new Error('Off-site backup endpoints must return 503 when OSS is not configured');
  const offsiteUploadDisabled = await fetch(`${adminBase}/offsite/backups/${backupPayload.backup.name}/upload`, {
    method: 'POST', headers: { cookie, origin: adminOrigin, 'x-csrf-token': loginPayload.csrf },
  });
  if (offsiteUploadDisabled.status !== 503) throw new Error('Off-site backup upload must return 503 when OSS is not configured');
  const offsiteRestoreDisabled = await fetch(`${adminBase}/offsite/backups/${backupPayload.backup.name}/restore`, {
    method: 'POST', headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ confirm: true }),
  });
  if (offsiteRestoreDisabled.status !== 503) throw new Error('Off-site backup restore must return 503 when OSS is not configured');
  const localRestoreUnconfirmed = await fetch(`${adminBase}/backups/${backupPayload.backup.name}/restore`, {
    method: 'POST', headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({}),
  });
  if (localRestoreUnconfirmed.status !== 400) throw new Error('Backup restore must require a confirmation payload');
  const overviewWithOffsite = await fetch(`${adminBase}/overview`, { headers: { cookie } });
  const overviewWithOffsitePayload = await overviewWithOffsite.json();
  if (!overviewWithOffsite.ok || overviewWithOffsitePayload.offsite?.enabled !== false) throw new Error('Admin overview must report off-site backups as disabled when OSS is not configured');
  const snapshotDisabled = await fetch(`${adminOrigin}/internal/deploy/snapshot`, { method: 'POST' });
  if (snapshotDisabled.status !== 404) throw new Error('Deploy snapshot endpoint must stay hidden when DEPLOY_SNAPSHOT_TOKEN is not configured');

  if (alice.hello.progress.currency !== 1200) throw new Error('New residents must receive configured initial currency');
  if (alice.hello.catalog.buildingPrices.activity !== 0) throw new Error('Building unlocks must be free');
  if (alice.hello.catalog.buildingPrices.wushi_restaurant !== 0) throw new Error('The Wushi restaurant must be available in the city catalog');
  if (alice.hello.catalog.buildingUnlockable.litreview !== false) throw new Error('Literature review must remain story-locked');
  if (!alice.hello.progress.unlockedBuildings.includes('writingclub_outer')) throw new Error('The wild mushroom restaurant must be unlocked by default');

  send(bob, { type: 'progress.filmCity.experience' });
  const firstFilmCityExperience = await waitFor(bob, 'progress.updated', (message) => message.event?.type === 'film_city.experience' && message.event.purchased === true);
  if (firstFilmCityExperience.progress.currency !== 800 || firstFilmCityExperience.event.price !== 400) throw new Error('Film city experience must atomically deduct 400 currency');
  send(bob, { type: 'progress.filmCity.experience' });
  await waitFor(bob, 'progress.updated', (message) => message.event?.type === 'film_city.experience' && message.progress.currency === 400);
  send(bob, { type: 'progress.filmCity.experience' });
  await waitFor(bob, 'progress.updated', (message) => message.event?.type === 'film_city.experience' && message.progress.currency === 0);
  send(bob, { type: 'progress.filmCity.experience' });
  await waitFor(bob, 'error', (message) => message.message === 'Insufficient currency');

  send(alice, { type: 'story.get', storyId: 'sample-story' });
  const freshStory = await waitFor(alice, 'story.updated', (message) => message.event?.type === 'story.loaded' && message.story?.storyId === 'sample-story');
  if (freshStory.story.nodeId !== 'start' || freshStory.story.visitCount !== 0 || Object.keys(freshStory.story.flags).length !== 0) throw new Error('New story progress must start from a clean server state');
  send(alice, { type: 'story.update', storyId: 'sample-story', definitionVersion: 3, nodeId: 'first-signal', flags: { heardWhisper: true, signalCount: 1 }, visit: true });
  const storyStep = await waitFor(alice, 'story.updated', (message) => message.event?.type === 'story.updated' && message.story?.nodeId === 'first-signal');
  if (storyStep.story.definitionVersion !== 3 || !storyStep.story.flags.heardWhisper || storyStep.story.flags.signalCount !== 1 || storyStep.story.visitCount !== 1) throw new Error('Story decisions must persist definition version, node, flags, and visit count');
  send(alice, { type: 'story.update', storyId: 'sample-story', ending: 'reconciled', flags: { heardWhisper: false } });
  const storyEnding = await waitFor(alice, 'story.updated', (message) => message.story?.ending === 'reconciled');
  if (storyEnding.story.flags.heardWhisper !== false || storyEnding.story.visitCount !== 1) throw new Error('Story updates must merge flags without resetting other state');

  assert.equal(alice.hello.catalog.buildingUnlockable.library, false);
  for (const type of ['progress.building.visit', 'progress.building.unlock']) {
    // Start after earlier messages so both requests must receive their own error.
    const previousMessages = alice.messages.length;
    send(alice, { type, buildingId: 'library' });
    const rejection = await poll(() => alice.messages.slice(previousMessages).find((message) => message.type === 'error'), Boolean, `${type} pending rejection`);
    assert.deepEqual(rejection, { type: 'error', message: 'Building is not built' });
  }

  send(alice, { type: 'progress.building.unlock', buildingId: 'litreview' });
  await waitFor(alice, 'error', (message) => message.message === 'Building is story-locked');
  send(alice, { type: 'progress.building.visit', buildingId: 'litreview' });
  await waitFor(alice, 'error', (message) => message.message === 'Building is story-locked');

  // The core House of Commons still exercises personal unlock validation;
  // collectively completed projects are open to everyone.
  send(alice, { type: 'progress.building.visit', buildingId: 'commons' });
  await waitFor(alice, 'error', (message) => message.message === 'Building is locked');
  send(alice, { type: 'progress.building.unlock', buildingId: 'activity' });
  await waitFor(alice, 'progress.updated', (message) => message.event?.type === 'building.unlocked' && message.event.buildingId === 'activity' && message.progress.currency === 1200);
  send(alice, { type: 'progress.building.visit', buildingId: 'activity' });
  await waitFor(alice, 'progress.updated', (message) => message.event?.type === 'building.visited' && message.progress.visitedBuildings.includes('activity'));
  send(alice, { type: 'progress.building.unlock', buildingId: 'bulletin' });
  await waitFor(alice, 'progress.updated', (message) => message.event?.type === 'building.unlocked' && message.event.buildingId === 'bulletin');
  send(alice, { type: 'progress.building.visit', buildingId: 'bulletin' });
  const secondVisit = await waitFor(alice, 'progress.updated', (message) => message.event?.type === 'building.visited' && message.event.buildingId === 'bulletin');
  if (!secondVisit.event.welcomeItemsGranted || secondVisit.progress.inventory.city_guide !== 1 || secondVisit.progress.inventory.city_badge !== 1) throw new Error('Second unique building visit must grant the starter inventory once');
  send(alice, { type: 'progress.building.visit', buildingId: 'bulletin' });
  const duplicateVisit = await waitFor(alice, 'progress.updated', (message) => message.event?.type === 'building.visited' && message.event.buildingId === 'bulletin' && message.event.welcomeItemsGranted === false);
  if (duplicateVisit.event.welcomeItemsGranted || duplicateVisit.progress.inventory.city_guide !== 1) throw new Error('Repeated building visits must not duplicate starter items');
  send(alice, { type: 'progress.building.visit', buildingId: 'writingclub_outer' });
  await waitFor(alice, 'progress.updated', (message) => message.event?.type === 'building.visited' && message.event.buildingId === 'writingclub_outer');

  // Forced lock: an admin override revokes access even from residents who
  // already unlocked the building, then clears back to normal.
  const forceLock = await fetch(`${adminBase}/world/buildings`, {
    method: 'POST',
    headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ overrides: { activity: 'locked' } }),
  });
  if (!forceLock.ok) throw new Error('Admin must be able to force-lock an owned building');
  send(alice, { type: 'progress.building.visit', buildingId: 'activity' });
  await waitFor(alice, 'error', (message) => message.message === 'Building is story-locked');
  const clearForceLock = await fetch(`${adminBase}/world/buildings`, {
    method: 'POST',
    headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ overrides: {} }),
  });
  if (!clearForceLock.ok) throw new Error('Integration setup must clear building overrides');
  send(alice, { type: 'progress.building.visit', buildingId: 'activity' });
  await waitFor(alice, 'progress.updated', (message) => message.event?.type === 'building.visited' && message.event.buildingId === 'activity');

  send(alice, { type: 'progress.shop.buy', productId: 'dragonwell_tea', quantity: 2 });
  const purchase = await waitFor(alice, 'progress.updated', (message) => message.event?.type === 'shop.purchased');
  if (purchase.progress.inventory.dragonwell_tea !== 2 || purchase.progress.currency !== 1140) throw new Error('Shop purchase must atomically merge inventory and deduct currency');
  send(alice, { type: 'progress.achievement.unlock', achievementId: 'first_building' });
  const achievement = await waitFor(alice, 'progress.updated', (message) => message.event?.type === 'achievement.unlocked' && message.event.achievementId === 'first_building');
  if (achievement.event.reward !== 20 || achievement.progress.currency !== 1160) throw new Error('Achievement must grant its configured currency reward');
  send(alice, { type: 'progress.achievement.unlock', achievementId: 'first_building' });
  const duplicateAchievement = await waitFor(alice, 'progress.updated', (message) => message.event?.type === 'achievement.unlocked' && message.event.achievementId === 'first_building' && message.event.reward === 0);
  if (duplicateAchievement.progress.currency !== 1160) throw new Error('Achievement rewards must be idempotent');
  send(alice, { type: 'progress.achievement.unlock', achievementId: 'echo_unnoticed' });
  const unverifiedAchievement = await waitFor(alice, 'progress.updated', (message) => message.event?.type === 'achievement.unlocked' && message.event.achievementId === 'echo_unnoticed');
  if (unverifiedAchievement.event.reward !== 0 || unverifiedAchievement.progress.currency !== 1160) throw new Error('Client-only achievement claims must not mint currency');
  send(alice, { type: 'progress.item.consume', itemId: 'dragonwell_tea', quantity: 1 });
  const consumed = await waitFor(alice, 'progress.updated', (message) => message.event?.type === 'item.consumed');
  if (consumed.progress.inventory.dragonwell_tea !== 1) throw new Error('Consuming an item must persist the remaining quantity');
  send(alice, { type: 'progress.item.consume', itemId: 'dragonwell_tea', quantity: 1 });
  const consumedLast = await waitFor(alice, 'progress.updated', (message) => message.event?.type === 'item.consumed' && message.progress.inventory.dragonwell_tea === undefined);
  if ('dragonwell_tea' in consumedLast.progress.inventory) throw new Error('Consuming the last item must remove its inventory row');
  send(alice, { type: 'progress.reward.claim', rewardId: 'mandarin_daily' });
  const daily = await waitFor(alice, 'progress.updated', (message) => message.event?.type === 'reward.claimed' && message.event.claimed === true);
  if (daily.progress.inventory.mandarin !== 1) throw new Error('Daily reward must grant one item');
  send(alice, { type: 'progress.reward.claim', rewardId: 'mandarin_daily' });
  const repeatedDaily = await waitFor(alice, 'progress.updated', (message) => message.event?.type === 'reward.claimed' && message.event.claimed === false);
  if (repeatedDaily.progress.inventory.mandarin !== 1) throw new Error('Daily reward must only be granted once per Shanghai day');
  send(alice, { type: 'progress.reward.claim', rewardId: 'tirpitz_beach' });
  const beachReward = await waitFor(alice, 'progress.updated', (message) => message.event?.rewardId === 'tirpitz_beach' && message.event.claimed === true);
  if (beachReward.progress.inventory.tirpitz_card !== 1) throw new Error('Beach reward must grant the Tirpitz card');
  send(alice, { type: 'progress.reward.claim', rewardId: 'tirpitz_beach' });
  const repeatedBeachReward = await waitFor(alice, 'progress.updated', (message) => message.event?.rewardId === 'tirpitz_beach' && message.event.claimed === false);
  if (repeatedBeachReward.progress.inventory.tirpitz_card !== 1) throw new Error('Beach reward must only be granted once');
  send(alice, { type: 'progress.reward.claim', rewardId: 'ice_accept', claimSequence: 1 });
  const lemonadeReward = await waitFor(alice, 'progress.updated', (message) => message.event?.rewardId === 'ice_accept' && message.event.claimed === true);
  if (lemonadeReward.progress.inventory.ice_lemonade !== 1) throw new Error('Ice accept reward must grant one iced lemonade');
  send(alice, { type: 'progress.reward.claim', rewardId: 'ice_accept', claimSequence: 1 });
  const retriedLemonadeReward = await waitFor(alice, 'progress.updated', (message) => message.event?.rewardId === 'ice_accept' && message.event.claimSequence === 1 && message.event.claimed === false);
  if (retriedLemonadeReward.event.accepted !== true || retriedLemonadeReward.progress.inventory.ice_lemonade !== 1) throw new Error('Retrying an acknowledged Ice reward must not grant a duplicate item');
  send(alice, { type: 'progress.item.consume', itemId: 'ice_lemonade', quantity: 1 });
  const consumedLemonade = await waitFor(alice, 'progress.updated', (message) => message.event?.type === 'item.consumed' && message.event.itemId === 'ice_lemonade');
  if ('ice_lemonade' in consumedLemonade.progress.inventory) throw new Error('The cat cafe ice wall must be able to consume the iced lemonade reward');
  send(alice, { type: 'progress.reward.claim', rewardId: 'ice_accept', claimSequence: 2 });
  const repeatedLemonadeReward = await waitFor(alice, 'progress.updated', (message) => message.event?.rewardId === 'ice_accept' && message.event.claimed === true);
  if (repeatedLemonadeReward.progress.inventory.ice_lemonade !== 1) throw new Error('Every Ice accept ending must grant another iced lemonade');
  send(alice, { type: 'progress.reward.claim', rewardId: 'ice_reject', claimSequence: 1 });
  const crownReward = await waitFor(alice, 'progress.updated', (message) => message.event?.rewardId === 'ice_reject' && message.event.claimed === true);
  send(alice, { type: 'progress.reward.claim', rewardId: 'ice_reject', claimSequence: 2 });
  const repeatedCrownReward = await waitFor(alice, 'progress.updated', (message) => message.event?.rewardId === 'ice_reject' && message.event.claimed === true && message.progress.inventory.ice_wet_crown === 2);
  if (crownReward.progress.inventory.ice_wet_crown !== 1 || repeatedCrownReward.progress.inventory.ice_wet_crown !== 2) throw new Error('Every Ice reject ending must grant another wet crown');
  send(alice, { type: 'progress.achievement.unlock', achievementId: 'cat_death_remembrance' });
  const catDeathAchievement = await waitFor(alice, 'progress.updated', (message) => message.event?.type === 'achievement.unlocked' && message.event.achievementId === 'cat_death_remembrance');
  if (!catDeathAchievement.progress.achievements.includes('cat_death_remembrance') || catDeathAchievement.progress.currency !== 1160) throw new Error('Completing Cat Death must persist its zero-currency remembrance achievement');

  send(bob, { type: 'position', position: { x: 3, y: 0, z: 4, rotation: 1 } });
  await waitFor(alice, 'player.moved', (message) => message.playerId === bob.hello.user.id && message.position.x === 3);
  // Far-north walks (星语北城 ground reaches z=-86.5) must stay valid; the old
  // ±80 bound rejected them as "Invalid position".
  send(bob, { type: 'position', position: { x: 0, y: 0, z: -84 } });
  await waitFor(alice, 'player.moved', (message) => message.playerId === bob.hello.user.id && message.position.z === -84);
  // Both terrain trail endpoints and their walkable margins reach other clients.
  for (const z of [-121, -113, 96, 104]) {
    send(bob, { type: 'position', position: { x: 74, y: 1.5, z } });
    await waitFor(alice, 'player.moved', (message) => message.playerId === bob.hello.user.id && message.position.z === z && message.position.y === 1.5);
  }
  // North-trail east margin (N4 x=74 + 8 = 82) must stay valid too.
  send(bob, { type: 'position', position: { x: 82, y: 1.2, z: -110 } });
  await waitFor(alice, 'player.moved', (message) => message.playerId === bob.hello.user.id && message.position.x === 82);

  send(alice, { type: 'chat', text: 'a'.repeat(501) });
  await waitFor(alice, 'error', (message) => message.message === 'Invalid chat message');
  send(alice, { type: 'chat', text: 'clean\u0000chat' });
  await waitFor(bob, 'chat', (message) => message.text === 'cleanchat');
  send(alice, { type: 'chat', text: 'integration-chat' });
  const approvedChat = await waitFor(bob, 'chat', (message) => message.text === 'integration-chat');
  if (!Number.isInteger(approvedChat.messageId)) throw new Error('Chat broadcasts must include a persisted message id');
  await poll(
    () => fetch(`${adminBase}/chat?hidden=1`, { headers: { cookie } }).then((response) => response.json()),
    (payload) => payload.items?.some((item) => item.id === approvedChat.messageId && item.moderationStatus === 'approved'),
    'approved chat moderation',
  );

  send(alice, { type: 'chat', text: 'integration-blocked' });
  const blockedChat = await waitFor(bob, 'chat', (message) => message.text === 'integration-blocked');
  await waitFor(bob, 'chat.removed', (message) => message.messageId === blockedChat.messageId && message.reason === 'moderation');
  const moderatedChat = await poll(
    () => fetch(`${adminBase}/chat?hidden=1`, { headers: { cookie } }).then((response) => response.json()),
    (payload) => payload.items?.some((item) => item.id === blockedChat.messageId && item.moderationStatus === 'rejected'),
    'rejected chat audit trail',
  );
  const rejectedRecord = moderatedChat.items.find((item) => item.id === blockedChat.messageId);
  if (!rejectedRecord.hiddenAt || rejectedRecord.hiddenBy !== 'system:bigmodel' || rejectedRecord.moderationRiskTypes[0] !== 'test-policy-violation' || !rejectedRecord.moderationRequestId) {
    throw new Error('Rejected chat must retain the provider decision while becoming hidden');
  }
  const moderationAudit = await fetch(`${adminBase}/audit`, { headers: { cookie } }).then((response) => response.json());
  if (!moderationAudit.items?.some((item) => item.action === 'chat.moderation.reject' && item.target === String(blockedChat.messageId))) {
    throw new Error('Rejected chat must create an administrator audit record');
  }
  if (!moderationRequests.some((request) => request.body.model === 'moderation' && request.body.input === 'integration-blocked')) {
    throw new Error('Chat moderation must call the BigModel moderation endpoint');
  }

  send(bob, { type: 'chat.history' });
  const chatHistory = await waitFor(bob, 'chat.history', (message) => Array.isArray(message.messages) && message.messages.some((item) => item.text === 'integration-chat'));
  if (!chatHistory.messages.every((item, index, list) => index === 0 || list[index - 1].messageId < item.messageId)) {
    throw new Error('Chat history must be ordered oldest to newest');
  }
  if (chatHistory.messages.some((item) => item.text === 'integration-blocked')) {
    throw new Error('Chat history must exclude hidden messages');
  }
  const historyAuthor = chatHistory.messages.find((item) => item.text === 'integration-chat');
  if (historyAuthor.userId !== alice.hello.user.id || historyAuthor.nickname !== 'Alice' || !Number.isInteger(historyAuthor.messageId)) {
    throw new Error('Chat history must carry the persisted author identity');
  }

    // ── 身份校验 ─────────────────────────────────────────────
  const oneChar = await connect('A');
  if (oneChar.hello.user?.nickname !== 'A') throw new Error('A one-character display name must be accepted');
  oneChar.socket.close();
  const specialChars = await connect('小明!');
  if (specialChars.hello.user?.nickname !== '小明!') throw new Error('Display names may contain free-form characters');
  specialChars.socket.close();
  const noPassword = await connectExpectingError('小王', { password: '' });
  if (!noPassword) throw new Error('Missing password should be rejected');
  const shortPassword = await connectExpectingError('短密码', { password: 'short' });
  if (!shortPassword) throw new Error('A new account password shorter than 10 characters should be rejected');
  const wrongPassword = await connectExpectingError('Alice', { password: 'wrong-pass' });
  if (!wrongPassword) throw new Error('Wrong password should be rejected');

  // ── HTTP 账号接口：注册 / 登录 / 居民证 ───────────────────────
  const accountEmail = 'http-account@example.com';
  const accountPassword = 'http-account-password';
  const register = await fetch(`${adminOrigin}/town-api/account/login`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ email: accountEmail, password: accountPassword }),
  });
  const registered = await register.json();
  if (!register.ok || !registered.token) throw new Error('Registering via /town-api/account/login must return a session token');
  const relogin = await fetch(`${adminOrigin}/town-api/account/login`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ email: accountEmail, password: accountPassword }),
  });
  const reloggedIn = await relogin.json();
  if (!relogin.ok || !reloggedIn.token) throw new Error('Logging back in with the same email and password must succeed');
  const rejectedLogin = await fetch(`${adminOrigin}/town-api/account/login`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ email: accountEmail, password: 'wrong-account-password' }),
  });
  if (rejectedLogin.status !== 401) throw new Error('A wrong password must be rejected with 401');
  const signResident = await fetch(`${adminOrigin}/town-api/account/name`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ token: reloggedIn.token, name: 'HttpResident' }),
  });
  const signedResident = await signResident.json();
  if (!signResident.ok || signedResident.user?.nickname !== 'HttpResident' || signedResident.user?.verified !== false) {
    throw new Error('Signing the resident card over HTTP must set an unverified display name');
  }
  // A pre-email resident (email NULL) signs in with the legacy nickname.
  const legacyLogin = await fetch(`${adminOrigin}/town-api/account/login`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ email: 'LegacyResident', password: 'legacy-password-1234' }),
  });
  const legacyBody = await legacyLogin.json();
  if (!legacyLogin.ok || !legacyBody.token || legacyBody.user?.nickname !== 'LegacyResident') {
    throw new Error('A pre-email resident must still sign in with their nickname and password');
  }
  const legacyWrong = await fetch(`${adminOrigin}/town-api/account/login`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ email: 'LegacyResident', password: 'wrong-legacy-password' }),
  });
  if (legacyWrong.status !== 401) throw new Error('A wrong legacy password must be rejected with 401');

  // ── 认证徽标（可选）：物实昵称核验 ─────────────────────────────
  const certifyResident = await connect('TakenPlResident', { email: 'taken-pl@example.com' });
  if (certifyResident.hello.user.verified !== false) throw new Error('A resident must start unverified');
  const certifyWrong = await fetch(`${adminOrigin}/town-api/account/verify`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ token: certifyResident.hello.token, login: 'owner@example.com', password: 'wrong-password' }),
  });
  if (certifyWrong.status === 200) throw new Error('Wrong Physics Lab credentials must not certify a resident');
  const certifyMismatch = await fetch(`${adminOrigin}/town-api/account/verify`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ token: certifyResident.hello.token, login: 'other@example.com', password: 'pl-other-password' }),
  });
  if (certifyMismatch.status === 200) throw new Error('A mismatched Physics Lab nickname must not certify a resident');
  const certifyOk = await fetch(`${adminOrigin}/town-api/account/verify`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ token: certifyResident.hello.token, login: 'owner@example.com', password: 'pl-owner-password' }),
  });
  if (!certifyOk.ok) throw new Error('Owning the matching Physics Lab account must certify the resident');
  // Renaming the resident card revokes the badge: it is bound to the name that
  // was proven at verify time, not to the account.
  const certifyRename = await fetch(`${adminOrigin}/town-api/account/name`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ token: certifyResident.hello.token, name: 'RenamedAfterCert' }),
  });
  if (!certifyRename.ok) throw new Error('Renaming a resident card should succeed');
  const certifyRenamed = await certifyRename.json();
  if (certifyRenamed.user?.verified !== false || certifyRenamed.user?.nickname !== 'RenamedAfterCert') {
    throw new Error('Renaming the resident card must revoke the certification badge');
  }
  certifyResident.socket.close();

  const buildingId = 'residence:3.00:4.00';
  bob.messages.length = 0;
  send(bob, { type: 'housing.claim', buildingId, name: '<script>alert(1)</script>' });
  await waitFor(bob, 'error', (message) => message.message === 'Invalid house name');
  bob.messages.length = 0;
  send(bob, { type: 'housing.claim', buildingId, name: 'A'.repeat(25) });
  await waitFor(bob, 'error', (message) => message.message === 'Invalid house name');
  send(alice, { type: 'housing.claim', buildingId, name: 'Integration Home' });
  await waitFor(bob, 'housing.updated', (message) => message.houses.some((house) => house.buildingId === buildingId));
  send(alice, { type: 'housing.kick', buildingId, userId: {} });
  await waitFor(alice, 'error', (message) => message.message === 'Invalid member');
  const healthAfterMaliciousMessage = await fetch(`${adminOrigin}/healthz`);
  if (!healthAfterMaliciousMessage.ok) throw new Error('Malformed housing messages must not terminate the server');

  const versionResponse = await fetch(`${adminOrigin}/town-api/version`);
  if (!versionResponse.ok) throw new Error('/town-api/version must respond 200');
  if (versionResponse.headers.get('cache-control') !== 'no-store') throw new Error('/town-api/version must be no-store (the client boot gate probes it every visit)');
  const versionBody = await versionResponse.json();
  if (typeof versionBody.fingerprint !== 'string' || versionBody.fingerprint.length !== 16) throw new Error('/town-api/version must expose a 16-char identity fingerprint');
  if ('version' in versionBody || 'commit' in versionBody || 'startedAt' in versionBody) throw new Error('/town-api/version must not disclose exact version, commit, or the server boot wall-clock');
  send(bob, { type: 'housing.apply', buildingId });
  const application = await waitFor(alice, 'housing.requests', (message) => message.requests.some((request) => request.kind === 'application' && request.requesterId === bob.hello.user.id));
  send(alice, { type: 'housing.accept', requestId: application.requests.find((request) => request.kind === 'application').id });
  await waitFor(bob, 'housing.updated', (message) => message.houses.some((house) => house.members.length === 2));

  send(alice, { type: 'housing.invite', buildingId, userId: charlie.hello.user.id });
  const invitation = await waitFor(charlie, 'housing.requests', (message) => message.requests.some((request) => request.kind === 'invite' && request.requesterId === alice.hello.user.id));
  send(charlie, { type: 'housing.decline', requestId: invitation.requests.find((request) => request.kind === 'invite').id });
  charlie.messages.length = 0;
  await waitFor(charlie, 'housing.requests', (message) => !message.requests.some((request) => request.kind === 'invite'));
  send(alice, { type: 'housing.invite', buildingId, userId: charlie.hello.user.id });
  const secondInvitation = await waitFor(charlie, 'housing.requests', (message) => message.requests.some((request) => request.kind === 'invite' && request.requesterId === alice.hello.user.id));
  send(charlie, { type: 'housing.accept', requestId: secondInvitation.requests.find((request) => request.kind === 'invite').id });
  await waitFor(alice, 'housing.updated', (message) => message.houses.some((house) => house.members.length === 3));
  alice.messages.length = 0;
  const editHouseMembers = await fetch(`${adminBase}/houses/${encodeURIComponent(buildingId)}`, {
    method: 'PATCH',
    headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ name: 'Integration Home', memberIds: [alice.hello.user.id, bob.hello.user.id] }),
  });
  if (!editHouseMembers.ok) throw new Error('Administrator must be able to remove a house member');
  await waitFor(alice, 'housing.updated', (message) => message.houses.some((house) => house.buildingId === buildingId && house.members.length === 2 && !house.members.some((member) => member.userId === charlie.hello.user.id)));
  send(alice, { type: 'housing.transfer', buildingId, userId: bob.hello.user.id });
  await waitFor(bob, 'housing.updated', (message) => message.houses.some((house) => house.ownerId === bob.hello.user.id));
  send(bob, { type: 'housing.release', buildingId });
  await waitFor(alice, 'housing.updated', (message) => !message.houses.some((house) => house.buildingId === buildingId));

  const adminDeletedBuildingId = 'residence:8.00:4.00';
  send(bob, { type: 'housing.claim', buildingId: adminDeletedBuildingId, name: 'Admin Deleted Home' });
  await waitFor(alice, 'housing.updated', (message) => message.houses.some((house) => house.buildingId === adminDeletedBuildingId));
  alice.messages.length = 0;
  const deleteHouse = await fetch(`${adminBase}/houses/${encodeURIComponent(adminDeletedBuildingId)}`, {
    method: 'DELETE', headers: { cookie, origin: adminOrigin, 'x-csrf-token': loginPayload.csrf },
  });
  if (!deleteHouse.ok) throw new Error('Administrator must be able to delete a house');
  await waitFor(alice, 'housing.updated', (message) => !message.houses.some((house) => house.buildingId === adminDeletedBuildingId));
  const housesAfterAdminDelete = await fetch(`${adminBase}/houses`, { headers: { cookie } }).then((response) => response.json());
  if (housesAfterAdminDelete.items.some((house) => house.buildingId === adminDeletedBuildingId)) throw new Error('Deleted houses must be removed from the admin housing list');

  // 相同昵称+正确密码登录返回同一个全局唯一 ID
  const aliceAgain = await connect('Alice');
  if (aliceAgain.hello.user.id !== alice.hello.user.id) throw new Error('Logging in again with the same nickname must restore the same user ID');
  if (aliceAgain.hello.user.id === bob.hello.user.id) throw new Error('Different residents must not share an ID');
  if ('dragonwell_tea' in aliceAgain.hello.progress.inventory || !aliceAgain.hello.progress.achievements.includes('first_building') || !aliceAgain.hello.progress.unlockedBuildings.includes('activity')) throw new Error('Cloud progression must survive reconnecting');
  send(aliceAgain, { type: 'story.get', storyId: 'sample-story' });
  const restoredStory = await waitFor(aliceAgain, 'story.updated', (message) => message.event?.type === 'story.loaded' && message.story?.storyId === 'sample-story');
  if (restoredStory.story.definitionVersion !== 3 || restoredStory.story.nodeId !== 'first-signal' || restoredStory.story.ending !== 'reconciled' || restoredStory.story.visitCount !== 1 || restoredStory.story.flags.heardWhisper !== false || restoredStory.story.flags.signalCount !== 1) throw new Error('Story progress must survive reconnecting');

  const marketCatalog = alice.hello.catalog;
  if (marketCatalog.store?.dayKey !== alice.hello.progress.daily?.dayKey || marketCatalog.dailyMissions?.length !== 2) throw new Error('Market catalog must provide the Shanghai day, daily missions, and rotating offer');
  send(aliceAgain, { type: 'progress.daily.checkin' });
  const checkIn = await waitFor(aliceAgain, 'progress.updated', (message) => message.event?.type === 'daily.checkin' && message.event.claimed === true);
  if (checkIn.event.reward !== 40 || checkIn.event.streak !== 1 || checkIn.progress.currency !== 1200 || !checkIn.progress.daily.checkInClaimed) throw new Error('First daily check-in must grant its server-owned reward exactly once');
  send(aliceAgain, { type: 'progress.daily.checkin' });
  const repeatedCheckIn = await waitFor(aliceAgain, 'progress.updated', (message) => message.event?.type === 'daily.checkin' && message.event.claimed === false);
  if (repeatedCheckIn.event.reward !== 0 || repeatedCheckIn.progress.currency !== 1200) throw new Error('A repeated check-in must not grant currency twice');
  send(aliceAgain, { type: 'progress.daily.mission.claim', missionId: 'market_walk_6' });
  const incompleteMission = await waitFor(aliceAgain, 'progress.updated', (message) => message.event?.type === 'daily.mission.claimed' && message.event.missionId === 'market_walk_6');
  if (incompleteMission.event.claimed !== false || incompleteMission.progress.currency !== 1200) throw new Error('The server must reject daily mission claims before their visit target is reached');
  send(aliceAgain, { type: 'progress.daily.mission.claim', missionId: 'market_walk_3' });
  const mission = await waitFor(aliceAgain, 'progress.updated', (message) => message.event?.type === 'daily.mission.claimed' && message.event.missionId === 'market_walk_3' && message.event.claimed === true);
  if (mission.event.reward !== 35 || mission.progress.currency !== 1235 || mission.progress.daily.visitedBuildings.length < 3) throw new Error('Visiting three distinct buildings must unlock the daily exploration reward');
  send(aliceAgain, { type: 'progress.daily.mission.claim', missionId: 'market_walk_3' });
  const repeatedMission = await waitFor(aliceAgain, 'progress.updated', (message) => message.event?.type === 'daily.mission.claimed' && message.event.missionId === 'market_walk_3' && message.event.claimed === false);
  if (repeatedMission.progress.currency !== 1235) throw new Error('A daily mission reward must be idempotent');
  const featuredId = marketCatalog.store.featuredProductId;
  const featuredProduct = marketCatalog.products[featuredId];
  const featuredUnitPrice = Math.max(1, Math.floor(featuredProduct.unitPrice * (100 - marketCatalog.store.discountPercent) / 100));
  send(aliceAgain, { type: 'progress.shop.buy', productId: featuredId, quantity: 2, dealDay: marketCatalog.store.dayKey });
  const featuredPurchase = await waitFor(aliceAgain, 'progress.updated', (message) => message.event?.type === 'shop.purchased' && message.event.productId === featuredId);
  if (featuredPurchase.event.pricePaid !== featuredUnitPrice * 2 || featuredPurchase.event.featured !== true || featuredPurchase.progress.currency !== 1235 - featuredUnitPrice * 2) throw new Error('The current featured offer must apply its server-calculated discount to bulk purchases');
  send(aliceAgain, { type: 'progress.shop.buy', productId: featuredId, quantity: 1, dealDay: '2000-01-01' });
  const expiredDealPurchase = await waitFor(aliceAgain, 'progress.updated', (message) => message.event?.type === 'shop.purchased' && message.event.productId === featuredId && message.event.quantity === 1);
  if (expiredDealPurchase.event.featured !== false || expiredDealPurchase.event.pricePaid !== featuredProduct.unitPrice) throw new Error('Expired featured deals must fall back to the regular server price');

  // 市集交易：合成、供货订单与托管挂单。所有断言基于消息前后的余额/库存差值，
  // 不依赖当日特惠或供货轮换的具体商品。trader 复用 aliceAgain 连接、买家复用
  // 一直在线的 charlie：认证限流为每 IP 60 秒 20 次，新增连接会把配额打爆。
  const trader = aliceAgain;
  const traderBaseSince = trader.messages.length;
  send(trader, { type: 'progress.get' });
  const traderBase = await waitFor(trader, 'progress.updated', (item) => !item.event, traderBaseSince);
  const tradeCatalog = traderBase.catalog;
  if (!tradeCatalog.recipes?.length || !tradeCatalog.dailySupplyOrder?.id || !tradeCatalog.tradeableItemIds?.includes('radish')) throw new Error('Market catalog must expose recipes, the daily supply order, and tradeable items');
  let traderInventory = traderBase.progress.inventory;
  let traderCurrency = traderBase.progress.currency;
  const trackTrader = (message) => { traderInventory = message.progress.inventory; traderCurrency = message.progress.currency; };
  const consumeAll = async (itemId) => {
    const owned = traderInventory[itemId] ?? 0;
    if (!owned) return;
    const since = trader.messages.length;
    send(trader, { type: 'progress.item.consume', itemId, quantity: owned });
    const message = await waitFor(trader, 'progress.updated', (item) => item.event?.type === 'item.consumed' && item.event.itemId === itemId, since);
    trackTrader(message);
  };
  const buyUnits = async (productId, quantity) => {
    const since = trader.messages.length;
    send(trader, { type: 'progress.shop.buy', productId, quantity });
    const message = await waitFor(trader, 'progress.updated', (item) => item.event?.type === 'shop.purchased' && item.event.productId === productId && item.event.quantity === quantity, since);
    trackTrader(message);
  };
  const craftOnce = async (recipeId) => {
    const since = trader.messages.length;
    send(trader, { type: 'market.recipe.craft', recipeId });
    const message = await waitFor(trader, 'progress.updated', (item) => item.event?.type === 'market.crafted' && item.event.recipeId === recipeId, since);
    trackTrader(message);
    return message;
  };
  const stockFor = async (itemId, needed, depth = 0) => {
    if (depth > 3) throw new Error(`Market test prep for ${itemId} recursed too deep`);
    while ((traderInventory[itemId] ?? 0) < needed) {
      if (tradeCatalog.products[itemId]) await buyUnits(itemId, needed - (traderInventory[itemId] ?? 0));
      else {
        const recipe = tradeCatalog.recipes?.find((entry) => entry.output.itemId === itemId);
        if (!recipe) throw new Error(`No shop product or recipe can produce ${itemId}`);
        for (const ingredient of recipe.ingredients) await stockFor(ingredient.itemId, ingredient.quantity * needed, depth + 1);
        await craftOnce(recipe.id);
      }
    }
  };
  const sinceMessage = (client, type, predicate, since) => waitFor(client, type, predicate, since);

  // 合成：清空食材后按配方买料、合成，产出进入背包且食材被扣除
  await consumeAll('beef');
  await consumeAll('radish');
  await buyUnits('beef', 1);
  await buyUnits('radish', 2);
  const sharedMealBefore = traderInventory.shared_meal ?? 0;
  await craftOnce('shared_meal');
  if ((traderInventory.beef ?? 0) !== 0 || (traderInventory.radish ?? 0) !== 0 || traderInventory.shared_meal !== sharedMealBefore + 1) throw new Error('Crafting must consume its recipe ingredients and add the output to the inventory');
  const craftFailSince = trader.messages.length;
  send(trader, { type: 'market.recipe.craft', recipeId: 'shared_meal' });
  const craftFailure = await sinceMessage(trader, 'error', (item) => item.message === 'Ingredient is not available', craftFailSince);
  if (!craftFailure) throw new Error('Crafting without ingredients must be rejected by the server');

  // 供货订单：按今日订单备货、交付得赏金，重复交付幂等
  const order = tradeCatalog.dailySupplyOrder;
  for (const requirement of order.requirements) await stockFor(requirement.itemId, requirement.quantity);
  const currencyBeforeOrder = traderCurrency;
  send(trader, { type: 'market.supply.fulfill', orderId: order.id });
  const fulfilledOrder = await waitFor(trader, 'progress.updated', (item) => item.event?.type === 'market.order.fulfilled' && item.event.orderId === order.id && item.event.fulfilled === true);
  trackTrader(fulfilledOrder);
  if (fulfilledOrder.event.reward !== order.reward || fulfilledOrder.progress.currency !== currencyBeforeOrder + order.reward || !fulfilledOrder.progress.daily.fulfilledOrders.includes(order.id)) throw new Error('Delivering the daily supply order must grant its server-owned reward exactly once');
  send(trader, { type: 'market.supply.fulfill', orderId: order.id });
  const repeatedOrder = await waitFor(trader, 'progress.updated', (item) => item.event?.type === 'market.order.fulfilled' && item.event.orderId === order.id && item.event.fulfilled === false);
  trackTrader(repeatedOrder);
  if (repeatedOrder.progress.currency !== currencyBeforeOrder + order.reward) throw new Error('A supply order must pay out once per day');

  // 挂单：上架即托管（库存扣减），他人购买后按单价×数量结算，下架退回物品
  await stockFor('radish', 2);
  const radishEscrowBefore = traderInventory.radish ?? 0;
  const currencyBeforeListing = traderCurrency;
  const createSince = trader.messages.length;
  send(trader, { type: 'market.listing.create', itemId: 'radish', quantity: 2, price: 77 });
  const createdListing = await waitFor(trader, 'progress.updated', (item) => item.event?.type === 'market.listing.created', createSince);
  trackTrader(createdListing);
  const listingId = createdListing.event.listingId;
  if (!listingId || (traderInventory.radish ?? 0) !== radishEscrowBefore - 2) throw new Error('Creating a listing must escrow the items out of the seller inventory');
  const boardAfterCreate = await waitFor(trader, 'market.listings', (item) => item.listings?.active?.some((entry) => entry.id === listingId && entry.price === 77 && entry.sellerNickname === 'Alice'));
  if (!boardAfterCreate) throw new Error('The escrow board must broadcast the new listing');

  const nonTradeableSince = trader.messages.length;
  send(trader, { type: 'market.listing.create', itemId: 'city_guide', quantity: 1, price: 10 });
  const nonTradeable = await sinceMessage(trader, 'error', (item) => item.message === 'This item cannot be listed', nonTradeableSince);
  if (!nonTradeable) throw new Error('Non-tradeable items must be refused by the listing API');

  // Object.prototype keys must not be mistaken for shop products via the `in`
  // operator (the tradeable check must be own-property only).
  const protoSince = trader.messages.length;
  send(trader, { type: 'market.listing.create', itemId: 'toString', quantity: 1, price: 10 });
  const protoListed = await sinceMessage(trader, 'error', (item) => item.message === 'This item cannot be listed', protoSince);
  if (!protoListed) throw new Error('Inherited Object.prototype keys must not be tradeable');

  // The shop.buy guard must uphold the same own-property rule: an inherited
  // key is rejected as a product up front, not allowed through to a NaN total.
  const protoBuySince = trader.messages.length;
  send(trader, { type: 'progress.shop.buy', productId: 'toString', quantity: 1 });
  const protoBuy = await sinceMessage(trader, 'error', (item) => item.message === 'Product is not available', protoBuySince);
  if (!protoBuy) throw new Error('Inherited Object.prototype keys must not be purchasable shop products');

  const selfBuySince = trader.messages.length;
  send(trader, { type: 'market.listing.buy', listingId });
  const selfBuy = await sinceMessage(trader, 'error', (item) => item.message === 'You cannot buy your own listing', selfBuySince);
  if (!selfBuy) throw new Error('Residents must not buy their own listing');

  const buyer = charlie;
  const buyerBaseSince = buyer.messages.length;
  send(buyer, { type: 'progress.get' });
  const buyerBaseline = await waitFor(buyer, 'progress.updated', (item) => !item.event, buyerBaseSince);
  const buyerInventoryBefore = buyerBaseline.progress.inventory;
  const buyerListingsGet = buyer.messages.length;
  send(buyer, { type: 'market.listings.get' });
  await waitFor(buyer, 'market.listings', (item) => item.listings?.active?.some((entry) => entry.id === listingId), buyerListingsGet);
  const buySince = buyer.messages.length;
  send(buyer, { type: 'market.listing.buy', listingId });
  const listingPurchase = await waitFor(buyer, 'progress.updated', (item) => item.event?.type === 'market.listing.sold' && item.event.listingId === listingId, buySince);
  if (listingPurchase.progress.currency !== buyerBaseline.progress.currency - 154 || (listingPurchase.progress.inventory.radish ?? 0) !== (buyerInventoryBefore.radish ?? 0) + 2) throw new Error('Buying a listing must move the escrowed items and the unit-price-times-quantity total to the buyer');
  await waitFor(trader, 'market.listings', (item) => item.listings?.own?.some((entry) => entry.id === listingId && entry.status === 'sold'));
  const payoutSince = trader.messages.length;
  send(trader, { type: 'progress.get' });
  const payout = await waitFor(trader, 'progress.updated', (item) => !item.event, payoutSince);
  if (payout.progress.currency !== currencyBeforeListing + 154) throw new Error('The seller must receive the full unit-price-times-quantity payout when the escrow settles');

  // 买不起的挂单：服务端拒绝且托管不变
  await stockFor('radish', 1);
  const unaffordableSince = trader.messages.length;
  send(trader, { type: 'market.listing.create', itemId: 'radish', quantity: 1, price: 9999 });
  const unaffordableListing = await waitFor(trader, 'progress.updated', (item) => item.event?.type === 'market.listing.created', unaffordableSince);
  trackTrader(unaffordableListing);
  const unaffordableId = unaffordableListing.event.listingId;
  const poorBuySince = buyer.messages.length;
  send(buyer, { type: 'market.listing.buy', listingId: unaffordableId });
  const poorBuy = await sinceMessage(buyer, 'error', (item) => item.message === 'Insufficient currency', poorBuySince);
  if (!poorBuy) throw new Error('A buyer without enough currency must be refused before the escrow settles');
  const cancelSince = trader.messages.length;
  send(trader, { type: 'market.listing.cancel', listingId: unaffordableId });
  await waitFor(trader, 'progress.updated', (item) => item.event?.type === 'market.listing.cancelled' && item.event.listingId === unaffordableId, cancelSince);
  const refundSince = trader.messages.length;
  send(trader, { type: 'progress.get' });
  const refund = await waitFor(trader, 'progress.updated', (item) => !item.event, refundSince);
  if ((refund.progress.inventory.radish ?? 0) !== (traderInventory.radish ?? 0) + 1) throw new Error('Cancelling a listing must return the escrowed items to the seller');
  traderInventory = refund.progress.inventory;

  // 合成品也是可交易物品：crafted output 分支（RECIPE_OUTPUT_ITEM_IDS）
  await stockFor('shared_meal', 1);
  const craftedEscrowBefore = traderInventory.shared_meal ?? 0;
  const craftedSince = trader.messages.length;
  send(trader, { type: 'market.listing.create', itemId: 'shared_meal', quantity: 1, price: 30 });
  const craftedListing = await waitFor(trader, 'progress.updated', (item) => item.event?.type === 'market.listing.created', craftedSince);
  trackTrader(craftedListing);
  if ((traderInventory.shared_meal ?? 0) !== craftedEscrowBefore - 1) throw new Error('Crafted goods must be escrowed like any other tradeable item');
  const craftedCancelSince = trader.messages.length;
  send(trader, { type: 'market.listing.cancel', listingId: craftedListing.event.listingId });
  const craftedRefund = await waitFor(trader, 'progress.updated', (item) => item.event?.type === 'market.listing.cancelled' && item.event.listingId === craftedListing.event.listingId, craftedCancelSince);
  trackTrader(craftedRefund);
  if ((traderInventory.shared_meal ?? 0) !== craftedEscrowBefore) throw new Error('Cancelling must return the crafted good to the seller');

  // 每人在售挂单上限：第 7 个创建必须被拒绝
  await stockFor('radish', 6);
  const capIds = [];
  for (let index = 0; index < 6; index++) {
    const since = trader.messages.length;
    send(trader, { type: 'market.listing.create', itemId: 'radish', quantity: 1, price: 1 });
    const created = await waitFor(trader, 'progress.updated', (item) => item.event?.type === 'market.listing.created', since);
    trackTrader(created);
    capIds.push(created.event.listingId);
  }
  const capRejectSince = trader.messages.length;
  send(trader, { type: 'market.listing.create', itemId: 'radish', quantity: 1, price: 1 });
  const capReject = await sinceMessage(trader, 'error', (item) => item.message === 'Too many active listings', capRejectSince);
  if (!capReject) throw new Error('The seventh active listing must be refused by the server');
  const capRefundBefore = traderInventory.radish ?? 0;
  for (const id of capIds) {
    const since = trader.messages.length;
    send(trader, { type: 'market.listing.cancel', listingId: id });
    await waitFor(trader, 'progress.updated', (item) => item.event?.type === 'market.listing.cancelled' && item.event.listingId === id, since);
  }
  const capRefundSince = trader.messages.length;
  send(trader, { type: 'progress.get' });
  const capRefund = await waitFor(trader, 'progress.updated', (item) => !item.event, capRefundSince);
  if ((capRefund.progress.inventory.radish ?? 0) !== capRefundBefore + 6) throw new Error('Cancelling every capped listing must return all six escrowed radishes');

  const disableCharlie = await fetch(`${adminBase}/users/${charlie.hello.user.id}/status`, {
    method: 'PATCH', headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ disabled: true }),
  });
  if (!disableCharlie.ok) throw new Error('Administrator must be able to disable a resident');
  await waitForClose(charlie);
  const disabledLogin = await connectExpectingError('Charlie');
  if (!disabledLogin) throw new Error('Disabled residents must not be able to sign in');

  // Telemetry: public collection + admin visibility.
  const eventPost = await fetch(`${adminOrigin}/town-api/telemetry/event`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ event: 'integration.test', sessionId: 'sess-1', properties: { ok: true } }),
  });
  if (eventPost.status !== 202) throw new Error('Telemetry event collection must accept valid payloads');
  const badEvent = await fetch(`${adminOrigin}/town-api/telemetry/event`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ event: 'bad name!', sessionId: 'sess-1' }),
  });
  if (badEvent.status !== 400) throw new Error('Telemetry collection must reject malformed event names');
  const errorPost = await fetch(`${adminOrigin}/town-api/telemetry/error`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ kind: 'runtime', message: 'integration failure', sessionId: 'sess-1' }),
  });
  if (errorPost.status !== 202) throw new Error('Telemetry error collection must accept valid payloads');
  const telemetryOverview = await fetch(`${adminBase}/telemetry/overview`, { headers: { cookie } });
  const telemetryOverviewPayload = await telemetryOverview.json();
  if (!telemetryOverview.ok || telemetryOverviewPayload.events.total < 1 || telemetryOverviewPayload.errors.total < 1) throw new Error('Admin telemetry overview must surface collected events and errors');
  const eventList = await fetch(`${adminBase}/telemetry/events?limit=10`, { headers: { cookie } });
  const eventListPayload = await eventList.json();
  if (!eventList.ok || !eventListPayload.items.some((item) => item.event === 'integration.test')) throw new Error('Admin telemetry events list must include the recorded event');
  const errorList = await fetch(`${adminBase}/telemetry/errors?limit=10`, { headers: { cookie } });
  const errorListPayload = await errorList.json();
  if (!errorList.ok || !errorListPayload.items.some((item) => item.message === 'integration failure')) throw new Error('Admin telemetry errors list must include the recorded error');
  const health = await fetch(`${adminBase}/telemetry/health`, { headers: { cookie } });
  const healthPayload = await health.json();
  if (!health.ok || healthPayload.counters.httpRequests < 1) throw new Error('Admin telemetry health must report server metrics');
  const logs = await fetch(`${adminBase}/telemetry/logs?lines=50`, { headers: { cookie } });
  const logsPayload = await logs.json();
  if (!logs.ok || !Array.isArray(logsPayload.lines)) throw new Error('Admin telemetry logs must return a line array');
  const clearTelemetry = await fetch(`${adminBase}/telemetry/clear`, { method: 'POST', headers: { cookie, origin: adminOrigin, 'x-csrf-token': loginPayload.csrf } });
  if (!clearTelemetry.ok) throw new Error('Admin telemetry clear must require CSRF and succeed');

  // Shop catalog: admin edits must persist, broadcast, and price purchases live.
  const shopClient = await connect('Alice');
  if (!shopClient.hello.progress.daily.checkInClaimed || !shopClient.hello.progress.daily.claimedMissions.includes('market_walk_3')) throw new Error('Daily check-in and mission claims must survive reconnecting');
  const shopWorldState = await fetch(`${adminBase}/world`, { headers: { cookie } });
  const shopWorldStatePayload = await shopWorldState.json();
  if (!shopWorldState.ok || shopWorldStatePayload.shop?.length !== 4 || shopWorldStatePayload.shop.find((product) => product.itemId === 'beef')?.unitPrice !== 45) throw new Error('Admin world GET must return the default shop catalog');
  const shopUpdate = await fetch(`${adminBase}/world/shop`, {
    method: 'POST',
    headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ products: [
      { itemId: 'dragonwell_tea', name: '龙井茶', unitPrice: 30, enabled: true },
      { itemId: 'beef', name: '牛肉', unitPrice: 99, enabled: true },
      { itemId: 'radish', name: '萝卜', unitPrice: 20, enabled: false },
      { itemId: 'music_box', name: '音乐盒', unitPrice: 120, enabled: true },
      { itemId: 'shop_probe_item', name: '月光饼', unitPrice: 77, enabled: true },
    ] }),
  });
  const shopUpdatePayload = await shopUpdate.json();
  if (!shopUpdate.ok || shopUpdatePayload.products?.length !== 5) throw new Error('Admin shop POST must persist the configured catalog');
  await waitFor(shopClient, 'world.catalog', (message) => message.catalog?.products?.beef?.unitPrice === 99 && message.catalog?.products?.shop_probe_item?.unitPrice === 77 && !message.catalog?.products?.radish);
  const invalidShop = await fetch(`${adminBase}/world/shop`, {
    method: 'POST',
    headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ products: [{ itemId: 'Bad-Id', name: '坏 ID', unitPrice: 10 }] }),
  });
  if (invalidShop.status !== 400) throw new Error('Admin shop POST must reject malformed product catalogs');
  const missingShopCsrf = await fetch(`${adminBase}/world/shop`, { method: 'POST', headers: { cookie, origin: adminOrigin, 'content-type': 'application/json' } });
  if (missingShopCsrf.status !== 403) throw new Error('Admin shop POST must require CSRF');
  const shopProgressSince = shopClient.messages.length;
  send(shopClient, { type: 'progress.get' });
  const shopProgress = await waitFor(shopClient, 'progress.updated', (message) => !message.event, shopProgressSince);
  const teaBefore = shopProgress.progress.inventory.dragonwell_tea ?? 0;
  const probeBefore = shopProgress.progress.inventory.shop_probe_item ?? 0;
  send(shopClient, { type: 'progress.shop.buy', productId: 'dragonwell_tea', quantity: 1 });
  const teaPurchase = await waitFor(shopClient, 'progress.updated', (message) => message.event?.type === 'shop.purchased' && message.event.productId === 'dragonwell_tea' && message.progress.inventory.dragonwell_tea === teaBefore + 1);
  send(shopClient, { type: 'progress.shop.buy', productId: 'shop_probe_item', quantity: 1 });
  const badgePurchase = await waitFor(shopClient, 'progress.updated', (message) => message.event?.type === 'shop.purchased' && message.event.productId === 'shop_probe_item');
  if (badgePurchase.progress.inventory.shop_probe_item !== probeBefore + 1 || badgePurchase.progress.currency !== teaPurchase.progress.currency - 77) throw new Error('Newly configured products must be purchasable at the configured price');
  send(shopClient, { type: 'progress.shop.buy', productId: 'radish', quantity: 1 });
  const radishRejection = await waitFor(shopClient, 'error', (message) => message.message === 'Product is not available');
  if (!radishRejection) throw new Error('Disabled products must not be purchasable');
  // Delisted products must stay consumable: story branches hand out and consume known items.
  const delistAll = await fetch(`${adminBase}/world/shop`, {
    method: 'POST',
    headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ products: [
      { itemId: 'dragonwell_tea', name: '龙井茶', unitPrice: 30, enabled: false },
      { itemId: 'beef', name: '牛肉', unitPrice: 45, enabled: false },
      { itemId: 'radish', name: '萝卜', unitPrice: 20, enabled: false },
      { itemId: 'music_box', name: '音乐盒', unitPrice: 120, enabled: false },
      { itemId: 'shop_probe_item', name: '月光饼', unitPrice: 77, enabled: true },
    ] }),
  });
  if (!delistAll.ok) throw new Error('Admin shop POST must accept a catalog with every default product delisted');
  await waitFor(shopClient, 'world.catalog', (message) => Object.keys(message.catalog?.products ?? {}).length === 1 && message.catalog.products.shop_probe_item);
  const delistedProgressSince = shopClient.messages.length;
  send(shopClient, { type: 'progress.get' });
  const delistedProgress = await waitFor(shopClient, 'progress.updated', (message) => !message.event, delistedProgressSince);
  const teaOwnedBeforeConsume = delistedProgress.progress.inventory.dragonwell_tea ?? 0;
  if (teaOwnedBeforeConsume < 1) throw new Error('Integration setup must leave an owned delisted item to consume');
  send(shopClient, { type: 'progress.item.consume', itemId: 'dragonwell_tea', quantity: 1 });
  const delistedConsumed = await waitFor(shopClient, 'progress.updated', (message) => message.event?.type === 'item.consumed' && message.event.itemId === 'dragonwell_tea' && (message.progress.inventory.dragonwell_tea ?? 0) === teaOwnedBeforeConsume - 1);
  if (!delistedConsumed) throw new Error('Delisted products must remain consumable for owned items');
  const shopRestore = await fetch(`${adminBase}/world/shop`, {
    method: 'POST',
    headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ products: [
      { itemId: 'dragonwell_tea', name: '龙井茶', unitPrice: 30, enabled: true },
      { itemId: 'beef', name: '牛肉', unitPrice: 45, enabled: true },
      { itemId: 'radish', name: '萝卜', unitPrice: 20, enabled: true },
      { itemId: 'music_box', name: '音乐盒', unitPrice: 120, enabled: true },
    ] }),
  });
  if (!shopRestore.ok) throw new Error('Integration setup must restore the default shop catalog');

  // Restore must re-apply the persisted catalog: the admin restore path resets
  // the world config cache, so both the API and a freshly connected client see
  // the catalog that shipped with the restored database.
  const probeCatalog = [
    { itemId: 'dragonwell_tea', name: '龙井茶', unitPrice: 30, enabled: true },
    { itemId: 'beef', name: '牛肉', unitPrice: 123, enabled: true },
    { itemId: 'radish', name: '萝卜', unitPrice: 20, enabled: true },
    { itemId: 'music_box', name: '音乐盒', unitPrice: 120, enabled: true },
  ];
  const probeUpdate = await fetch(`${adminBase}/world/shop`, {
    method: 'POST',
    headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ products: probeCatalog }),
  });
  if (!probeUpdate.ok) throw new Error('Integration setup must configure the probe shop catalog');
  const probeBackup = await fetch(`${adminBase}/backups`, {
    method: 'POST', headers: { cookie, origin: adminOrigin, 'x-csrf-token': loginPayload.csrf },
  });
  const probeBackupPayload = await probeBackup.json();
  if (!probeBackup.ok || !probeBackupPayload.backup?.name) throw new Error('Integration setup must create a backup carrying the probe shop catalog');
  assert.deepEqual(await (await writeMode(false, adminHeaders)).json(), { minimal: false });
  assert.deepEqual(await (await fetch(sceneUrl)).json(), { minimal: false });
  // A catalog that drops story-referenced items is accepted, but the handler
  // names them so the console can warn the operator.
  const storyDrop = await fetch(`${adminBase}/world/shop`, {
    method: 'POST',
    headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ products: probeCatalog.filter((product) => !['beef', 'radish'].includes(product.itemId)) }),
  });
  const storyDropPayload = await storyDrop.json();
  if (!storyDrop.ok || !storyDropPayload.products) throw new Error('Admin shop POST must accept a catalog without story-referenced products');
  if (!storyDropPayload.warnings?.includes('beef') || !storyDropPayload.warnings?.includes('radish')) {
    throw new Error(`Dropping story-referenced products must be reported as warnings (got ${JSON.stringify(storyDropPayload.warnings)})`);
  }
  const awayFromBackup = await fetch(`${adminBase}/world/shop`, {
    method: 'POST',
    headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ products: [
      { itemId: 'dragonwell_tea', name: '龙井茶', unitPrice: 30, enabled: true },
      { itemId: 'beef', name: '牛肉', unitPrice: 45, enabled: true },
      { itemId: 'radish', name: '萝卜', unitPrice: 20, enabled: true },
      { itemId: 'music_box', name: '音乐盒', unitPrice: 120, enabled: true },
    ] }),
  });
  if (!awayFromBackup.ok) throw new Error('Integration setup must move the live catalog away from the backup');
  shopClient.socket.close();
  const restoreResponse = await fetch(`${adminBase}/backups/${probeBackupPayload.backup.name}/restore`, {
    method: 'POST',
    headers: { cookie, origin: adminOrigin, 'content-type': 'application/json', 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ confirm: true }),
  });
  if (!restoreResponse.ok) throw new Error(`Admin restore of the probe backup must succeed (status ${restoreResponse.status})`);
  const restoredWorldState = await (await fetch(`${adminBase}/world`, { headers: { cookie } })).json();
  if (restoredWorldState.shop?.find((product) => product.itemId === 'beef')?.unitPrice !== 123) {
    throw new Error('Restoring a backup must re-apply the persisted shop catalog');
  }
  const restoredShopClient = await connect('Alice');
  assert.deepEqual(restoredShopClient.hello.sceneMode, { minimal: false });
  assert.deepEqual(await (await fetch(sceneUrl)).json(), { minimal: false });
  if (restoredShopClient.hello.catalog?.products?.beef?.unitPrice !== 123) {
    throw new Error('A freshly connected client must receive the restored shop catalog');
  }
  restoredShopClient.socket.close();

  // NPC change requests: player submits a ticket, admin reviews the queue.
  const publicNpcCatalog = await fetch(`${adminOrigin}/town-api/npc-edit-catalog`);
  const publicNpcCatalogPayload = await publicNpcCatalog.json();
  if (!publicNpcCatalog.ok || !Array.isArray(publicNpcCatalogPayload.items) || !publicNpcCatalogPayload.items.some((npc) => npc.id === 'linche')) throw new Error('NPC edit page must load the public NPC catalog');
  const catalogIdentity = publicNpcCatalogPayload.items.find((npc) => npc.id === 'linche');
  if (!catalogIdentity || typeof catalogIdentity.name !== 'string' || typeof catalogIdentity.role !== 'string' || typeof catalogIdentity.npcType !== 'string' || 'dialogNodes' in catalogIdentity) throw new Error('NPC edit catalog must expose only trimmed identity fields');
  const npcEditLogin = await fetch(`${adminOrigin}/town-api/npc-edit-login`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ email: 'npceditor@example.com', password: 'npc-edit-test-password', name: 'NpcEditor' }),
  });
  const npcEditLoginPayload = await npcEditLogin.json();
  if (!npcEditLogin.ok || !npcEditLoginPayload.token || npcEditLoginPayload.user?.nickname !== 'NpcEditor') throw new Error(`NPC edit page must support independent resident sign-in: status=${npcEditLogin.status} body=${JSON.stringify(npcEditLoginPayload).slice(0, 300)}`);
  const tokenRestore = await fetch(`${adminOrigin}/town-api/npc-edit-login`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ token: npcEditLoginPayload.token }),
  });
  const tokenRestorePayload = await tokenRestore.json();
  if (!tokenRestore.ok || tokenRestorePayload.user?.nickname !== 'NpcEditor') throw new Error('NPC edit page must restore a session from a stored token');
  const npcEditSubmission = await fetch(`${adminOrigin}/town-api/npc-change-requests`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ token: npcEditLoginPayload.token, npcId: 'linche', kind: 'edit', title: '补充林澈资料', summary: '建议补充工作时间。', change: { proposal: '增加工作时间字段。' } }),
  });
  if (npcEditSubmission.status !== 201) throw new Error('Independent NPC edit sign-in must submit to the review queue');

  // Reconnect a resident here to obtain a fresh, valid session token (earlier
  // reconnects invalidate previously issued tokens).
  requester = await connect('Dana');
  const requesterToken = requester.hello.token;
  if (!requesterToken) throw new Error('Server hello must issue a session token for authenticated residents');
  const unauthenticatedNpcRequest = await fetch(`${adminOrigin}/town-api/npc-change-requests`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ npcId: 'linche', kind: 'dialog', title: 'No token', summary: 'should fail' }),
  });
  if (unauthenticatedNpcRequest.status !== 401) throw new Error('NPC change request submission must require authentication');
  const invalidKind = await fetch(`${adminOrigin}/town-api/npc-change-requests`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ token: requesterToken, npcId: 'linche', kind: 'bogus', title: 'Bad kind', summary: 'should fail' }),
  });
  if (invalidKind.status !== 400) throw new Error('NPC change request submission must reject invalid change kind');
  const unknownNpc = await fetch(`${adminOrigin}/town-api/npc-change-requests`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ token: requesterToken, npcId: 'does_not_exist', kind: 'edit', title: 'Unknown NPC', summary: 'should fail' }),
  });
  if (unknownNpc.status !== 400) throw new Error('NPC change request submission must reject unknown NPC for non-add kinds');
  // Reuse the NPC editor session (no new registration, which would hit the
  // per-IP registration cap) for the add/change-validation cases below.
  const addEditorToken = npcEditLoginPayload.token;
  const addWithoutName = await fetch(`${adminOrigin}/town-api/npc-change-requests`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ token: addEditorToken, npcId: 'proposal-new', kind: 'add', title: '新增 NPC', summary: '忘记填名称。' }),
  });
  if (addWithoutName.status !== 400) throw new Error('NPC change request submission must require a proposed name for the add kind');
  const badChangeType = await fetch(`${adminOrigin}/town-api/npc-change-requests`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ token: addEditorToken, npcId: 'linche', kind: 'edit', title: '坏 change', summary: 'should fail', change: { proposal: 123 } }),
  });
  if (badChangeType.status !== 400) throw new Error('NPC change request submission must reject a non-string change field');
  const addSubmission = await fetch(`${adminOrigin}/town-api/npc-change-requests`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ token: addEditorToken, npcId: 'proposal-new', kind: 'add', title: '新增报刊亭老板', summary: '希望增加一个常驻 NPC。', change: { proposedName: '报刊亭老板' } }),
  });
  const addPayload = await addSubmission.json();
  if (addSubmission.status !== 201 || !addPayload.ok) throw new Error('NPC change request submission must accept an add kind with a proposed name');
  const submitted = await fetch(`${adminOrigin}/town-api/npc-change-requests`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: adminOrigin },
    body: JSON.stringify({ token: requesterToken, npcId: 'linche', kind: 'dialog', title: '润色林澈开场白', summary: '建议把第一句改得更柔和。' }),
  });
  const submittedPayload = await submitted.json();
  if (submitted.status !== 201 || !submittedPayload.ok || !submittedPayload.id) throw new Error('Authenticated NPC change request submission must succeed and return an id');

  const npcCatalog = await fetch(`${adminBase}/npcs`, { headers: { cookie } });
  const npcCatalogPayload = await npcCatalog.json();
  if (!npcCatalog.ok || !Array.isArray(npcCatalogPayload.items) || npcCatalogPayload.items.length === 0) throw new Error('Admin NPC catalog must return the read-only NPC mirror');
  if (!npcCatalogPayload.items.some((npc) => npc.id === 'linche')) throw new Error('Admin NPC catalog must include the story NPC linche');

  const pendingRequests = await fetch(`${adminBase}/npc-change-requests?status=pending`, { headers: { cookie } });
  const pendingPayload = await pendingRequests.json();
  if (!pendingRequests.ok || !pendingPayload.items.some((item) => item.id === submittedPayload.id && item.status === 'pending')) throw new Error('Admin NPC change request queue must list the pending ticket');

  const approve = await fetch(`${adminBase}/npc-change-requests/${submittedPayload.id}/approve`, {
    method: 'POST', headers: { cookie, origin: adminOrigin, 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({ note: '已记录' }),
  });
  const approvePayload = await approve.json();
  if (!approve.ok || !approvePayload.ok || approvePayload.request.status !== 'approved') throw new Error('Admin must be able to approve a pending NPC change request');
  const reApprove = await fetch(`${adminBase}/npc-change-requests/${submittedPayload.id}/approve`, {
    method: 'POST', headers: { cookie, origin: adminOrigin, 'x-csrf-token': loginPayload.csrf },
    body: JSON.stringify({}),
  });
  if (reApprove.status !== 404) throw new Error('Admin must not be able to review an already-processed NPC change request');

  // Story topology: read-only graph data for the topology page.
  const topology = await fetch(`${adminBase}/story-topology?storyId=${encodeURIComponent('main.echo.act-one')}`, { headers: { cookie } });
  const topologyPayload = await topology.json();
  if (!topology.ok || !topologyPayload.summary || !Array.isArray(topologyPayload.summary.nodes) || !Array.isArray(topologyPayload.summary.edges) || topologyPayload.summary.nodes.length === 0) throw new Error('Admin story topology must return populated nodes and edges for the echo story');
  if (topologyPayload.summary.nodes.length !== 18) throw new Error(`Admin story topology should list exactly 18 savepoint nodes, got ${topologyPayload.summary.nodes.length}`);
  if (topologyPayload.summary.definitionVersion !== 13) throw new Error(`Admin story topology should report definitionVersion 13, got ${topologyPayload.summary.definitionVersion}`);
  const storyCatalog = await fetch(`${adminBase}/stories`, { headers: { cookie } });
  const storyCatalogPayload = await storyCatalog.json();
  if (!storyCatalog.ok || !storyCatalogPayload.items?.some((story) => story.id === 'main.echo.act-one' && story.nodes.length > 0)) throw new Error('Admin story catalog must expose node details even when no resident progress matches');
  const topologyHtml = await fetch(`${adminOrigin}/admin/story-topology`);
  if (!topologyHtml.ok || topologyHtml.headers.get('cache-control') !== 'no-store') throw new Error('Story topology HTML shell must be served without caching');

  // Production origin matrix: the admin panel is served from the backend
  // itself, so same-origin requests must pass even when ALLOWED_ORIGINS only
  // lists frontend origins; wildcard entries must match exactly one subdomain
  // level with matching protocol, and unrelated origins stay rejected.
  const originPort = 8793;
  const originDataDir = mkdtempSync(join(tmpdir(), 'minicity-origin-'));
  const originServer = spawn(process.execPath, ['dist/index.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env, NODE_ENV: 'production', PORT: String(originPort), DATA_DIR: originDataDir, HOST: '127.0.0.1',
      ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'admin-password-12345678', ADMIN_ACCOUNTS_JSON: '',
      ALLOWED_ORIGINS: 'https://city.example.com,https://*.pl-town.pages.dev', TRUST_PROXY_HOPS: '1',
      AUTO_BACKUP_ENABLED: 'false',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    const originBase = `http://127.0.0.1:${originPort}`;
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for the production origin server')), 10_000);
      const poll = async () => {
        try {
          const response = await fetch(`${originBase}/readyz`);
          if (response.ok) { clearTimeout(timeout); resolve(); return; }
        } catch { /* server not listening yet */ }
        setTimeout(poll, 100);
      };
      poll();
    });
    const loginWithOrigin = (origin) => fetch(`${originBase}/admin/api/login`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ username: 'admin', password: 'admin-password-12345678' }),
    });
    if ((await loginWithOrigin(originBase)).status !== 200) throw new Error('Same-origin admin sign-in must be allowed in production even when the backend origin is absent from ALLOWED_ORIGINS');
    if ((await loginWithOrigin('https://evil.example')).status !== 403) throw new Error('Admin sign-in must still reject unrelated origins');
    if ((await loginWithOrigin('https://abc.pl-town.pages.dev')).status !== 200) throw new Error('Wildcard ALLOWED_ORIGINS must accept single-level preview subdomains');
    if ((await loginWithOrigin('https://a.b.pl-town.pages.dev')).status !== 403) throw new Error('Wildcard ALLOWED_ORIGINS must reject multi-level subdomains');
    if ((await loginWithOrigin('https://pl-town.pages.dev')).status !== 403) throw new Error('Wildcard ALLOWED_ORIGINS must reject the bare root domain');
    if ((await loginWithOrigin('http://abc.pl-town.pages.dev')).status !== 403) throw new Error('Wildcard ALLOWED_ORIGINS must reject protocol mismatches');
    // Behind a trusted single-hop proxy the client-facing host arrives via
    // X-Forwarded-Host; a request carrying that origin is the panel talking
    // to its own deployment (the Render topology).
    const forwardedResponse = await new Promise((resolve, reject) => {
      const request = httpRequest({ host: '127.0.0.1', port: originPort, path: '/admin/api/login', method: 'POST', headers: { 'content-type': 'application/json', host: '127.0.0.1', origin: 'https://render-backend.example', 'x-forwarded-host': 'render-backend.example' } }, resolve);
      request.once('error', reject);
      request.end(JSON.stringify({ username: 'admin', password: 'admin-password-12345678' }));
    });
    forwardedResponse.resume();
    if (forwardedResponse.statusCode !== 200) throw new Error(`Same-origin via X-Forwarded-Host must be allowed behind a trusted proxy, got ${forwardedResponse.statusCode}`);
  } finally {
    if (originServer.exitCode === null && originServer.signalCode === null) {
      const exited = new Promise((resolve) => originServer.once('exit', resolve));
      originServer.kill();
      await exited;
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        rmSync(originDataDir, { recursive: true, force: true });
        break;
      } catch (error) {
        if (attempt === 4) throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }

  const snapshotPort = 8795;
  const snapshotDataDir = mkdtempSync(join(tmpdir(), 'minicity-snapshot-'));
  const snapshotToken = 'deploy-snapshot-token-32-chars-ok';
  const snapshotServer = spawn(process.execPath, ['dist/index.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env, NODE_ENV: 'production', PORT: String(snapshotPort), DATA_DIR: snapshotDataDir, HOST: '127.0.0.1',
      ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'admin-password-12345678', ADMIN_ACCOUNTS_JSON: '',
      ALLOWED_ORIGINS: 'https://city.example.com', AUTO_BACKUP_ENABLED: 'false',
      OSS_ENABLED: 'true', OSS_REGION: 'oss-cn-shanghai', OSS_BUCKET: 'bucket',
      OSS_ACCESS_KEY_ID: 'key-id', OSS_ACCESS_KEY_SECRET: 'key-secret',
      DEPLOY_SNAPSHOT_TOKEN: snapshotToken,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    const snapshotBase = `http://127.0.0.1:${snapshotPort}`;
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for the deploy snapshot server')), 10_000);
      const poll = async () => {
        try {
          const response = await fetch(`${snapshotBase}/readyz`);
          if (response.ok) { clearTimeout(timeout); resolve(); return; }
        } catch { /* server not listening yet */ }
        setTimeout(poll, 100);
      };
      poll();
    });
    const snapshotUrl = `${snapshotBase}/internal/deploy/snapshot`;
    if ((await fetch(snapshotUrl, { method: 'GET' })).status !== 405) throw new Error('Deploy snapshot must reject non-POST methods');
    const missingToken = await fetch(snapshotUrl, { method: 'POST' });
    if (missingToken.status !== 401) throw new Error('Deploy snapshot must reject a missing bearer token');
    if ((await missingToken.json()).error !== 'Unauthorized') throw new Error('Deploy snapshot 401 must return a plain Unauthorized body');
    if ((await fetch(snapshotUrl, { method: 'POST', headers: { authorization: 'Bearer wrong-token-wrong-token-wrong-tok' } })).status !== 401) {
      throw new Error('Deploy snapshot must reject an invalid bearer token');
    }
    const emptySnapshot = await fetch(snapshotUrl, { method: 'POST', headers: { authorization: `Bearer ${snapshotToken}` } });
    if (emptySnapshot.status !== 409) throw new Error('Deploy snapshot must refuse to upload an empty database');
    // Authorized requests are rate-limited (6/min/IP) before the empty-DB check,
    // so repeated authorized requests stay 409 until the bucket drains.
    // emptySnapshot above was the 1st; four more make 5, one more makes 6.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const allowed = await fetch(snapshotUrl, { method: 'POST', headers: { authorization: `Bearer ${snapshotToken}` } });
      if (allowed.status !== 409) throw new Error(`Authorized snapshot on an empty DB must stay 409, got ${allowed.status}`);
    }
    const throttled = await fetch(snapshotUrl, { method: 'POST', headers: { authorization: `Bearer ${snapshotToken}` } });
    if (throttled.status !== 429) throw new Error('Deploy snapshot must throttle repeated authorized requests');
    if (!throttled.headers.get('retry-after')) throw new Error('Deploy snapshot 429 must carry retry-after');
  } finally {
    if (snapshotServer.exitCode === null && snapshotServer.signalCode === null) {
      const exited = new Promise((resolve) => snapshotServer.once('exit', resolve));
      snapshotServer.kill();
      await exited;
    }
    rmSync(snapshotDataDir, { recursive: true, force: true });
  }

  console.log('Integration passed: production fail-closed, origin/CSRF, identity, chat moderation, progression, malicious messages, admin, verified backups, housing, lifecycle, telemetry, NPC change workflow, and story topology');
} finally {
  alice?.socket.close();
  bob?.socket.close();
  charlie?.socket.close();
  requester?.socket.close();
  if (server.exitCode === null && server.signalCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await new Promise((resolve) => moderationServer.close(resolve));
  await new Promise((resolve) => physicsLabServer.close(resolve));
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      rmSync(dataDir, { recursive: true, force: true });
      break;
    } catch (error) {
      if (attempt === 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}
