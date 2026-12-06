import { Logger } from '@/utils/logging';

const STORAGE_KEY = 'sketcher_prefs';
/** Pre-Redux builds stored the selected VLM under its own key; read it once as a fallback. */
const LEGACY_VLM_KEY = 'selectedVLM';

export type ThemePreference = 'light' | 'dark' | 'system';
export type ExportFormat = 'drawio' | 'svg' | 'png';

/** API-key preference fields, one per supported VLM provider. */
export type ApiKeyField =
  | 'geminiApiKey'
  | 'claudeApiKey'
  | 'gpt4oApiKey'
  | 'qwenApiKey'
  | 'florenceApiKey'
  | 'cogvlmApiKey'
  | 'llavaApiKey';

export type Preferences = Partial<Record<ApiKeyField, string>> & {
  theme?: ThemePreference;
  exportFormat?: ExportFormat;
  selectedVlm?: string;
};

// Simple obfuscation (not real encryption)
function encode(str: string) {
  return btoa(encodeURIComponent(str));
}

function decode(str: string) {
  try {
    return decodeURIComponent(atob(str));
  } catch {
    return '';
  }
}

/** Decode both the current format and the legacy `btoa(unescape(...))` format. */
function decodeAny(str: string): Preferences {
  for (const candidate of [decode(str), legacyDecode(str)]) {
    if (!candidate) continue;
    try {
      return JSON.parse(candidate) as Preferences;
    } catch {
      // try next format
    }
  }
  return {};
}

function legacyDecode(str: string) {
  try {
    const binary = atob(str);
    const bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return '';
  }
}

export function savePreferences(prefs: Preferences) {
  try {
    localStorage.setItem(STORAGE_KEY, encode(JSON.stringify(prefs)));
    Logger.trace(Logger.Categories.STORAGE, 'Preferences saved');
  } catch (e) {
    Logger.error(Logger.Categories.STORAGE, 'Failed to save preferences', e);
  }
  saveServerKeys(prefs);
}

/**
 * The installed app is served by the sketcher command, which keeps API keys in
 * ~/.sketcher/keys.json so they survive updates and do not depend on one browser.
 * The Vite dev server has no such endpoint; there the keys live in localStorage only.
 */
const KEYS_ENDPOINT = '/__sketcher/keys';
let keysServerAvailable = false;

type ApiKeys = Partial<Record<ApiKeyField, string>>;

function apiKeysOf(prefs: Preferences): ApiKeys {
  const keys: ApiKeys = {};
  for (const [name, value] of Object.entries(prefs)) {
    if (name.endsWith('ApiKey') && typeof value === 'string' && value.trim()) keys[name as ApiKeyField] = value.trim();
  }
  return keys;
}

function saveServerKeys(prefs: Preferences) {
  if (!keysServerAvailable) return;
  fetch(KEYS_ENDPOINT, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(apiKeysOf(prefs)),
  }).then(res => {
    if (!res.ok) Logger.error(Logger.Categories.STORAGE, `Saving API keys failed: HTTP ${res.status}`);
  }).catch(e => Logger.error(Logger.Categories.STORAGE, 'Saving API keys failed', e));
}

/**
 * Load the keys the sketcher server keeps and merge them with the browser's: a key the
 * server has wins, a key only the browser has is copied to the server. Returns the merged
 * keys, or null when the app is not served by sketcher.
 */
export async function syncKeysWithServer(local: Preferences): Promise<ApiKeys | null> {
  let serverKeys: ApiKeys;
  try {
    const res = await fetch(KEYS_ENDPOINT, { cache: 'no-store' });
    // The dev server answers unknown paths with index.html, so insist on JSON
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('application/json')) return null;
    serverKeys = apiKeysOf(await res.json());
  } catch {
    return null;
  }
  keysServerAvailable = true;
  const merged = { ...apiKeysOf(local), ...serverKeys };
  if (Object.keys(merged).length !== Object.keys(serverKeys).length) {
    Logger.info(Logger.Categories.STORAGE, 'Copying API keys from the browser to the sketcher data directory');
    saveServerKeys(merged);
  }
  return merged;
}

export function loadPreferences(): Preferences {
  try {
    const data = localStorage.getItem(STORAGE_KEY);
    const prefs = data ? decodeAny(data) : {};
    if (!prefs.selectedVlm) {
      const legacyVlm = localStorage.getItem(LEGACY_VLM_KEY);
      if (legacyVlm) prefs.selectedVlm = legacyVlm;
    }
    return prefs;
  } catch (e) {
    Logger.error(Logger.Categories.STORAGE, 'Failed to load preferences', e);
    return {};
  }
}

export function clearPreferences() {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LEGACY_VLM_KEY);
  } catch (e) {
    Logger.error(Logger.Categories.STORAGE, 'Failed to clear preferences', e);
  }
}
