import { expect, test, type Page } from '@playwright/test';
import { seedCityStorage, stubFullScene, stubNewsstandWebSocket, waitForCityBooted } from './helpers';

const yesterdayKey = 'minicityStory.side.yesterday.spring-1997.v1';
const yesterdaySave = JSON.stringify({
  storyId: 'side.yesterday.spring-1997', nodeId: 'diary-recognized', flags: {}, visitCount: 1, updatedAt: 1,
});

async function seedYesterday(page: Page) {
  await page.addInitScript(({ key, save }) => {
    // 导航回完整模式时不能重写存档，否则会掩盖极简模式丢档的问题。
    if (sessionStorage.getItem('seededYesterday')) return;
    localStorage.setItem(key, save);
    sessionStorage.setItem('seededYesterday', '1');
  }, { key: yesterdayKey, save: yesterdaySave });
}

test.beforeEach(async ({ page }) => {
  const user = 'story-gate-tester';
  stubNewsstandWebSocket(page, user);
  await seedCityStorage(page, user);
});

// SUSPENDED-MODE TEST — when the echo story is restored (flip the checklist
// in apps/web/vite.config.ts), this case must be rewritten to assert the
// restored behaviour (linche opens the real dialog, guide header appears
// after entry), not deleted: it is the only e2e pin on the echo gate.
test('echo story entry stays suspended and the guide header stays hidden', async ({ page }) => {
  await stubFullScene(page);
  await waitForCityBooted(page);

  // A fresh save never entered the echo story, so the suspended-story guide
  // header must stay hidden instead of floating over the city.
  await expect(page.locator('.echo-story-nav')).toBeHidden();

  // Clicking 林澈 only surfaces the suspension notice; the story stays
  // untouched and the guide header stays hidden afterwards.
  await page.evaluate(() => (window as any)._mini.interactNpc('linche'));
  await expect(page.locator('#utText')).toContainText('回声');
  await expect(page.locator('.echo-story-nav')).toBeHidden();
});

test('an in-progress story locks other story entries with a toast', async ({ page }) => {
  await stubFullScene(page);
  await seedYesterday(page);
  await waitForCityBooted(page);

  // With 昨日之歌 active, clicking 林澈 (owned by the suspended echo story)
  // must be blocked by the mutual-exclusion gate and surface a toast.
  await page.evaluate(() => (window as any)._mini.interactNpc('linche'));
  await expect(page.locator('#utText')).toContainText('剧情正在进行中');
});

test('极简模式不触发旧档剧情，切回完整模式后昨日之歌指引只导航并需在报摊亲自推进', async ({ page }) => {
  test.setTimeout(180_000);
  let minimal = true;
  await page.route('**/town-api/scene-mode', (route) => route.fulfill({ json: { minimal } }));
  await seedYesterday(page);
  await waitForCityBooted(page);

  expect(await page.evaluate(() => (window as any)._mini.npcs.some((npc: any) => npc.profile.storyOnly))).toBe(false);
  const guide = page.locator('.echo-story-nav');
  const dialog = page.locator('#npcOverlay');
  await expect(guide).toHaveCount(0);

  // 德拉和园长原本会被互斥门拦住；laxy 瓦则会直接打开 S001 门楣。
  // 极简下都应走 NPC 自己的普通对话，而不是仅隐藏剧情 HUD。
  for (const [id, option] of [
    ['della', '你在数什么？'],
    ['zoo_keeper', '和园长聊聊'],
    ['laxy', '和 laxy 瓦 聊聊'],
  ] as const) {
    expect(await page.evaluate((npcId) => (window as any)._mini.interactNpc(npcId), id)).toBe(true);
    await expect(dialog).toHaveClass(/open/);
    await expect(dialog).not.toHaveClass(/story-mode/);
    await expect(page.locator('#npcOptions')).toContainText(option);
    await expect(page.locator('#utText')).not.toContainText('剧情正在进行中');
    await page.locator('#npcClose').click();
  }

  await page.evaluate(() => (window as any)._mini.interactBuilding('newsstand'));
  await expect(page.locator('#newsstandPanel')).toHaveClass(/open/);
  await expect(dialog).not.toHaveClass(/open/);
  await expect(guide).toHaveCount(0);
  expect(await page.evaluate(() => Object.fromEntries(
    Object.entries(localStorage).filter(([key]) => key.startsWith('minicityStory.')),
  ))).toEqual({ [yesterdayKey]: yesterdaySave });

  minimal = false;
  await waitForCityBooted(page);
  await expect(guide).toBeVisible();
  await expect(guide).toContainText('报摊');

  // Clicking the HUD guide only pans the camera. It must NOT trigger the
  // newsstand interaction the player is meant to walk to in person.
  await guide.click();
  await expect(page.locator('#npcOverlay')).not.toHaveClass(/open/);

  // Only the in-person newsstand interaction advances the story to 秋嫂.
  await page.evaluate(() => (window as any)._mini.interactBuilding('newsstand'));
  await expect(page.locator('#npcOverlay')).toHaveClass(/open/);
  await expect(page.locator('#npcName')).toHaveText('秋嫂');
});
