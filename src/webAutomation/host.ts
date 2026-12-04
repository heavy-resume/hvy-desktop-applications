import type { PlatformSignal, SitePatternDefinition } from './sitePatterns';

/**
 * What the background automation needs from a browser host. The real
 * implementation lives in the Tauri and Electron hosts (worker webviews,
 * inspector injection, result routing by worker ID); the mock host
 * implements the same contract over simulated sites.
 */
export interface BrowserHost {
  createWorker(profileId: string): Promise<string>;
  closeWorker(workerId: string): Promise<void>;
  showWorker(workerId: string): Promise<void>;
  hideWorker(workerId: string): Promise<void>;

  navigate(workerId: string, url: string): Promise<PageLocation>;
  back(workerId: string): Promise<PageLocation>;
  /**
   * What the worker's page last asked to open in a new tab or window since its last command (a row that opens its item
   * with `window.open`, a link with `target="_blank"`): such a request opens nothing by itself, so the worker's page
   * stays as it was. Taken, it opens in a worker of its own, of the same profile, and loads there; null when there is
   * none. The caller closes that worker.
   */
  takeOpenedWindow(workerId: string): Promise<{ workerId: string; url: string } | null>;
  inspect(workerId: string, request: InspectionRequest): Promise<PageInspection>;
  runCommand(workerId: string, request: CommandRequest): Promise<CommandResult>;
  /** Same-origin, credentialed request made from inside the page the worker is on. */
  request(workerId: string, request: HostRequest): Promise<HostResponse>;
  /** What the worker's page is: where, its type, and the icon it names. */
  pageInfo(workerId: string): Promise<PageInfo>;

  /**
   * Reads a file (a served document) from the host process into memory,
   * outside any page: a GET with no credentials or cookies, no redirects (a
   * redirect is an error), no referrer, and no cache. Nothing is saved. Fails
   * if more than `maxBytes` arrive. The caller checks the URL's origin first.
   */
  fetchFile(url: string, options: { maxBytes: number }): Promise<Uint8Array>;

  openUserWindow(profileId: string, url: string): Promise<void>;
  hideUserWindow(profileId: string): Promise<void>;
  onNavigation(listener: (event: NavigationEvent) => void): () => void;
}

export interface PageLocation {
  url: string;
}

export interface PageInfo {
  url: string;
  /** The document's type: text/html for a page, or a text file's or an image's own (text/plain, image/x-icon). */
  contentType: string;
  /** The icon the page names (link rel="icon"), as an address; null when it names none. */
  icon: string | null;
}

export interface InspectionRequest {
  /** Patterns whose structural matchers should run on the page (results are keyed by pattern ID). */
  patterns: SitePatternDefinition[];
  /** Fingerprints to evaluate, keyed by pattern ID. */
  fingerprints: Record<string, PlatformSignal[]>;
  /**
   * A list needs no more than this many rows read: reading stops there, rather than scrolling the rest of the page for
   * more. Unset, every row on the page is read.
   */
  listingLimit?: number;
  /** A list pattern whose anchors are checked too (`PageInspection.anchors`). */
  anchorsOf?: SitePatternDefinition;
}

/** A list pattern's anchors on the page: whether they all hold, and if not, the first that doesn't, said for a person. */
export interface AnchorCheck {
  ready: boolean;
  problem: string | null;
}

export interface ExtractedRecord {
  /** Opaque, short-lived reference used to run item commands. */
  ref: string;
  values: Record<string, unknown>;
}

export interface PatternMatch {
  confidence: number;
  records: ExtractedRecord[];
}

export interface PageInspection {
  url: string;
  /** False when an interstitial blocks the expected page. */
  ready: boolean;
  attention?: 'challenge' | 'sign-in-wall';
  matches: Record<string, PatternMatch>;
  /** Number of matched signals per requested fingerprint; absent when it did not match. */
  fingerprintMatches: Record<string, number>;
  frames: Array<{ src: string }>;
  /** Asked for (`anchorsOf`) and the pattern has anchors: how they stand. */
  anchors?: AnchorCheck;
}

export interface CommandRequest {
  /** The pattern the command belongs to; its matcher holds the command. */
  pattern: SitePatternDefinition;
  commandId: string;
  recordRef?: string;
  /** A pagination command's page to go to: page numbers click this one. */
  pageNumber?: number;
}

export interface CommandResult {
  status: 'executed' | 'no_match' | 'ambiguous';
}

export interface HostRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

export interface HostResponse {
  status: number;
  contentType: string;
  body: unknown;
}

export interface NavigationEvent {
  profileId: string;
  window: 'user' | 'worker';
  workerId?: string;
  url: string;
}
