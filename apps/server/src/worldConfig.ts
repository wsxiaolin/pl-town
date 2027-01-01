import { db } from './db.js';
import { BUILDING_CATALOG } from './buildingCatalog.js';
import { coerceShopProduct, cloneShopCatalog, DEFAULT_SHOP_CATALOG, SHOP_PRODUCT_MAX, type ShopProduct } from './shopCatalog.js';
import type { Weather } from './types.js';

/**
 * Server-wide world configuration persisted in SQLite and applied to every
 * resident: the weather the server broadcasts, the per-building unlock
 * overrides, and the shop catalog (name/price/availability per product).
 * Kept deliberately small: one JSON row per logical section in
 * `world_config`, cached in memory because the server is single-process.
 */

export const WEATHER_VALUES: readonly Weather[] = ['clear', 'rain', 'snow', 'snow-deep'];
export const BUILDING_UNLOCK_STATES = ['default', 'locked', 'open'] as const;
export type BuildingUnlockState = (typeof BUILDING_UNLOCK_STATES)[number];
export type BuildingOverrides = Record<string, BuildingUnlockState>;

export type WeatherConfig = { value: Weather; autoBroadcast: boolean };

/**
 * 城市主题（视觉/季节活动皮肤）。服务端只下发主题 ID；具体的装饰与
 * 特殊建筑表现由客户端内置渲染（`spring-festival` = 春节主题）。新增
 * 主题 ID 时客户端必须先具备对应表现，再在此登记。
 */
export const THEME_IDS = ['default', 'spring-festival'] as const;
export type ThemeId = (typeof THEME_IDS)[number];
export type ThemeConfig = { id: ThemeId };
const DEFAULT_THEME: ThemeConfig = { id: 'default' };

export type { ShopProduct };
export { DEFAULT_SHOP_CATALOG };

// The generated catalog mirrors exactly the buildings the server manages
// (BUILDING_PRICES), so validating against it keeps "accepted" == "effective".
const BUILDING_IDS = new Set(BUILDING_CATALOG.map((building) => building.id));
const DEFAULT_WEATHER: WeatherConfig = { value: 'clear', autoBroadcast: true };
const now = () => new Date().toISOString();

const isWeather = (value: unknown): value is Weather => typeof value === 'string' && (WEATHER_VALUES as readonly string[]).includes(value);
const isUnlockState = (value: unknown): value is BuildingUnlockState => typeof value === 'string' && (BUILDING_UNLOCK_STATES as readonly string[]).includes(value);

function readRow(key: string): unknown {
  const row = db.prepare('SELECT value_json FROM world_config WHERE key = ?').get(key) as { value_json: string } | undefined;
  if (!row) return undefined;
  try { return JSON.parse(row.value_json) as unknown; } catch { return undefined; }
}

function writeRow(key: string, value: unknown): void {
  db.prepare(`
    INSERT INTO world_config (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
  `).run(key, JSON.stringify(value), now());
}

function parseWeather(value: unknown): WeatherConfig {
  if (!value || typeof value !== 'object') return { ...DEFAULT_WEATHER };
  const input = value as Partial<WeatherConfig>;
  return {
    value: isWeather(input.value) ? input.value : DEFAULT_WEATHER.value,
    autoBroadcast: typeof input.autoBroadcast === 'boolean' ? input.autoBroadcast : DEFAULT_WEATHER.autoBroadcast,
  };
}

export function getSceneMode() {
  return { minimal: readRow('scene-mode') !== false };
}

export function setSceneMode(minimal: boolean) {
  writeRow('scene-mode', minimal);
}

function parseOverrides(value: unknown): BuildingOverrides {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const overrides: BuildingOverrides = {};
  for (const [id, state] of Object.entries(value as Record<string, unknown>)) {
    if (!BUILDING_IDS.has(id) || !isUnlockState(state) || state === 'default') continue;
    overrides[id] = state;
  }
  return overrides;
}

/** Lenient parse for the persisted row: skip broken entries, fall back to the shipped defaults. */
function parseShopProducts(value: unknown): ShopProduct[] {
  const entries = value && typeof value === 'object' && Array.isArray((value as { products?: unknown }).products)
    ? (value as { products: unknown[] }).products
    : null;
  if (!entries) return cloneShopCatalog(DEFAULT_SHOP_CATALOG);
  const products: ShopProduct[] = [];
  const seen = new Set<string>();
  for (const raw of entries) {
    const product = coerceShopProduct(raw);
    if (!product || seen.has(product.itemId)) continue;
    seen.add(product.itemId);
    products.push(product);
    if (products.length >= SHOP_PRODUCT_MAX) break;
  }
  if (products.length < entries.length) {
    // A present-but-corrupt row silently degrades to an empty/partial shop for
    // every resident; make it diagnosable instead of failing closed blindly.
    console.warn(`[world-config] shop catalog dropped ${entries.length - products.length} of ${entries.length} entries while parsing`);
  }
  return products;
}

/** Validate an untrusted shop payload; returns null when the shape is wrong. */
export function sanitizeShopProducts(input: unknown): ShopProduct[] | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const entries = (input as { products?: unknown }).products;
  if (!Array.isArray(entries) || entries.length > SHOP_PRODUCT_MAX) return null;
  const products: ShopProduct[] = [];
  const seen = new Set<string>();
  for (const raw of entries) {
    const product = coerceShopProduct(raw);
    if (!product || seen.has(product.itemId)) return null;
    seen.add(product.itemId);
    products.push(product);
  }
  return products;
}

let weatherCache: WeatherConfig | null = null;
let overridesCache: BuildingOverrides | null = null;
let shopCache: ShopProduct[] | null = null;
let themeCache: ThemeConfig | null = null;

export function getWeatherConfig(): WeatherConfig {
  if (!weatherCache) weatherCache = parseWeather(readRow('weather'));
  return { ...weatherCache };
}

export function setWeatherConfig(config: WeatherConfig): WeatherConfig {
  const next: WeatherConfig = { value: isWeather(config.value) ? config.value : DEFAULT_WEATHER.value, autoBroadcast: config.autoBroadcast === true };
  writeRow('weather', next);
  weatherCache = next;
  return { ...next };
}

export function getBuildingOverrides(): BuildingOverrides {
  if (!overridesCache) overridesCache = parseOverrides(readRow('buildings'));
  return { ...overridesCache };
}

/** Drop the in-memory cache so the next read reflects the current database (used after an in-process restore). */
export function resetWorldConfig(): void {
  weatherCache = null;
  overridesCache = null;
  shopCache = null;
  themeCache = null;
}

export function getShopProducts(): ShopProduct[] {
  if (!shopCache) shopCache = parseShopProducts(readRow('shop'));
  return shopCache.map((product) => ({ ...product }));
}

/**
 * Persist an already-sanitized catalog (`sanitizeShopProducts` output). The
 * validated array is stored as-is so the write path stays lossless; only the
 * persisted row goes through the lenient parser on the next read.
 */
export function setShopProducts(products: ShopProduct[]): ShopProduct[] {
  writeRow('shop', { products });
  shopCache = products;
  return products.map((product) => ({ ...product }));
}

export function setBuildingOverrides(overrides: BuildingOverrides): BuildingOverrides {
  const next = parseOverrides(overrides);
  writeRow('buildings', next);
  overridesCache = next;
  return { ...next };
}

export function getThemeConfig(): ThemeConfig {
  if (!themeCache) {
    const row = readRow('theme') as Partial<ThemeConfig> | undefined;
    themeCache = row && (THEME_IDS as readonly string[]).includes(row.id as string) ? { id: row.id as ThemeId } : { ...DEFAULT_THEME };
  }
  return { ...themeCache };
}

export function setThemeConfig(config: ThemeConfig): ThemeConfig {
  const next: ThemeConfig = (THEME_IDS as readonly string[]).includes(config.id) ? { id: config.id } : { ...DEFAULT_THEME };
  writeRow('theme', next);
  themeCache = next;
  return { ...next };
}

/** Validate an untrusted theme payload; returns null when the shape is wrong. */
export function sanitizeThemeId(input: unknown): ThemeId | null {
  return typeof input === 'string' && (THEME_IDS as readonly string[]).includes(input) ? input as ThemeId : null;
}

/** Validate an untrusted override payload; returns null when the shape is wrong. */
export function sanitizeOverrides(input: unknown): BuildingOverrides | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > BUILDING_IDS.size) return null;
  const overrides: BuildingOverrides = {};
  for (const [id, state] of entries) {
    if (!BUILDING_IDS.has(id) || !isUnlockState(state)) return null;
    if (state !== 'default') overrides[id] = state;
  }
  return overrides;
}
