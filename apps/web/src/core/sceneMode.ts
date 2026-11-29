import { townApiFetch } from './townApi';

const cacheKey = 'minicity.scene-mode';
let minimal = false;
let reloadRequested = false;

export const isMinimalScene = () => minimal;

function remember(value: boolean) {
  try { sessionStorage.setItem(cacheKey, String(value)); } catch { /* Storage may be disabled. */ }
}

export async function loadSceneMode(): Promise<void> {
  try { minimal = sessionStorage.getItem(cacheKey) === 'true'; } catch { /* First visit or private storage. */ }
  try {
    const response = await townApiFetch('/town-api/scene-mode', { cache: 'no-store', signal: AbortSignal.timeout(4000) });
    if (!response.ok) return;
    const mode = await response.json();
    if (typeof mode?.minimal === 'boolean') {
      minimal = mode.minimal;
      remember(minimal);
    }
  } catch { /* Keep the last known mode when the city is offline. */ }
}

/**
 * Aligns the live page with a mode announced by the server. Returns true when
 * the page is reloading and the caller must stop handling the current message:
 * `minimal` and the session cache are updated before reload, and the lock makes
 * repeated announcements (hello plus broadcast, reconnects) a no-op.
 */
export function syncSceneMode(value: unknown): boolean {
  if (typeof value !== 'boolean' || value === minimal || reloadRequested) return false;
  reloadRequested = true;
  minimal = value;
  remember(value);
  window.location.reload();
  return true;
}
