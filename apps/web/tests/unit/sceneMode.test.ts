import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * The hello handler must stop as soon as a reload is requested: otherwise it
 * writes the token, refreshes the governance session, fires the connected
 * callbacks and reports player.connect while the old page is being torn down
 * (double boot / duplicated telemetry).
 */
test('scene mode reloads once and hello stops handling it', async () => {
  class StubWebSocket {
    static OPEN = 1;
    readyState = StubWebSocket.OPEN;
    listeners = new Map<string, Array<(event: any) => void>>();
    sent: string[] = [];
    constructor(public url: string) {}
    addEventListener(type: string, listener: (event: any) => void) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    send(data: string) { this.sent.push(data); }
    close() {}
    emit(type: string, event?: unknown) {
      for (const listener of this.listeners.get(type) ?? []) listener(event ?? {});
    }
  }

  const g = globalThis as Record<string, any>;
  const saved = {
    window: g.window, localStorage: g.localStorage,
    WebSocket: g.WebSocket, sessionStorage: g.sessionStorage,
    fetch: g.fetch,
    __TOWN_VITE_API_BASE__: g.__TOWN_VITE_API_BASE__,
    __TOWN_VITE_SERVER_URL__: g.__TOWN_VITE_SERVER_URL__,
  };
  const reloads: string[] = [];
  const storage = new Map<string, string>();

  g.window = {
    location: { reload: () => reloads.push('reload'), hostname: '127.0.0.1', protocol: 'http:' },
    setTimeout: () => 1,
    clearTimeout: () => {},
  };
  g.sessionStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
  };
  g.localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  };
  g.__TOWN_VITE_API_BASE__ = '';
  g.__TOWN_VITE_SERVER_URL__ = '';
  g.fetch = async () => { throw new Error('offline'); };
  g.WebSocket = StubWebSocket as unknown;

  try {
    const scene = await import('../../src/core/sceneMode.js');
    assert.equal(scene.isMinimalScene(), true, 'initial mode is minimal');
    await scene.loadSceneMode();
    assert.equal(scene.isMinimalScene(), true, 'offline first visit defaults to minimal');
    storage.set('minicity.scene-mode', 'false');
    await scene.loadSceneMode();
    assert.equal(scene.isMinimalScene(), false, 'offline reload respects a cached full scene');

    for (const minimal of [true, false]) {
      g.fetch = async () => Response.json({ minimal });
      await scene.loadSceneMode();
      assert.equal(scene.isMinimalScene(), minimal, 'server mode overrides the cache');
      assert.equal(storage.get('minicity.scene-mode'), String(minimal));
    }

    const { MultiplayerClient } = await import('../../src/network/MultiplayerClient.js');
    const client = new MultiplayerClient({});
    const socket = new StubWebSocket('ws://127.0.0.1:8787');
    (client as unknown as { socket: StubWebSocket }).socket = socket;

    storage.clear();
    reloads.length = 0;
    (client as unknown as { handle: (raw: string) => void }).handle(JSON.stringify({
      type: 'hello', token: 'next-token', user: { id: 'u1', nickname: '旅人', position: { x: 0, y: 0, z: 0 } },
      sceneMode: { minimal: false },
    }));

    assert.deepEqual(reloads, [], 'unchanged hello must not reload');
    assert.equal(storage.get('minicityServerToken'), 'next-token', 'hello must persist its token');

    storage.clear();
    reloads.length = 0;
    (client as unknown as { handle: (raw: string) => void }).handle(JSON.stringify({
      type: 'hello', token: 'stale-token', user: { id: 'u1', nickname: '旅人', position: { x: 0, y: 0, z: 0 } },
      sceneMode: { minimal: true },
    }));

    assert.deepEqual(reloads, ['reload'], 'mode change requests exactly one reload');
    assert.equal(storage.has('minicityServerToken'), false, 'stale hello must not persist its token');
    assert.equal(storage.get('minicity.scene-mode'), 'true');
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete g[key];
      else g[key] = value;
    }
  }
});
