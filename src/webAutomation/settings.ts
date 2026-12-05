import type { CapabilityAuthorizations } from './authorization';

export interface AccountSummary {
  origin: string;
  profileId: string;
  checkedAt: number;
}

/** Local app settings used by web automation. Never written into a document. */
export interface AutomationSettings {
  /** By the document's key (Galaxy's file reference, documentAutomation's `documentPath`). */
  authorizations: CapabilityAuthorizations<string>;
  /** `${origin}\0${profileId}` → account summary. */
  accounts: Record<string, AccountSummary>;
  /** Origin → the page its API calls are made from (webApi.ts, ApiTransport), as found. */
  apiPages: WebApiPages;
}

/**
 * The page each site's API calls are made from, by its origin: a page of the site with no scripts of its own (its
 * favicon, its robots.txt, `quiet`), checked again each time it is loaded; or, with none, the page its capability names.
 */
export type WebApiPages = Record<string, { url: string; quiet: boolean }>;

export interface AutomationSettingsStore {
  get(): AutomationSettings;
  update(change: (settings: AutomationSettings) => AutomationSettings): void;
}

export function emptyAutomationSettings(): AutomationSettings {
  return { authorizations: {}, accounts: {}, apiPages: {} };
}

export function createMemorySettingsStore(initial: AutomationSettings = emptyAutomationSettings()): AutomationSettingsStore {
  let value = structuredClone(initial);
  return {
    get: () => value,
    update: (change) => {
      value = change(value);
    },
  };
}

/** The stored pages, each on its own origin, dropping malformed entries. */
export function normalizeWebApiPages(value: unknown): WebApiPages {
  return Object.fromEntries(Object.entries(isRecord(value) ? value : {}).flatMap(([origin, raw]) => {
    if (!isRecord(raw) || typeof raw.url !== 'string' || typeof raw.quiet !== 'boolean') return [];
    try {
      return new URL(raw.url).origin === origin ? [[origin, { url: raw.url, quiet: raw.quiet }]] : [];
    } catch {
      return [];
    }
  }));
}

export function accountKey(origin: string, profileId: string): string {
  return `${origin}\0${profileId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Loads service approvals (also Galaxy's `appSettings.webServiceApprovals`), dropping malformed entries. */
export function normalizeCapabilityAuthorizations(value: unknown): CapabilityAuthorizations<string> {
  return Object.fromEntries(Object.entries(isRecord(value) ? value : {}).flatMap(([documentPath, byCapability]) => {
    const entries = Object.entries(isRecord(byCapability) ? byCapability : {}).flatMap(([capabilityId, raw]) => {
      if (!isRecord(raw) || typeof raw.profileId !== 'string' || !isRecord(raw.partHashes) || typeof raw.authorizedAt !== 'number') return [];
      const partHashes = Object.fromEntries(Object.entries(raw.partHashes).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
      return [[capabilityId, {
        capabilityId,
        profileId: raw.profileId,
        partHashes,
        authorizedAt: raw.authorizedAt,
        ...(typeof raw.name === 'string' && raw.name ? { name: raw.name } : {}),
      }]];
    });
    return entries.length ? [[documentPath, Object.fromEntries(entries)]] : [];
  }));
}

/** Loads persisted automation settings, dropping malformed entries rather than failing. */
export function normalizeAutomationSettings(value: unknown): AutomationSettings {
  const source = isRecord(value) ? value : {};
  const authorizations = normalizeCapabilityAuthorizations(source.authorizations);
  const accounts = Object.fromEntries(Object.entries(isRecord(source.accounts) ? source.accounts : {}).flatMap(([key, raw]) => {
    if (!isRecord(raw) || typeof raw.origin !== 'string' || typeof raw.profileId !== 'string') return [];
    if (key !== accountKey(raw.origin, raw.profileId)) return [];
    return [[key, {
      origin: raw.origin,
      profileId: raw.profileId,
      checkedAt: typeof raw.checkedAt === 'number' ? raw.checkedAt : 0,
    }]];
  }));
  return {
    authorizations,
    accounts,
    apiPages: normalizeWebApiPages(source.apiPages),
  };
}

/**
 * How much web automation does at once (App Settings, "Web collection"): pages collection reads on one site, and in
 * all; and web API calls a browser profile makes at once (to a service's API, not a site's pages, so not paced as
 * page loads are).
 */
export interface CollectionWorkerLimits {
  perSite: number;
  total: number;
  apiCalls: number;
  /** Queue jobs at once, across every queue: each a call and its result's handling (queue.ts, Semaphore). */
  queueJobs: number;
}

export const DEFAULT_COLLECTION_WORKER_LIMITS: CollectionWorkerLimits = { perSite: 2, total: 4, apiCalls: 4, queueJobs: 2 };
/** Each collection worker is a webview, and API calls share one page: these bound what the settings accept. */
export const COLLECTION_WORKER_LIMIT_BOUNDS: CollectionWorkerLimits = { perSite: 4, total: 8, apiCalls: 8, queueJobs: 8 };

/** The stored limits, each a whole number within its bounds, or its default. */
export function normalizeCollectionWorkerLimits(value: unknown): CollectionWorkerLimits {
  const source = isRecord(value) ? value : {};
  const limit = (key: keyof CollectionWorkerLimits) => {
    const stored = source[key];
    return typeof stored === 'number' && Number.isInteger(stored)
      ? Math.min(COLLECTION_WORKER_LIMIT_BOUNDS[key], Math.max(1, stored))
      : DEFAULT_COLLECTION_WORKER_LIMITS[key];
  };
  return { perSite: limit('perSite'), total: limit('total'), apiCalls: limit('apiCalls'), queueJobs: limit('queueJobs') };
}
