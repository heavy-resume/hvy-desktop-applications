import { getActiveStateRuntime, getRefreshReaderBlock, getRenderApp, runWithStateRuntime } from '../../../heavy-file-format/src/state';
import { indexedQueueSpool } from '../queueSpoolStore';
import { runPluginDocumentHooks } from '../../../heavy-file-format/src/plugins/hooks';
import type { VisualDocument } from '../../../heavy-file-format/src/types';
import { openExternalUrl, saveAppSettings, type AppSettings } from '../backend';
import { NO_FILE, type FileKey, type RuntimeDocument } from '../runtimeDocuments';
import { state } from '../state';
import { trace } from '../traceLog';
import { systemClock } from './clock';
import { setDocumentAutomationOpener, openDocumentAutomation, WEB_AUTOMATION_PLUGINS, type DocumentAutomation } from './documentAutomation';
import { readWebAutomationBlocks } from './documentBlocks';
import { visitBlocksInList } from '../../../heavy-file-format/src/block-traversal';
import { getSectionId } from '../../../heavy-file-format/src/section-ops';
import type { VisualBlock } from '../../../heavy-file-format/src/editor/types';
import { withoutScheduledDocument, withScheduleBlock } from './scheduleSettings';
import { scheduledDocuments, updateScheduledDocuments } from './scheduleStore';
import type { CollectionDefinition, CollectionRunState } from './collection';
import type { SitePatternDefinition } from './sitePatterns';
import { createWebAutomationRuntime, type AutomationEvent, type WebAutomationRuntime } from './entryPoints';
import { WebAutomationError } from './errors';
import type { BrowserHost } from './host';
import type { AccountSummary, AutomationSettings, AutomationSettingsStore } from './settings';

/**
 * Web automation in the app: one runtime over the browser host, and each
 * open document's automation, opened the first time its plugins render or
 * are called (inside the document's state runtime).
 */

let host: BrowserHost | null = null;
let runtime: WebAutomationRuntime | null = null;
// Account summaries are refreshed by the session probe, so they are not persisted.
let accounts: Record<string, AccountSummary> = {};
const openedByDocument = new WeakMap<object, DocumentAutomation>();
// Each open document's file reference: its automation (queues, what its handlers heard, service approvals) is keyed by
// the reference, so a document renamed or moved keeps it with nothing to update.
const documentPaths = new Map<object, RuntimeDocument | null>();

// The key a document's automation runs under: its file reference, or none for a document not saved to a file yet.
function automationKey(file: RuntimeDocument | null | undefined): FileKey {
  return file?.path ? file.documentId : NO_FILE;
}

// Each evaluation of this module starts with no host: a second one in the same page explains "needs a browser host".
trace('webAutomation app module evaluated', import.meta.url);

export const WEB_AUTOMATION_PLUGIN_IDS = new Set(WEB_AUTOMATION_PLUGINS.map((plugin) => plugin.id));

/** Web automation's settings, kept in the app settings beside Galaxy's other web capability settings. */
const settings: AutomationSettingsStore = {
  get: (): AutomationSettings => ({
    authorizations: state.appSettings.webServiceApprovals,
    accounts,
    apiPages: state.appSettings.webApiPages,
  }),
  update: (change) => {
    const next = change(settings.get());
    accounts = next.accounts;
    // Keyed by the documents' automation keys, which are their file references.
    state.appSettings = { ...state.appSettings, webServiceApprovals: next.authorizations as AppSettings['webServiceApprovals'], webApiPages: next.apiPages };
    void saveAppSettings(state.appSettings).then((saved) => {
      state.appSettings = saved;
    });
  },
};

/** The browser host web automation runs on. Until one is set, documents get no web automation plugins. */
export function setWebAutomationHost(next: BrowserHost): void {
  trace('webAutomation host set', import.meta.url);
  host = next;
  runtime = null;
}

export function hasWebAutomationHost(): boolean {
  return host !== null;
}

/** The delay scale a development build sets (VITE_WEB_AUTOMATION_DELAY_SCALE); production always paces fully. */
function developmentDelayScale(): number {
  const scale = import.meta.env.DEV ? Number(import.meta.env.VITE_WEB_AUTOMATION_DELAY_SCALE ?? 1) : 1;
  return Number.isFinite(scale) && scale >= 0 ? scale : 1;
}

function appRuntime(): WebAutomationRuntime {
  if (!host) throw new WebAutomationError('invalid_request', 'Web automation needs a browser host.');
  if (runtime) return runtime;
  runtime = createWebAutomationRuntime({
    host,
    clock: systemClock,
    random: Math.random,
    settings,
    profiles: () => state.integrationRegistry.profiles.map(({ id, name }) => ({ id, name })),
    createId: () => crypto.randomUUID(),
    // Development only: VITE_WEB_AUTOMATION_DELAY_SCALE shortens (or lengthens) the delays between page loads.
    // How many pages are collected at once (App Settings): read as each page's turn comes, so a change applies next.
    scheduler: { navigationDelayScale: developmentDelayScale(), collectionLimits: () => state.appSettings.webCollectionLimits },
    // Offline, loads and calls to sites that aren't local wait for the network to come back.
    connectivity: {
      online: () => navigator.onLine,
      whenOnline: (listener) => {
        window.addEventListener('online', listener);
        return () => window.removeEventListener('online', listener);
      },
    },
  });
  recentEvents.length = 0;
  runtime.events.subscribe((event) => {
    // In the trace too, with when each happened: how long each queue call and API request took (paths only, no queries).
    trace(`automation:${event.source}`, event.message);
    recentEvents.push(event);
    if (recentEvents.length > RECENT_EVENT_LIMIT) recentEvents.splice(0, recentEvents.length - RECENT_EVENT_LIMIT);
  });
  return runtime;
}

// The last automation events, oldest first: what Background activity lists, so a stall shows what it was doing.
const RECENT_EVENT_LIMIT = 200;
const recentEvents: AutomationEvent[] = [];

/** The section and block of the component-list a CLI path such as /body/jobs/job-list names (top-level sections). */
function componentListAt(document: VisualDocument, listPath: string): { sectionKey: string; blockId: string } | null {
  const [root, sectionId, blockId] = listPath.split('/').filter(Boolean);
  if (root !== 'body' || !sectionId || !blockId) return null;
  const section = document.sections.find((candidate) => candidate.customId === sectionId);
  const block = section?.blocks.find((candidate) => candidate.schema.id === blockId);
  return section && block ? { sectionKey: section.key, blockId: block.id } : null;
}

/** Readers rerender on every automation event (sessions, runs, queues). */
/**
 * UI: Set up this site, "Open the page". The page in its own window, in the profile's browser store (the integration
 * browser's too), with nothing of Galaxy's in it: to sign in, pass a check that you're human, or accept its cookies
 * before setting the site up.
 */
export function openProfilePage(profileId: string, url: string): Promise<void> {
  return appRuntime().deps.host.openUserWindow(profileId, url);
}

/** UI: Set up this site, picking an example item: the row's item, opened as a run opens it. */
export function openListedItem(profileId: string, listUrl: string, link: string): Promise<{ url: string }> {
  return appRuntime().openListedItem(profileId, listUrl, link);
}

/** UI: Set up this site, Test: a fetch of the list page with the setup being made, stopped after `count` items, keeping nothing. */
export function testSiteSetup(profileId: string, definition: CollectionDefinition, listUrl: string, count: number) {
  return appRuntime().testSetup(profileId, definition, listUrl, count);
}

/** UI: Set up this site, picking an example item whose opener has no link: clicked in a worker; null when it opened nothing. */
export function openListedItemByClick(profileId: string, listUrl: string, pattern: SitePatternDefinition, values: Record<string, unknown>): Promise<{ url: string } | null> {
  return appRuntime().openListedItemByClick(profileId, listUrl, pattern, values);
}

export function subscribeWebAutomation(listener: (event: AutomationEvent) => void): () => void {
  return appRuntime().events.subscribe(listener);
}

/**
 * A document opened or saved: its schedule block, if it has one, lists it among the scheduled documents (its jobs as the
 * block declares them, each off until the user turns it on); without one, it is no longer listed.
 */
function syncScheduledDocument(document: VisualDocument, file: RuntimeDocument | null | undefined): void {
  const key = automationKey(file);
  if (!file || !key) return;
  const schedule = readWebAutomationBlocks(document).schedules[0];
  updateScheduledDocuments((documents) => (schedule ? withScheduleBlock(documents, key, file.name, schedule.config) : withoutScheduledDocument(documents, key)));
}

const openDocumentAutomationLookup = (rawDocument: object) => {
  const document = rawDocument as VisualDocument;
  const stateRuntime = getActiveStateRuntime();
  const file = state.document?.source ?? null;
  // Coming back to a saved document's tab reads a fresh copy of it: the copy it replaces closes, so the file has one
  // automation, and one set of script handlers. Its queues and what its handlers heard are the file's, kept by its reference.
  for (const [replaced, replacedFile] of [...documentPaths]) {
    if (!automationKey(file) || replaced === document || replacedFile !== file) continue;
    openedByDocument.get(replaced)?.close();
    openedByDocument.delete(replaced);
    documentPaths.delete(replaced);
  }
  documentPaths.set(document, file);
  const opened = openDocumentAutomation(appRuntime(), {
    documentPath: () => automationKey(documentPaths.get(document)),
    document,
    stateRuntime,
    // A record sink wrote items outside any script: redraw just the list it wrote to, as the reader's own controls do,
    // so the rest of the document (and where you are in it) stays as it is. The whole document is redrawn when the
    // list is not on screen to refresh (another view, or not shown). Redrawing just the list skips the document hooks a
    // full redraw ends with, so they run after it: the document's scripts see the new items, as after any other change.
    onDocumentChange: (current, listPath) => runWithStateRuntime(current, () => {
      markChanged(document);
      const list = componentListAt(document, listPath);
      if (!list || !getRefreshReaderBlock()(window.document, list.sectionKey, list.blockId)) getRenderApp()();
      else void runPluginDocumentHooks('unknown');
    }),
    // A plugin wrote rows into the document's database (a record sink, a ranking): its table views read it again on a
    // redraw, which ends with the document hooks, so its scripts see the new rows.
    onDatabaseChange: (current) => {
      markChanged(document);
      runWithStateRuntime(current, () => getRenderApp()());
    },
    // A block's settings written outside its reader: the document draws again, and is unsaved.
    onSettingsChange: (current) => {
      markChanged(document);
      runWithStateRuntime(current, () => getRenderApp()());
    },
    // Its scripts' callbacks write into it themselves (their database writes, their blocks): one in a background tab
    // is unsaved from then, so going back to it (a scheduled job's Save and Close too) keeps what they wrote.
    onScriptRan: () => markChanged(document),
    openInBrowser: openExternalUrl,
    scheduled: () => scheduledDocuments()[automationKey(documentPaths.get(document)) as FileKey] ?? null,
    // Collected queue results, kept on this computer until processed and saved: an encrypted document's with its key.
    spool: indexedQueueSpool(() => automationKey(documentPaths.get(document)), () => document.encryption),
  });
  openedByDocument.set(document, opened);
  opened.automation.onBusyChange((busy) => {
    for (const listener of [...(backgroundWorkWatchers.get(document) ?? [])]) listener(busy);
  });
  syncScheduledDocument(document, file);
  return opened.lookup;
};
setDocumentAutomationOpener(openDocumentAutomationLookup);

let markChanged: (document: object) => void = () => undefined;

/**
 * How the app marks a document its automation wrote into (rows, items, a block's settings): one in a background tab is
 * unsaved from then, so switching back to it keeps what was written instead of reading the file again.
 */
export function setAutomationChangeMarker(marker: (document: object) => void): void {
  markChanged = marker;
}

/** Scheduled jobs: a document's automation, opened as its plugins open it, for running a job in it. */
export function documentAutomationFor(document: object): DocumentAutomation | null {
  if (!openedByDocument.has(document)) openDocumentAutomationLookup(document);
  return openedByDocument.get(document) ?? null;
}

/**
 * Who is told when a document's background work starts or ends: its mount, which turns undo off meanwhile, and a mount
 * kept for a tab switched away from, which goes once the work ends.
 */
const backgroundWorkWatchers = new Map<object, Set<(busy: boolean) => void>>();

/**
 * A mounted document: told whether it has background work (queues with work left, collection runs, calls, and its
 * scripts' callbacks) now, if its automation is open, and each time that starts or ends. Stops when the mount goes.
 */
export function watchBackgroundWork(document: object, listener: (busy: boolean) => void): () => void {
  const listeners = backgroundWorkWatchers.get(document) ?? new Set();
  backgroundWorkWatchers.set(document, listeners);
  listeners.add(listener);
  if (openedByDocument.get(document)?.automation.isBusy()) listener(true);
  return () => {
    listeners.delete(listener);
    if (!listeners.size && backgroundWorkWatchers.get(document) === listeners) backgroundWorkWatchers.delete(document);
  };
}

/**
 * Whether a document's web automation is open: its queues (paused ones and their entries too), runs, and sign-in watchers
 * are the app's, and answer to its mount's scripts and plugin approvals. Its mount stays while the app holds the document.
 */
export function hasWebAutomation(document: object): boolean {
  return openedByDocument.has(document);
}

/** Document save: each queue block takes its queue's state, just before the document is serialized. */
export function saveWebAutomationQueues(document: object): void {
  openedByDocument.get(document)?.saveQueues();
  syncScheduledDocument(document as VisualDocument, documentPaths.get(document));
}

/** Holds the calls into a document's scripts until let go (a checkpoint writing it); nothing to hold without its automation. */
export function holdDocumentScripts(document: object): () => void {
  return openedByDocument.get(document)?.automation.holdScriptCalls() ?? (() => undefined);
}

/** Document saved (its file written): its queues' spool lets go of the results processed before the save. */
export function webAutomationDocumentSaved(document: object): void {
  openedByDocument.get(document)?.saved();
}

/**
 * A link clicked in a document: one to a site its web plugins use opens in Galaxy's browser window, in their profile.
 * False when it is not one of theirs (or the document's automation is not open), so it opens in the default browser.
 */
export function openWebAutomationLink(document: object, url: string): boolean {
  return openedByDocument.get(document)?.automation.openLink(url) ?? false;
}

let isDocumentOpen: (document: object) => boolean = () => false;

/** How the app tells whether a document object is still open (in the document pane or a background tab). */
export function setOpenDocumentCheck(check: (document: object) => boolean): void {
  isDocumentOpen = check;
}

/**
 * A mount was destroyed. Remounting the same document (switching mode, or
 * coming back to its tab) keeps its automation, so its scripts' handlers stay
 * registered. Once the app no longer holds the document (its tab closed, or
 * it was replaced by a fresh copy), its queues detach: calls already sent
 * finish, and their results wait for the next open.
 */
export function releaseWebAutomation(document: object): void {
  setTimeout(() => {
    if (isDocumentOpen(document)) return;
    const file = documentPaths.get(document);
    openedByDocument.get(document)?.close();
    openedByDocument.delete(document);
    documentPaths.delete(document);
    // The file's tab closed (no copy of it is open): opening it again starts afresh.
    if (automationKey(file) && ![...documentPaths.values()].includes(file ?? null)) runtime?.forgetDocument(automationKey(file));
  }, 0);
}

// Paused for the user: to sign in, allow the service, or deal with what the service's response said (such as quota).
const UNATTENDED_PAUSES = new Set(['not_authenticated', 'not_authorized', 'response']);

/**
 * The open documents with background work waiting for the user: a collection run that needs them (a page to deal
 * with), or a queue paused until they sign in, allow it, or resume it after reopening. The document's own blocks say
 * what and offer the actions; the app marks the document's tab.
 */
export function documentsNeedingYou(): string[] {
  if (!host) return [];
  const paths: string[] = [];
  for (const [document, file] of documentPaths) {
    const state = openedByDocument.get(document)?.lookup.automation.getState();
    if (!state) continue;
    const runWaits = state.runs.some((run) => run.status === 'needs-attention');
    const queueWaits = Object.values(state.queues).some((queue) => queue.entries.some((entry) => entry.status === 'queued' || entry.status === 'running' || entry.status === 'waiting-retry')
      && (queue.awaitingResume || (queue.paused && UNATTENDED_PAUSES.has(queue.pauseReason ?? ''))));
    if (runWaits || queueWaits) paths.push(file?.path ?? '');
  }
  return paths;
}

export interface BackgroundQueueSummary {
  queueId: string;
  queued: number;
  running: number;
  retrying: number;
  failed: number;
  /** Each failed entry and why it failed, newest last. */
  failures: Array<{ key: string; error: string }>;
  paused: boolean;
  pauseReason: string | null;
  /** What the service said, when its response paused the queue. */
  pauseMessage: string | null;
  awaitingResume: boolean;
  /**
   * Paused until the user signs in, allows the service, or chooses a profile: where in the document they do it (the
   * service's web API block, else the queue's own), as the document can navigate to it. Null otherwise.
   */
  goTo: string | null;
}

// Paused for something the user does in the document's service block: sign in, allow it, or choose a profile.
const SETUP_PAUSES = new Set(['not_authenticated', 'not_authorized', 'no_profile']);

/** Where the document navigates to a block: its id, or else the id of the section it is in. */
function navigationTarget(document: VisualDocument, block: VisualBlock): string | null {
  if (block.schema.id) return block.schema.id;
  for (const section of document.sections) {
    let found = false;
    visitBlocksInList(section.blocks, (candidate) => {
      if (candidate === block) found = true;
    });
    if (found) return getSectionId(section);
  }
  return null;
}

/** The block a queue paused for the user's setup takes them to: the web API block it calls, else the queue's own. */
export function setupTarget(document: VisualDocument, queueId: string): string | null {
  const blocks = readWebAutomationBlocks(document);
  const queue = blocks.queues.find(({ config }) => config.queueId === queueId);
  const service = blocks.webApis.find(({ config }) => config.capabilityId === queue?.config.target.args.capabilityId);
  const block = service?.block ?? queue?.block;
  return block ? navigationTarget(document, block) : null;
}

export interface BackgroundRunSummary {
  runId: string;
  name: string;
  status: CollectionRunState['status'];
  collected: number;
  skipped: number;
  problems: number;
}

/** What Background activity shows. Plain data, so the app can keep it in its state and render it. */
export interface BackgroundActivity {
  /**
   * Each job a browser worker is running, with the worker's profile and kind (an idle worker once, its label null); an
   * API worker runs several at once. Whether the job is held on a page that needs the user (a collection run's
   * attention), so it waits rather than works, and whether the same call is running or waiting more than once.
   */
  workers: Array<{ workerId: string; profile: string; kind: 'collection' | 'api'; label: string | null; needsYou: boolean; duplicate: boolean }>;
  /** Jobs waiting for a worker, in the order they will get one; whether the same call is running or waiting twice. */
  waitingJobs: Array<{ profile: string; kind: 'collection' | 'api'; label: string; duplicate: boolean }>;
  /** Each open document with collection runs going or queued work. */
  documents: Array<{ path: string; runs: BackgroundRunSummary[]; queues: BackgroundQueueSummary[] }>;
  /** Newest first. */
  events: AutomationEvent[];
}

const ACTIVE_RUN_STATUSES = new Set<CollectionRunState['status']>(['running', 'needs-attention']);

export function backgroundActivity(): BackgroundActivity {
  if (!host) return { workers: [], waitingJobs: [], documents: [], events: [] };
  const scheduler = appRuntime().scheduler.getState();
  const profileName = (profileId: string) => state.integrationRegistry.profiles.find(({ id }) => id === profileId)?.name ?? profileId;
  const identities = [...scheduler.workers.flatMap(({ jobs }) => jobs.map(({ identity }) => identity)), ...scheduler.waitingJobs.map(({ identity }) => identity)];
  const twice = (identity: string) => identities.indexOf(identity) !== identities.lastIndexOf(identity);
  const documents: BackgroundActivity['documents'] = [];
  const attentionWorkers = new Set<string>();
  for (const [document, file] of documentPaths) {
    const path = file?.path ?? '';
    const lookup = openedByDocument.get(document)?.lookup;
    if (!lookup) continue;
    const automationState = lookup.automation.getState();
    for (const run of automationState.runs) if (run.attention) attentionWorkers.add(run.attention.workerId);
    const runs = automationState.runs.filter((run) => ACTIVE_RUN_STATUSES.has(run.status)).map((run): BackgroundRunSummary => ({
      runId: run.runId,
      name: lookup.collection(run.capabilityId)?.name ?? run.capabilityId,
      status: run.status,
      collected: run.collected,
      skipped: run.skipped,
      problems: run.problems,
    }));
    const queues = Object.entries(automationState.queues).map(([queueId, queue]): BackgroundQueueSummary => {
      const count = (status: string) => queue.entries.filter((entry) => entry.status === status).length;
      return {
        queueId,
        queued: count('queued'),
        running: count('running'),
        retrying: count('waiting-retry'),
        failed: count('failed'),
        failures: queue.entries.filter((entry) => entry.status === 'failed').map((entry) => ({ key: entry.key, error: entry.lastError ?? 'Failed.' })),
        paused: queue.paused,
        pauseReason: queue.pauseReason,
        pauseMessage: queue.pauseMessage ?? null,
        awaitingResume: queue.awaitingResume,
        goTo: queue.paused && SETUP_PAUSES.has(queue.pauseReason ?? '') ? setupTarget(document as VisualDocument, queueId) : null,
      };
    }).filter((queue) => queue.queued + queue.running + queue.retrying + queue.failed > 0);
    if (runs.length || queues.length) documents.push({ path, runs, queues });
  }
  return {
    workers: scheduler.workers.flatMap(({ workerId, profileId, kind, jobs }): BackgroundActivity['workers'] => {
      const worker = { workerId, profile: profileName(profileId), kind };
      return jobs.length
        ? jobs.map(({ label, identity }) => ({ ...worker, label, needsYou: attentionWorkers.has(workerId), duplicate: twice(identity) }))
        : [{ ...worker, label: null, needsYou: false, duplicate: false }];
    }),
    waitingJobs: scheduler.waitingJobs.map(({ profileId, kind, label, identity }) => ({ profile: profileName(profileId), kind, label, duplicate: twice(identity) })),
    documents,
    events: [...recentEvents].reverse(),
  };
}

/**
 * Whether a document's background work is running, so it can't be saved now: one of its queues is working through its
 * entries (a call is out, or it isn't paused and has entries waiting), or one of its collections is collecting. Each
 * writes the document as it goes. Paused queues are saved with their entries, which wait for Resume when it opens again.
 */
export function backgroundWorkRunning(document: object): boolean {
  const lookup = openedByDocument.get(document)?.lookup;
  if (!lookup) return false;
  const { runs, queues } = lookup.automation.getState();
  return Object.values(queues).some((queue) => queue.entries.some((entry) => entry.status === 'running')
    || (!queue.paused && !queue.awaitingResume && queue.entries.some((entry) => entry.status === 'queued' || entry.status === 'waiting-retry')))
    || runs.some((run) => run.status === 'running');
}

function openDocumentAt(path: string): DocumentAutomation | null {
  for (const [document, file] of documentPaths) if ((file?.path ?? '') === path) return openedByDocument.get(document) ?? null;
  return null;
}

// UI: Background activity, a collection run's "Stop".
export function stopBackgroundRun(path: string, runId: string): void {
  openDocumentAt(path)?.automation.stopCollection(runId);
}

// UI: Background activity, a queue's "Pause" and "Resume", and "Pause all".
export function pauseBackgroundQueue(path: string, queueId: string): void {
  openDocumentAt(path)?.automation.pauseQueue(queueId);
}

export function resumeBackgroundQueue(path: string, queueId: string): void {
  openDocumentAt(path)?.automation.resumeQueue(queueId);
}

export function pauseAllBackgroundQueues(): void {
  for (const { path, queues } of backgroundActivity().documents) for (const { queueId, paused } of queues) if (!paused) pauseBackgroundQueue(path, queueId);
}

// UI: Background activity, a queue's "Stop", and "Stop all", which stops every collection run too.
export function stopBackgroundQueue(path: string, queueId: string): void {
  openDocumentAt(path)?.automation.stopQueue(queueId);
}

// UI: Background activity, a failed entry's "Dismiss": it's let go, as the queue reader's Dismiss does.
export function dismissBackgroundFailure(path: string, queueId: string, key: string): void {
  openDocumentAt(path)?.automation.cancelQueueEntry(queueId, key);
}

/**
 * A file archived: its documents' automation is closed, whether or not a copy of it is still held, so its queues and
 * runs leave Background activity. It isn't a document the user works with now (its scheduled jobs stop too). Its queues
 * are kept, detached, as when its tab closes: what they hold waits for it to be opened again.
 */
export function releaseArchivedWebAutomation(path: string): void {
  for (const [document, file] of [...documentPaths]) {
    if ((file?.path ?? '') !== path) continue;
    openedByDocument.get(document)?.close();
    openedByDocument.delete(document);
    documentPaths.delete(document);
    if (automationKey(file)) runtime?.forgetDocument(automationKey(file));
  }
}

export function stopAllBackgroundWork(): void {
  for (const { path, runs, queues } of backgroundActivity().documents) {
    for (const { runId } of runs) stopBackgroundRun(path, runId);
    for (const queue of queues) if (queue.queued + queue.retrying > 0 || queue.paused || queue.awaitingResume) stopBackgroundQueue(path, queue.queueId);
  }
}
