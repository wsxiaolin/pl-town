import { RESIDENT_TOKEN_KEY as TOKEN_KEY } from '../core/residentToken';
import { setTelemetryUser, trackClientMessage, trackEvent } from '../core/telemetryClient';
import { isWeather, type Weather } from '../city/weather';
import { syncSceneMode } from '../core/sceneMode';
import { applyCityState, refreshCityGovernanceSession } from '../city/cityGovernanceClient';

export type NetPosition = { x: number; y: number; z: number; rotation?: number };
export type NetUser = { id: string; nickname: string; position: NetPosition; verified?: boolean };
export type House = { buildingId: string; name: string | null; ownerId: string; ownerNickname: string; members: Array<{ userId: string; nickname: string; verified?: boolean }> };
export type HousingRequest = {
  id: number;
  buildingId: string;
  houseName: string | null;
  ownerId: string;
  ownerNickname: string;
  requesterId: string;
  requesterNickname: string;
  targetId: string;
  targetNickname: string;
  kind: 'invite' | 'application';
  createdAt: string;
};
export type NetPlayerProgress = {
  currency: number;
  inventory: Record<string, number>;
  repeatableRewardClaims: Record<string, number>;
  achievements: string[];
  unlockedBuildings: string[];
  visitedBuildings: string[];
  daily: { dayKey: string; checkInStreak: number; checkInClaimed: boolean; visitedBuildings: string[]; claimedMissions: string[]; fulfilledOrders: string[] };
};
export type NetMarketListing = {
  id: string;
  itemId: string;
  quantity: number;
  price: number;
  status: 'active' | 'sold' | 'cancelled';
  sellerId: string;
  sellerNickname: string;
  buyerId: string | null;
  createdAt: string;
};
export type NetMarketListings = { active: NetMarketListing[]; own: NetMarketListing[] };
export type NetProgressionCatalog = {
  initialCurrency: number;
  buildingPrices: Record<string, number>;
  buildingUnlockable?: Record<string, boolean>;
  globallyUnlockedBuildings?: string[];
  achievementRewards: Record<string, number>;
  products: Record<string, { itemId: string; name: string; unitPrice: number; category: 'food' | 'story' }>;
  dailyCheckIn: { baseReward: number; streakBonus: number; maxStreakBonus: number };
  dailyMissions: ReadonlyArray<{ id: string; title: string; description: string; target: number; reward: number }>;
  store: { dayKey: string; featuredProductId: string; discountPercent: number };
  recipes?: ReadonlyArray<{ id: string; name: string; description: string; ingredients: ReadonlyArray<{ itemId: string; quantity: number }>; output: { itemId: string; quantity: number } }>;
  dailySupplyOrder?: { id: string; title: string; description: string; requirements: ReadonlyArray<{ itemId: string; quantity: number }>; reward: number; dayKey: string };
  market?: { maxListingQuantity: number; maxListingPrice: number; maxActiveListings: number };
  tradeableItemIds?: string[];
};
export type NetStoryProgress = {
  storyId: string;
  definitionVersion: number;
  nodeId: string;
  flags: Record<string, boolean | number | string | null>;
  ending: string | null;
  visitCount: number;
  updatedAt: string;
};
export type NetWeather = Weather;
export type NetChatMessage = { messageId: number; userId: string; nickname: string; text: string; createdAt: string };
export type NetTheme = { id: string };
/** fireworks.* 透传消息（结构见 city/fireworks/fireworksClient.ts）。 */
export type NetFireworksMessage = { type: string; [key: string]: unknown };

type ServerMessage =
  | { type: 'hello'; token?: string; user?: NetUser; players?: NetUser[]; houses?: House[]; requests?: HousingRequest[]; progress?: NetPlayerProgress; catalog?: NetProgressionCatalog; weather?: NetWeather; theme?: NetTheme; sceneMode?: { minimal: boolean } }
  | { type: 'world.scene-mode'; minimal: boolean }
  | { type: 'player.joined'; player: NetUser }
  | { type: 'player.updated'; player: NetUser }
  | { type: 'player.moved'; playerId: string; position: NetPosition }
  | { type: 'player.left'; playerId: string }
  | { type: 'chat'; messageId: number; userId: string; nickname: string; text: string }
  | { type: 'chat.history'; messages: NetChatMessage[] }
  | { type: 'chat.removed'; messageId: number; reason: string }
  | { type: 'housing.updated' | 'housing.list'; houses?: House[] }
  | { type: 'housing.requests'; requests?: HousingRequest[] }
  | { type: 'progress.updated'; progress: NetPlayerProgress; catalog: NetProgressionCatalog; event?: Record<string, unknown> }
  | { type: 'story.updated'; story: NetStoryProgress; event?: Record<string, unknown> }
  | { type: 'world.weather'; weather: NetWeather }
  | { type: 'world.theme'; theme?: NetTheme }
  | { type: 'world.catalog'; catalog?: NetProgressionCatalog }
  | { type: 'market.listings'; listings?: NetMarketListings }
  | { type: 'city.updated'; state: unknown }
  | { type: 'fireworks.listed' | 'fireworks.saved' | 'fireworks.deleted' | 'fireworks.library'; [key: string]: unknown }
  | { type: 'error'; message?: string; code?: string };

type Callbacks = {
  connected?: (user: NetUser, players: NetUser[], houses: House[]) => void;
  connection?: (state: 'connecting' | 'connected' | 'disconnected') => void;
  playerJoined?: (player: NetUser) => void;
  playerUpdated?: (player: NetUser) => void;
  playerMoved?: (id: string, position: NetPosition) => void;
  playerLeft?: (id: string) => void;
  chat?: (message: { messageId: number; userId: string; nickname: string; text: string }) => void;
  chatHistory?: (messages: NetChatMessage[]) => void;
  chatRemoved?: (message: { messageId: number; reason: string }) => void;
  houses?: (houses: House[]) => void;
  requests?: (requests: HousingRequest[]) => void;
  progress?: (progress: NetPlayerProgress, catalog: NetProgressionCatalog, event?: Record<string, unknown>) => void;
  story?: (story: NetStoryProgress, event?: Record<string, unknown>) => void;
  weather?: (weather: NetWeather) => void;
  theme?: (theme: NetTheme) => void;
  fireworks?: (message: NetFireworksMessage) => void;
  worldCatalog?: (catalog: NetProgressionCatalog) => void;
  marketListings?: (listings: NetMarketListings) => void;
  authenticationFailed?: (message: string, code?: string) => void;
  error?: (message: string) => void;
};

declare const __TOWN_VITE_SERVER_URL__: string;

const serverUrl = (): string => {
  const configured = __TOWN_VITE_SERVER_URL__.trim();
  if (configured) return configured;
  // Fail closed: without an explicit VITE_SERVER_URL, plaintext ws:// is only
  // ever used for loopback development origins. Nickname/password and the
  // session token travel on this socket, so any other origin upgrades to
  // wss:// instead of silently downgrading to an interceptable transport.
  const hostname = window.location.hostname;
  const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
  const protocol = window.location.protocol === 'https:' || !loopback ? 'wss:' : 'ws:';
  return `${protocol}//${hostname}:8787`;
};

export class MultiplayerClient {
  private socket: WebSocket | null = null;
  private reconnectTimer = 0;
  private closed = false;
  private authorized = false;
  private callbacks: Callbacks;
  user: NetUser | null = null;

  constructor(callbacks: Callbacks) { this.callbacks = callbacks; }
  connect() {
    this.closed = false; this.authorized = false; this.callbacks.connection?.('connecting');
    try { this.socket = new WebSocket(serverUrl()); } catch { this.scheduleReconnect(); return; }
    this.socket.addEventListener('open', () => {
      // The session token obtained from the email/password HTTP login is the
      // only credential the socket needs.
      const token = localStorage.getItem(TOKEN_KEY) ?? undefined;
      this.send({ type: 'hello', token });
    });
    this.socket.addEventListener('message', (event) => this.handle(event.data));
    this.socket.addEventListener('close', () => { this.socket = null; this.callbacks.connection?.('disconnected'); if (!this.closed) this.scheduleReconnect(); });
    this.socket.addEventListener('error', () => this.socket?.close());
  }
  private scheduleReconnect() { window.clearTimeout(this.reconnectTimer); this.reconnectTimer = window.setTimeout(() => this.connect(), 2500); }
  private handle(raw: string) {
    let message: ServerMessage; try { message = JSON.parse(raw) as ServerMessage; } catch { return; }
    if (message.type === 'world.scene-mode') { syncSceneMode(message.minimal); return; }
    if (message.type === 'hello' && syncSceneMode(message.sceneMode?.minimal)) return;
    if (message.type === 'hello') { if (message.token) localStorage.setItem(TOKEN_KEY, message.token); refreshCityGovernanceSession(); this.authorized = true; this.user = message.user ?? null; setTelemetryUser(message.user?.id ?? null); this.callbacks.connection?.('connected'); this.callbacks.connected?.(message.user as NetUser, message.players ?? [], message.houses ?? []); this.callbacks.requests?.(message.requests ?? []); this.callbacks.progress?.(message.progress as NetPlayerProgress, message.catalog as NetProgressionCatalog); if (isWeather(message.weather)) this.callbacks.weather?.(message.weather); this.callbacks.theme?.(message.theme ?? { id: 'default' }); trackEvent('player.connect', { nickname: message.user?.nickname }); }
    else if (message.type === 'player.joined') this.callbacks.playerJoined?.(message.player);
    else if (message.type === 'player.updated') this.callbacks.playerUpdated?.(message.player);
    else if (message.type === 'player.moved') this.callbacks.playerMoved?.(message.playerId, message.position);
    else if (message.type === 'player.left') this.callbacks.playerLeft?.(message.playerId);
    else if (message.type === 'chat') this.callbacks.chat?.(message);
    else if (message.type === 'chat.history') this.callbacks.chatHistory?.(message.messages);
    else if (message.type === 'chat.removed') this.callbacks.chatRemoved?.(message);
    else if (message.type === 'housing.updated' || message.type === 'housing.list') this.callbacks.houses?.(message.houses ?? []);
    else if (message.type === 'housing.requests') this.callbacks.requests?.(message.requests ?? []);
    else if (message.type === 'progress.updated') this.callbacks.progress?.(message.progress, message.catalog, message.event);
    else if (message.type === 'story.updated') this.callbacks.story?.(message.story, message.event);
    else if (message.type === 'world.weather' && isWeather(message.weather)) this.callbacks.weather?.(message.weather);
    else if (message.type === 'world.theme') this.callbacks.theme?.(message.theme ?? { id: 'default' });
    else if (message.type === 'world.catalog' && message.catalog) this.callbacks.worldCatalog?.(message.catalog);
    else if (message.type === 'market.listings' && message.listings) this.callbacks.marketListings?.(message.listings);
    else if (message.type === 'fireworks.listed' || message.type === 'fireworks.saved' || message.type === 'fireworks.deleted' || message.type === 'fireworks.library') this.callbacks.fireworks?.(message);
    else if (message.type === 'city.updated') applyCityState(message.state);
    else if (message.type === 'error') {
      const errorMessage = message.message ?? '服务器请求失败';
      if (!this.authorized && !this.closed) {
        localStorage.removeItem(TOKEN_KEY);
        refreshCityGovernanceSession();
        this.callbacks.authenticationFailed?.(errorMessage, message.code);
        this.closed = true;
        window.clearTimeout(this.reconnectTimer);
        this.socket?.close();
        this.socket = null;
      } else this.callbacks.error?.(errorMessage);
    }
  }
  send(message: object): boolean { trackClientMessage(message as Record<string, unknown>); if (this.socket?.readyState !== WebSocket.OPEN) return false; this.socket.send(JSON.stringify(message)); return true; }
  position(position: NetPosition) { this.send({ type: 'position', position }); }
  chat(text: string) { this.send({ type: 'chat', text }); }
  chatHistory() { return this.send({ type: 'chat.history' }); }
  housing(type: string, payload: Record<string, unknown> = {}) { this.send({ type: `housing.${type}`, ...payload }); }
  close() { this.closed = true; window.clearTimeout(this.reconnectTimer); this.socket?.close(); this.socket = null; }
}
