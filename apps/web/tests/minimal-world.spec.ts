import { expect, test } from '@playwright/test';
import type { CityProject } from '../src/city/cityGovernanceClient';
import { pushCityState, stubCityWebSocket, waitForCityReady, waitForMapShotsPreloaded } from './helpers';

test('极简场景只保留平面城区，建设快照不恢复城外地貌或设施', async ({ page }) => {
  test.setTimeout(150_000);
  const version = 'minimal-world';
  const projects: CityProject[] = [
    { id: 'library-project', name: 'library', description: '', kind: 'building', buildingId: 'library', cost: 1 },
    { id: 'far-road', name: 'road', description: '', kind: 'road', road: { x: 80, z: 0, width: 6, depth: 2 }, cost: 1 },
  ];
  const config = { schemaVersion: 1, version, projects, personalPlots: [], decorations: [], initialBuiltBuildingIds: [] };
  const state = { epoch: version, revision: 1, configVersion: version, decorations: [],
    projects: projects.map(({ id }) => ({ id, funded: 0, built: false, votes: 0 })) };
  stubCityWebSocket(page, { user: 'minimal-world', unlockedBuildings: ['newsstand', 'writingclub_outer', 'kingice'] });
  await page.route('**/town-api/scene-mode', (route) => route.fulfill({ json: { minimal: true } }));
  await page.route('**/town-api/city/config', (route) => route.fulfill({ json: config }));
  await page.route('**/town-api/city/state', (route) => route.fulfill({ json: state }));
  await waitForCityReady(page, 'minimal-world');
  await waitForMapShotsPreloaded(page);
  const limits = await page.evaluate(() => {
    const mini = (window as any)._mini;
    const start = new mini.THREE.Vector3(0, 0, -6);
    const south = new mini.THREE.Vector3(0, 0, 232);
    return {
      hasResidents: mini.npcs.some((npc: any) => !npc.profile.storyOnly),
      seaChart: mini.mapShotsReady().archipelago,
      stations: mini.transit.stations().length,
      islandPath: mini.navigation.buildRoadPath(start, south).length,
      northPath: mini.navigation.buildRoadPath(start, new mini.THREE.Vector3(0, 0, -54.5)).length,
      southernEdge: mini.navigation.resolveMovement(new mini.THREE.Vector3(0, 0, 40), south).z,
      canTeleportToIsland: mini.teleport(-126, 232),
      hasSeaDeck: mini.openBuildingDialog('observation_deck'),
    };
  });
  expect(limits.hasResidents).toBe(true);
  expect(limits.seaChart).toBe(false);
  expect(limits.stations).toBe(0);
  expect(limits.islandPath).toBe(0);
  expect(limits.northPath).toBeGreaterThan(0);
  expect(limits.southernEdge).toBe(42);
  expect(limits.canTeleportToIsland).toBe(false);
  expect(limits.hasSeaDeck).toBe(false);

  const inspect = () => page.evaluate(() => {
    const scene = (window as any)._mini.scene;
    const hasPlot = (id: string) => scene.children.some((child: any) => child.userData.buildingId === id);
    return {
      libraryPlot: hasPlot('library'),
      outerPlot: hasPlot('commons_outer'),
      northPlot: hasPlot('north_stellar_hall'),
      flatGround: scene.getObjectByName('city-district-ground')?.geometry.type === 'PlaneGeometry',
      excluded: [
        'world-far-ground', 'lanping-mountain-terrain', 'cityside-meadow-terrain', 'river-chenxi',
        'river-chenxi-water', 'minglan-isles', 'west-beach', 'shore-surf', 'year-archipelago',
        'year-town-transit', 'year-town-ground', 'echo-observatory', 'bismarck-model', 'road:far-road',
      ].filter((name) => scene.getObjectByName(name)),
    };
  });
  const expected = { libraryPlot: false, outerPlot: true, northPlot: true, flatGround: true, excluded: [] };
  await expect.poll(inspect).toEqual(expected);
  await pushCityState(page, { ...state, revision: 2, projects: state.projects.map((p) => ({ ...p, funded: 1, built: true })) });
  await expect.poll(inspect).toEqual({ ...expected, libraryPlot: true });

  await expect(page.locator('#onlinePanelToggle')).toHaveClass(/connected/);
  for (const [id, title] of [['writingclub_outer', '野生菌餐馆'], ['kingice', 'King Ice']] as const) {
    expect(await page.evaluate((buildingId) => (window as any)._mini.interactBuilding(buildingId), id)).toBe(true);
    await expect(page.locator('#modalOverlay')).toHaveClass(/open/);
    await expect(page.locator('#modalTitle')).toHaveText(title);
    await expect(page.locator('#npcOverlay')).not.toHaveClass(/open/);
    await page.locator('#modalClose').click();
    await expect(page.locator('#modalOverlay')).not.toHaveClass(/open/);
  }
  expect(await page.evaluate(() => localStorage.getItem('minicityWildMushroomVisits'))).toBeNull();
});

test('极简模式可在画布领取沃柑和发现猫咖纸张，不进入剧情', async ({ page }) => {
  test.setTimeout(150_000);
  await page.route('**/town-api/scene-mode', (route) => route.fulfill({ json: { minimal: true } }));
  await page.route('**/town-api/city/**', (route) => route.abort());
  await page.addInitScript(() => localStorage.setItem('minicity.tutorial.v1', 'done'));
  const progress = { currency: 0, inventory: { mandarin: 0 }, achievements: ['citizen'], unlockedBuildings: [], visitedBuildings: ['activity', 'catcafe'] };
  const catalog = { initialCurrency: 0, buildingPrices: {}, achievementRewards: { minicity_origin: 50, cat_cafe_note: 30 }, products: {} };
  const claims: string[] = [];
  let disconnect: (() => Promise<void>) | undefined;
  await page.routeWebSocket((url) => url.port === '8787', (socket) => {
    if (disconnect) return;
    disconnect = () => socket.close();
    socket.onMessage((raw) => {
      const request = JSON.parse(String(raw));
      const update = (event: object) => socket.send(JSON.stringify({ type: 'progress.updated', progress, catalog, event }));
      if (request.type === 'hello') {
        socket.send(JSON.stringify({ type: 'hello', token: 'stub-token', progress, catalog, players: [], houses: [], requests: [],
          user: { id: 'picker', nickname: 'picker', position: { x: 0, y: 0, z: -6 } } }));
      } else if (request.type === 'progress.reward.claim') {
        claims.push(request.rewardId);
        const claimed = request.rewardId === 'mandarin_daily' && progress.inventory.mandarin === 0;
        if (claimed) progress.inventory.mandarin++;
        update({ type: 'reward.claimed', rewardId: request.rewardId, claimed });
      } else if (request.type === 'progress.achievement.unlock') {
        progress.achievements.push(request.achievementId);
        update({ type: 'achievement.unlocked', achievementId: request.achievementId, reward: 0 });
      }
    });
  });
  await waitForCityReady(page, 'picker');
  const connection = page.locator('#onlinePanelToggle');
  await expect(connection).toHaveClass(/connected/);
  // 排除随机路过的 NPC 抢先命中射线；仍然通过画布拾取真实兴趣点。
  await page.locator('.pf-btn[data-filter="friends"]').dispatchEvent('click');
  const points = await page.evaluate(() => {
    const mini = (window as any)._mini;
    const targets: Record<string, [number, number, number]> = {};
    mini.scene.traverseVisible((mesh: any) => {
      const id = mesh.userData.sceneInterestPointId;
      if (mesh.isMesh && id) targets[id] ??= mesh.getWorldPosition(new mini.THREE.Vector3()).toArray();
    });
    return targets;
  });
  expect(Object.keys(points).sort()).toEqual(['cat-cafe-note', 'origin-orange-tree']);
  expect(await page.evaluate(() => (window as any)._mini.interactInterestPoint('west-beach'))).toBe(false);
  const discover = async (id: string, name: string, role: string, line: string) => {
    const position = await page.evaluate(([x, y, z]) => {
      const mini = (window as any)._mini;
      mini.focus(x + 1.5, z, 4);
      mini.camera.updateMatrixWorld();
      const p = new mini.THREE.Vector3(x, y, z).project(mini.camera);
      return { clientX: (1 + p.x) * innerWidth / 2, clientY: (1 - p.y) * innerHeight / 2 };
    }, points[id]!);
    await page.locator('#c').dispatchEvent('click', position);
    const overlay = page.locator('#npcOverlay');
    await expect(overlay).toHaveClass(/open/);
    await expect(overlay).not.toHaveClass(/story-mode|cg-mode|blackout-mode/);
    await expect(page.locator('#npcName')).toHaveText(name);
    await expect(page.locator('#npcRole')).toHaveText(role);
    await expect(page.locator('#npcLine')).toHaveText(line);
    await expect(page.locator('#npcOptions button')).toHaveCount(0);
    await page.locator('#npcClose').click();
    await expect(overlay).not.toHaveClass(/open/);
  };
  const tree = (role: string) => discover('origin-orange-tree', '沃柑树', role, '城中的守望者，它或许不是最高的，但它见证了最多的风雨');
  await tree('获得沃柑 ×1');
  await expect.poll(() => progress.achievements).toContain('minicity_origin');
  await tree('今天已经领取过沃柑了。');
  await expect(page.locator('#onlineInventoryView [data-item-id="mandarin"] .sp-ul-thresh')).toHaveText('× 1');
  await discover('cat-cafe-note', '掉落的纸', '猫咖馆旁', '');
  await expect.poll(() => progress.achievements).toEqual(['citizen', 'minicity_origin', 'cat_cafe_note']);
  await disconnect!();
  await expect(connection).not.toHaveClass(/connected/);
  await tree('离线时无法领取每日沃柑。');
  expect(claims).toEqual(['mandarin_daily', 'mandarin_daily']);
});
