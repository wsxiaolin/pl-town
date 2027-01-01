import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workspaceDir = resolve(serverDir, '../..');
const dataDir = mkdtempSync(resolve(tmpdir(), 'minicity-admin-ui-'));
const screenshotDir = resolve(workspaceDir, 'test-results');
mkdirSync(screenshotDir, { recursive: true });

const reservePort = () => new Promise((resolvePort, reject) => {
  const probe = createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const address = probe.address();
    if (!address || typeof address === 'string') return reject(new Error('Could not reserve a local port'));
    probe.close((error) => error ? reject(error) : resolvePort(address.port));
  });
});

const port = await reservePort();
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['dist/index.js'], {
  cwd: serverDir,
  env: {
    ...process.env,
    NODE_ENV: 'development',
    HOST: '127.0.0.1',
    PORT: String(port),
    DATA_DIR: dataDir,
    LOG_DIR: resolve(dataDir, 'logs'),
    BACKUP_DIR: resolve(dataDir, 'backups'),
    ALLOWED_ORIGINS: origin,
    ADMIN_USERNAME: 'operator',
    ADMIN_PASSWORD: 'admin-ui-test-password',
    AUTO_BACKUP_ENABLED: 'false',
    BACKUP_ON_START: 'false',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let output = '';
server.stdout.on('data', (chunk) => { output += chunk; });
server.stderr.on('data', (chunk) => { output += chunk; });

const waitForHealth = async () => {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`Server exited before readiness:\n${output}`);
    try {
      const response = await fetch(`${origin}/readyz`);
      if (response.ok) return;
    } catch { /* server is still starting */ }
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error(`Server did not become ready:\n${output}`);
};

const stopServer = async () => {
  if (server.exitCode !== null) return;
  server.kill('SIGTERM');
  await Promise.race([
    new Promise((resolveExit) => server.once('exit', resolveExit)),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Server did not stop after SIGTERM')), 5_000)),
  ]);
};

let browser;
try {
  await waitForHealth();
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const browserErrors = [];
  page.on('console', (message) => { if (message.type() === 'error') browserErrors.push(`console: ${message.text()}`); });
  page.on('pageerror', (error) => browserErrors.push(`page: ${error.message}`));

  await page.goto(`${origin}/admin/`, { waitUntil: 'networkidle' });
  await page.locator('#loginUsername').fill('operator');
  await page.locator('#loginPassword').fill('admin-ui-test-password');
  await page.locator('#loginButton').click();
  await page.locator('#appView').waitFor({ state: 'visible' });
  await page.locator('#metrics .metric').first().waitFor();

  const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  if (desktopOverflow) throw new Error('Admin desktop layout has horizontal page overflow');
  await page.screenshot({ path: resolve(screenshotDir, 'admin-desktop.png'), fullPage: true });

  await page.locator('[data-view="backups"]').click();
  await page.locator('#backupRows').waitFor();
  const offsitePanelHidden = await page.locator('#offsitePanel').evaluate((element) => element.hidden);
  if (!offsitePanelHidden) throw new Error('Admin off-site backup panel must stay hidden when OSS is not configured');
  // The 校验 column relies on `.nowrap` to stop CJK cells breaking one
  // character per line. Lock the rule even when no backup rows exist.
  const nowrap = await page.evaluate(() => {
    const cell = document.createElement('td');
    cell.className = 'nowrap';
    document.body.appendChild(cell);
    const value = getComputedStyle(cell).whiteSpace;
    cell.remove();
    return value;
  });
  if (nowrap !== 'nowrap') throw new Error(`Admin .nowrap cells must not wrap, got white-space: ${nowrap}`);
  await page.locator('[data-view="users"]').click();
  await page.locator('#userRows').waitFor();

  // NPC management: list + dialog hierarchy render without errors.
  await page.locator('[data-view="npc"]').click();
  await page.locator('#npcRows').waitFor();
  const npcRowCount = await page.locator('#npcRows tr').count();
  if (npcRowCount === 0) throw new Error('NPC management view must list NPCs');
  await page.locator('#npcRows tr').first().click();
  await page.locator('#npcDialog .npc-dialog-node').first().waitFor();
  if (!await page.locator('#npcDetailDialog[open]').count()) throw new Error('NPC details must open in an independent dialog');
  const npcDialogWidth = await page.locator('#npcDetailDialog').evaluate((element) => element.getBoundingClientRect().width);
  if (npcDialogWidth < 600) throw new Error('NPC detail dialog must provide a wide editing workspace');
  await page.locator('#npcRequestRows').waitFor();
  // The modal's top-layer ::backdrop intercepts clicks outside the dialog, so
  // close it before navigating to another admin view.
  await page.locator('#npcDetailDialog').evaluate((dialog) => dialog.close());
  if (await page.locator('#npcDetailDialog[open]').count()) throw new Error('NPC detail dialog must close before navigating away');

  await page.locator('[data-view="telemetry"]').click();
  await page.locator('#telemetryMetrics .metric').first().waitFor();
  await page.locator('#serverLogs').waitFor();

  // World configuration: weather broadcast + building unlock map.
  await page.locator('[data-view="world"]').click();
  await page.locator('#worldBuildingSelect').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('#worldBuildingSelect option').length > 0);
  if (!await page.locator('#worldMinimal').isChecked()) throw new Error('New worlds must start in minimal mode');
  for (const minimal of [false, true]) {
    const [saved] = await Promise.all([
      page.waitForResponse((response) => response.url() === `${origin}/admin/api/world/scene-mode`),
      page.locator('#worldMinimal').setChecked(minimal),
    ]);
    const current = await context.request.get(`${origin}/town-api/scene-mode`);
    if (!saved.ok() || (await current.json()).minimal !== minimal) throw new Error('Scene mode switch must save on a single click');
  }
  await page.locator('#worldMap .world-marker').first().waitFor();
  const worldMarkerCount = await page.locator('#worldMap .world-marker').count();
  const worldOptionCount = await page.locator('#worldBuildingSelect option').count();
  if (worldMarkerCount === 0 || worldMarkerCount !== worldOptionCount) {
    throw new Error(`World view must render one marker per selectable building (markers=${worldMarkerCount}, options=${worldOptionCount})`);
  }
  if (!await page.locator('#worldMap .world-map-roads line').count()) throw new Error('World map must draw the street grid');
  if (!await page.locator('#worldMap .world-map-plaza').count()) throw new Error('World map must draw the plaza');
  await page.locator('#worldMap .world-marker-label').first().waitFor();
  await page.locator('#worldBuildingSelect').selectOption('litreview');
  await page.locator('#worldSelected .world-chooser button').first().waitFor();
  await page.locator('#worldSelected .world-chooser button', { hasText: '全局解锁' }).click();
  await page.locator('#worldBuildingsSave').click();
  await page.locator('#notice').filter({ hasText: '建筑解锁配置已保存' }).waitFor();

  // Shop catalog editor: default products render with editable price/availability.
  await page.locator('#worldShopRows .shop-row').first().waitFor();
  const shopRowCount = await page.locator('#worldShopRows .shop-row').count();
  if (shopRowCount !== 4) throw new Error(`Shop catalog must render the four default products (got ${shopRowCount})`);
  if (!await page.locator('#worldShopRows .shop-row input[type="number"]').count()) throw new Error('Shop rows must expose a price input');
  if (await page.locator('#worldShopRows .shop-row input.shop-item-id').count()) throw new Error('Existing product ids must stay read-only');
  await page.locator('#worldShopState').filter({ hasText: /4\/4 在售/ }).waitFor();
  // The availability checkbox takes its accessible name from the wrapping
  // label's visible text, so the name matches what the operator reads.
  const enabledCheckbox = page.locator('#worldShopRows .shop-row input[type="checkbox"]').first();
  if (await enabledCheckbox.getAttribute('aria-label')) throw new Error('Availability checkbox must inherit its accessible name from the visible 在售 label');
  if (await enabledCheckbox.evaluate((input) => input.closest('label')?.textContent?.trim() !== '在售')) throw new Error('Availability checkbox must be wrapped in a label carrying the visible 在售 text');
  // Adding a row focuses the (empty) id input so the operator types the id
  // first, instead of shipping a product literally called "new_item_1".
  await page.locator('#worldShopAdd').click();
  const newRowId = page.locator('#worldShopRows .shop-row:last-child input.shop-item-id');
  await newRowId.waitFor();
  if (await newRowId.inputValue()) throw new Error('New shop rows must start with an empty item id');
  if (await page.evaluate(() => document.activeElement?.className !== 'shop-item-id')) throw new Error('Adding a shop row must focus its item id input');
  await page.locator('#worldShopRows .shop-row:last-child .shop-remove').click();
  if (await page.locator('#worldShopRows .shop-row').count() !== 4) throw new Error('Removing a drafted shop row must drop it from the editor');

  // Sidebar collapse: toggle hides the sidebar, persists, and restores on reload.
  await page.locator('#sidebarToggle').click();
  await page.locator('.app-shell.is-sidebar-collapsed').waitFor();
  if (await page.locator('.sidebar').isVisible()) throw new Error('Sidebar must hide while collapsed');
  if (await page.locator('#sidebarToggle').getAttribute('aria-expanded') !== 'false') throw new Error('Sidebar toggle must report aria-expanded=false while collapsed');
  const collapsedOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  if (collapsedOverflow) throw new Error('Collapsed sidebar must not introduce horizontal overflow');
  await page.locator('#sidebarToggle').click();
  await page.locator('.app-shell.is-sidebar-collapsed').waitFor({ state: 'detached' });
  if (!await page.locator('.sidebar').isVisible()) throw new Error('Sidebar must reappear when expanded');
  await page.locator('#sidebarToggle').click();
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('#appView').waitFor({ state: 'visible' });
  if (!await page.locator('.app-shell.is-sidebar-collapsed').count()) throw new Error('Collapsed sidebar must persist across reloads');
  await page.locator('#sidebarToggle').click();
  await page.locator('.app-shell.is-sidebar-collapsed').waitFor({ state: 'detached' });
  if (await page.locator('#sidebarToggle').getAttribute('aria-expanded') !== 'true') throw new Error('Sidebar toggle must report aria-expanded=true while expanded');

  // The reload above resets state.view to the overview page, so re-enter the
  // world view before capturing the artifact that documents the shop panel.
  await page.locator('[data-view="world"]').click();
  await page.locator('#worldShopRows .shop-row').first().waitFor();
  await page.screenshot({ path: resolve(screenshotDir, 'admin-world.png'), fullPage: true });
  await page.locator('[data-view="chat"]').click();
  await page.locator('#chatCount').filter({ hasText: /共 .+ 条/ }).waitFor();
  const flaggedChat = page.waitForResponse((response) => {
    if (!response.ok() || response.request().method() !== 'GET') return false;
    const url = new URL(response.url());
    return url.pathname === '/admin/api/chat' && url.searchParams.get('flagged') === '1';
  });
  await page.locator('#chatFilter [data-filter="flagged"]').click();
  const flaggedResponse = await flaggedChat;
  if (!await page.locator('#chatFilter [data-filter="flagged"][aria-pressed="true"]').count()) {
    throw new Error('Chat filter pills must mark the active filter');
  }
  const flaggedPayload = await flaggedResponse.json();
  const flaggedCountLabel = `共 ${new Intl.NumberFormat('zh-CN').format(Number(flaggedPayload.total) || 0)} 条`;
  await page.locator('#chatCount').filter({ hasText: flaggedCountLabel }).waitFor();
  const flaggedRowCount = await page.locator('#chatRows tr').count();
  const expectedRows = flaggedPayload.items.length ? flaggedPayload.items.length : 1;
  if (flaggedRowCount !== expectedRows) {
    throw new Error(`Chat flagged filter must render the filtered list (rows=${flaggedRowCount}, items=${flaggedPayload.items.length})`);
  }
  await page.locator('[data-view="overview"]').click();
  await page.locator('#metrics .metric').first().waitFor();

  // Story topology: read-only standalone graph page renders nodes/edges.
  const topologyPage = await context.newPage();
  topologyPage.on('pageerror', (error) => browserErrors.push(`topology: ${error.message}`));
  await topologyPage.goto(`${origin}/admin/story-topology`, { waitUntil: 'networkidle' });
  await topologyPage.locator('#topologyStorySelect').waitFor();
  const topologyOptionCount = await topologyPage.locator('#topologyStorySelect option').count();
  if (topologyOptionCount === 0) throw new Error('Story topology page must list stories to inspect');
  // The page auto-loads the first story; wait for the SVG graph to render nodes.
  await topologyPage.locator('#topologySvg').waitFor();
  await topologyPage.locator('#topologySvg .topology-node').first().waitFor({ timeout: 10_000 });
  await topologyPage.close();

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  if (mobileOverflow) throw new Error('Admin mobile layout has horizontal page overflow');
  const mobileBounds = await page.locator('.sidebar').evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return { left: bounds.left, right: bounds.right };
  });
  if (mobileBounds.left < 0 || mobileBounds.right > 390) throw new Error('Admin mobile navigation is outside the viewport');
  await page.screenshot({ path: resolve(screenshotDir, 'admin-mobile.png'), fullPage: true });
  // Sidebar collapse must behave on the phone breakpoint too: the top bar
  // replaces the side rail, so hiding it must not overflow or strand the view.
  await page.locator('#sidebarToggle').click();
  await page.locator('.app-shell.is-sidebar-collapsed').waitFor();
  if (await page.locator('.sidebar').isVisible()) throw new Error('Mobile sidebar must hide while collapsed');
  if (await page.locator('#sidebarToggle').getAttribute('aria-expanded') !== 'false') throw new Error('Mobile sidebar toggle must report aria-expanded=false while collapsed');
  const mobileCollapsedOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  if (mobileCollapsedOverflow) throw new Error('Collapsed mobile sidebar must not introduce horizontal overflow');
  await page.locator('#sidebarToggle').click();
  await page.locator('.app-shell.is-sidebar-collapsed').waitFor({ state: 'detached' });
  if (!await page.locator('.sidebar').isVisible()) throw new Error('Mobile sidebar must reappear when expanded');

  if (browserErrors.length) throw new Error(`Admin browser errors:\n${browserErrors.join('\n')}`);
  console.log(`Admin UI passed on desktop and mobile; screenshots: ${screenshotDir}`);
} finally {
  await browser?.close();
  await stopServer();
  let reachable = true;
  try { await fetch(`${origin}/healthz`); } catch { reachable = false; }
  if (reachable) throw new Error(`Test server is still reachable on port ${port}`);
  rmSync(dataDir, { recursive: true, force: true });
}
