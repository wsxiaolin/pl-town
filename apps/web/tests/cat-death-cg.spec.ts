import { expect, test } from '@playwright/test';
import { FRAME_ADVANCE_TIMEOUT, waitForCityReady } from './helpers';

test('Cat Death CG is available only through the hidden cinematic debug API', async ({ page }) => {
  await waitForCityReady(page, 'cat-death-cg-tester');

  await expect(page.locator('[data-cat-death-cg]')).toHaveCount(0);
  const apiShape = await page.evaluate(() => {
    const api = (window as any)._mini;
    return {
      hasPlay: typeof api?.cinematics?.playCatDeath === 'function',
      hasStop: typeof api?.cinematics?.stopCatDeath === 'function',
      hasStatus: typeof api?.cinematics?.isCatDeathActive === 'function',
      hasPublicShortcut: 'playCatDeath' in window,
    };
  });
  expect(apiShape).toEqual({ hasPlay: true, hasStop: true, hasStatus: true, hasPublicShortcut: false });

  const handle = await page.evaluateHandle(() => (window as any)._mini.cinematics.playCatDeath());
  const handleShape = await handle.evaluate(handle => {
    return {
      hasFinished: handle.finished instanceof Promise,
      hasStop: typeof handle.stop === 'function',
      active: (window as any)._mini.cinematics.isCatDeathActive(),
    };
  });
  expect(handleShape).toEqual({ hasFinished: true, hasStop: true, active: true });

  const overlay = page.locator('[data-cat-death-cg="death-of-a-cat"]');
  // is-active lands on the next animation frame (catDeathCGController), and
  // software-GL runners can stall frames for seconds — the 5 s default
  // budgeted out on CI (shard 1 hard-fail on #268's run).
  await expect(overlay).toHaveClass(/is-active/, { timeout: FRAME_ADVANCE_TIMEOUT });
  await expect(overlay.locator('canvas')).toBeVisible();
  await expect(overlay.getByText('自由从来不是死亡的反义词')).toHaveCount(0);
  await expect(overlay.locator('.cat-death-cg__end-blackout')).toHaveCount(1);
  // Caption slots crossfade: both can be current until the next animation
  // frame, especially under software GL. Visibility does not require uniqueness.
  await expect(overlay.locator('.cat-death-cg__caption.is-current').first()).toBeVisible();

  const viewport = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('[data-cat-death-cg] canvas')!;
    return {
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  expect(viewport.canvasWidth).toBeGreaterThan(0);
  expect(viewport.canvasHeight).toBeGreaterThan(0);
  expect(viewport.overflow).toBeLessThanOrEqual(1);

  // Active clears synchronously, but finished resolves only after the real
  // fade-out timer detaches the overlay. Await that lifecycle rather than
  // racing a DOM poll's wall-clock budget against a stalled software-GL frame.
  const stopped = await handle.evaluate(async handle => {
    const stopped = (window as any)._mini.cinematics.stopCatDeath();
    const activeAfterStop = (window as any)._mini.cinematics.isCatDeathActive();
    const mountedAfterStop = document.querySelectorAll('[data-cat-death-cg]').length;
    const reason = await handle.finished;
    return {
      stopped,
      activeAfterStop,
      mountedAfterStop,
      reason,
      mountedAfterFinish: document.querySelectorAll('[data-cat-death-cg]').length,
    };
  });
  expect(stopped).toEqual({
    stopped: true,
    activeAfterStop: false,
    mountedAfterStop: 1,
    reason: 'skipped',
    mountedAfterFinish: 0,
  });
  await expect(overlay).toHaveCount(0);
  await handle.dispose();
});
