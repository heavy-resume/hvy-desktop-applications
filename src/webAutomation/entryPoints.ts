import { duePages } from './cadence';
import { recordAuthorization, reviewAuthorization, revokeAuthorization, type AuthorizationReview } from './authorization';
import type { Clock, Random } from './clock';
import {

  CollectionService,
  openListedItem,
  openListedItemByClick,
  testSitePattern,
  type CollectionDefinition,
  type CollectionRunState,
  type ExtractItem,
  type ItemsInProgress,
  type RecordConsumer,
  type SitePatternTestResult,
} from './collection';
import type { SitePatternDefinition } from './sitePatterns';
import type { CollectedRecord } from './records';
import { WebAutomationError } from './errors';
import type { VisualDocument } from '../../../heavy-file-format/src/types';
import { MAX_DOCUMENT_TEXT } from './servedDocuments';
import { exportDocumentSourceMarkdown } from '../../../heavy-file-format/src/document-source-markdown';
import { createEventChannel, type AutomationEvent } from './events';
import type { BrowserHost } from './host';
import { resolveProfile, type BrowserProfile } from './profiles';
import { DEFAULT_QUEUE_CONFIG, DurableQueue, Semaphore, type QueueConfig, type QueueEntry, type QueueResultHandler, type QueueState, type QueueTarget } from './queue';
import { ALWAYS_ONLINE, NetworkGate, type Connectivity } from './network';
import { WorkerScheduler, type SchedulerOptions, type SchedulerState } from './scheduler';
import { SessionService, type SessionState, type SessionStatus } from './session';
import { loadPublishedService, type PublishedService } from './serviceManifests';
import { DEFAULT_COLLECTION_WORKER_LIMITS, type AutomationSettingsStore } from './settings';
import { WEB_API_PLUGIN_ID, WEB_COLLECTION_PLUGIN_ID } from './configs';
import { ApiTransport, capabilityOrigin, WebApiService, type CallOptions, type WebApiCapability, type WebApiResult } from './webApi';
import { ScriptCalls } from './scriptCalls';
import { memoryQueueSpool, type QueueSpool } from './queueSpool';

/** A plugin method the queue can target, resolved through the plugin-to-plugin call interface. */
/** What an on_records handler is told: the records written, or the item whose page a run starts reading. */
export interface RecordsChange {
  keys: string[];
  reading: string | null;
}

export interface PluginCallTarget {
  pluginId: string;
  method: string;
  args: Record<string, unknown>;
}

/** The document's doc.plugins.call: the same scripting methods a script reaches. */
export type PluginCall = (pluginId: string, method: string, args: Record<string, unknown>) => unknown;

/** App-level dependencies: one browser host, scheduler, and session state shared by every open document. */
export interface WebAutomationRuntimeDeps {
  host: BrowserHost;
  clock: Clock;
  random: Random;
  settings: AutomationSettingsStore;
  /** The browser profiles on this machine (Galaxy's profile registry). */
  profiles(): BrowserProfile[];
  /** New idempotency keys for queue entries (crypto.randomUUID in the app). */
  createId(): string;
  scheduler?: Omit<SchedulerOptions, 'host' | 'clock' | 'random' | 'emit' | 'network'>;
  /** Whether the machine has a network (the browser's navigator.onLine); always, without it. */
  connectivity?: Connectivity;
}

/** Document-level dependencies. */
export interface WebAutomationDocumentDeps {
  /**
   * The document's key: what its queues, what its handlers heard, and its service approvals are kept by. Galaxy gives its
   * file reference (webAutomation/app.ts), which a rename or move leaves as it is; empty for a document not saved yet.
   */
  documentPath(): string;
  /** How queues call their target plugin. */
  callPlugin: PluginCall;
  /** Whether a plugin is allowed in this file (the reference implementation's per-file plugin authorization). */
  isPluginAuthorized(pluginId: string): boolean;
  /** The origin of the document's web API block with this capability id, as its block is now. */
  webApiOrigin(capabilityId: string): string | null;
  /** The browser profile the document names for its web plugin instance with this capability id (its own, or the file's). */
  profileName(capabilityId: string): string | null;
  /** The capability id of the web plugin instance whose site a URL is on (a web API's origins, a collection's start pages), if any. */
  linkOwner(url: string): string | null;
  /** A run read these start pages of the collection without a problem, at `at` (ISO): when each was last checked. */
  startPagesChecked(capabilityId: string, startPageIds: string[], at: string): void;
  /** No one is there for the document's runs now (a scheduled job runs it): a page that needs someone is let go. */
  unattended?(): boolean;
  /** A call into the document's scripts ran: what it wrote (its database, its blocks) is a change to the document. */
  scriptRan?(): void;
  /** Where its queues keep the results its scripts collect (`on_drained`): in memory without one. */
  spool?: QueueSpool;
}

/** A collected result, as a script's `on_drained` handler gets it (into galaxy.queue_results): its result as JSON. */
export interface DrainedResult {
  queueId: string;
  key: string;
  status: 'done' | 'failed' | 'cancelled';
  httpStatus: number | null;
  error: string | null;
  /** The context it was enqueued with, as JSON. */
  context: string;
  /** The target's answer, as JSON; null unless done. */
  result: string | null;
}

/** Collected results are processed by their script together, once all its queues are drained. */
interface DrainGroup {
  queueIds: string[];
  /** Resolves whether its script processed them: false keeps them for the next run. */
  process(results: DrainedResult[]): Promise<boolean>;
  running: boolean;
}

export function createWebAutomationRuntime(deps: WebAutomationRuntimeDeps) {
  const events = createEventChannel(deps.clock);
  const emit = events.emit;
  // Offline, nothing goes to a site that isn't local; a site that couldn't be reached is tried again after a while.
  const network = new NetworkGate({ connectivity: deps.connectivity ?? ALWAYS_ONLINE, clock: deps.clock, emit });
  const scheduler = new WorkerScheduler({ ...deps.scheduler, host: deps.host, clock: deps.clock, random: deps.random, emit, network });
  const transport = new ApiTransport({ scheduler, host: deps.host, clock: deps.clock, emit, network, settings: deps.settings });
  const sessions = new SessionService({ host: deps.host, transport, settings: deps.settings, clock: deps.clock, emit });
  // The text a served document contributes to an input is the reference Markdown export, as the Heavy Resume
  // extension sends.
  const documentText = (document: VisualDocument): string => exportDocumentSourceMarkdown(document).slice(0, MAX_DOCUMENT_TEXT);
  const webApi = new WebApiService({
    transport,
    sessions,
    settings: deps.settings,
    createId: deps.createId,
    fetchFile: (url, options) => deps.host.fetchFile(url, options),
    exportDocumentText: documentText,
  });
  const documentQueues = new Map<string, DurableQueue>();
  const queueSlots = new Semaphore(() => (deps.scheduler?.collectionLimits?.() ?? DEFAULT_COLLECTION_WORKER_LIMITS).queueJobs);
  const heardSessions = new Map<string, SessionStatus>();
  // Site setup's Test: runs of a setup not saved yet, for no document, written nowhere, paced as any run is, so what
  // Test reads is what a fetch would. Nobody is asked mid-run: what needs a person is reported.
  const setupTests = new CollectionService({ scheduler, host: deps.host, clock: deps.clock, emit, unattended: true, interactive: false });
  return {
    deps,
    /** Queues by document path and queue ID. They outlive an open document so work already sent can finish. */
    queues: documentQueues,
    /** Queue jobs at once, across them all. */
    queueSlots,
    network,
    /**
     * The account status each document's session handler last heard, by document path, capability, and key. It outlives
     * a mount: coming back to a document's tab mounts it again (a fresh copy, if it was saved), and its scripts register
     * their handlers again, but they have already heard this status, and what they did with it is in the document.
     */
    heardSessions,
    events,
    emit,
    clock: deps.clock,
    scheduler,
    transport,
    sessions,
    webApi,

    // Document close: its tab closed, so opening it again is a fresh start, and its handlers hear the account again.
    forgetDocument(documentPath: string): void {
      for (const key of [...heardSessions.keys()]) if (key.startsWith(`${documentPath}\u0000`)) heardSessions.delete(key);
    },

    // UI: Set up this site, picking an example item: the row's item, opened as a run opens it.
    openListedItem(profileId: string, listUrl: string, link: string): Promise<{ url: string }> {
      return openListedItem({ scheduler, host: deps.host }, profileId, listUrl, link);
    },

    // UI: Set up this site, picking an example item whose opener has no link: the row's opener clicked, as a run would.
    openListedItemByClick(profileId: string, listUrl: string, pattern: SitePatternDefinition, values: Record<string, unknown>): Promise<{ url: string } | null> {
      return openListedItemByClick({ scheduler, host: deps.host, clock: deps.clock }, profileId, listUrl, pattern, values);
    },

    // UI: Set up this site, Test: a fetch of the list page with the setup being made, as Fetch runs it, stopped after
    // `count` items. Their pages are read even when the collection's runs leave them for later (readItemPages off, read
    // then by Visit and read): how the setup reads an item's page is part of what Test checks. Its records are what it
    // would write; nothing is kept.
    async testSetup(profileId: string, definition: CollectionDefinition, listUrl: string, count: number): Promise<SetupTestRun & { records: CollectedRecord[] }> {
      const startPage = { id: 'setup-test', url: listUrl };
      // Each item as the output would keep it: written as its list showed it, then again once its page is read.
      const records = new Map<string, CollectedRecord>();
      const { readItemPages: _readItemPages, ...readsPages } = definition;
      const trial: CollectionDefinition = { ...readsPages, startPages: [startPage], maxItems: count };
      const run = await setupTests.start(trial, profileId, { onRecord: (record) => records.set(record.key ?? record.url, record) }, [startPage]).done;
      return { records: [...records.values()], run };
    },

    // UI: pattern builder and Site patterns manager, "Test on another site".
    testSitePattern(profileId: string, pattern: SitePatternDefinition, url: string): Promise<SitePatternTestResult> {
      return testSitePattern({ scheduler, host: deps.host }, profileId, pattern, url);
    },
  };
}

export type WebAutomationRuntime = ReturnType<typeof createWebAutomationRuntime>;

/** A site setup's Test run: how it ended (a page that needed the user, or couldn't be read, says why). */
export interface SetupTestRun {
  run: CollectionRunState;
}

/** Everything a UI renders. Plain JSON: no functions, no class instances. */
export interface WebAutomationState {
  sessions: SessionState[];
  scheduler: SchedulerState;
  runs: CollectionRunState[];
  queues: Record<string, QueueState>;
}

/**
 * The only functions a UI may call for web automation. Each entry point names
 * the UI that will call it. The scenarios in scenarios.test.ts drive exactly these.
 */
export function createWebAutomation(runtime: WebAutomationRuntime, document: WebAutomationDocumentDeps) {
  const { emit, scheduler, sessions, webApi } = runtime;
  const deps = { ...runtime.deps, ...document };
  const collections = new CollectionService({ scheduler, host: deps.host, clock: deps.clock, emit });
  const queues = new Map<string, DurableQueue>();
  // Every call into the document's scripts (the callbacks they register), paced to stay within heavy-file-format's limits.
  const scriptCalls = new ScriptCalls(deps.clock);
  // What the document's scripts started that hasn't reported back, and when anything last happened in it: a scheduled
  // job's document is idle once neither has changed for a while (docs/job-search/12-scheduled-jobs.md).
  let outstanding = 0;
  let lastActivityAt = deps.clock.now();
  const active = () => {
    lastActivityAt = deps.clock.now();
    noteBusy();
  };
  // Background work: from what the document's work is, not from a quiet spell. A queue with entries still to run or to
  // retry (waiting out a backoff, or for a site to be reachable), a collection run going, a call in flight, or a call into
  // its scripts not yet over. A paused queue, or one waiting for Resume, has nothing coming until the user acts.
  const busyListeners = new Set<(busy: boolean) => void>();
  let busy = false;
  // Calls into its scripts not yet over: waiting their turn, or running.
  let calling = 0;
  const spool = deps.spool ?? memoryQueueSpool();
  // Script handlers that take several queues' results together (on_drained), by their queues.
  const drainGroups = new Map<string, DrainGroup>();
  // A queue's results go to one kind of handler: each as it comes (on_result), or collected (on_drained).
  const resultQueueIds = new Set<string>();
  const drainedQueueIds = new Set<string>();
  // Results its scripts processed, kept in the spool until the document is saved after them (then what they wrote is
  // in the file); `saving`: those a save being written now covers.
  let processed: Array<{ queueId: string; idempotencyKey: string }> = [];
  let saving: Array<{ queueId: string; idempotencyKey: string }> = [];
  function isBusy(): boolean {
    return outstanding > 0
      || calling > 0
      || [...drainGroups.values()].some((group) => group.running)
      || [...queues.values()].some((item) => item.hasWork())
      || collections.getState().some((run) => run.status === 'running');
  }
  function noteBusy(): void {
    const now = isBusy();
    if (now === busy) return;
    busy = now;
    for (const listener of [...busyListeners]) listener(busy);
  }
  // Queues and runs say what they did as events (enqueued, paused, an entry's result handed over, a run ended).
  const stopWatchingEvents = runtime.events.subscribe(() => noteBusy());
  // Script callbacks for sign-in changes, by capability and key. They do not survive the document closing.
  const sessionWatchers = new Map<string, () => void>();
  // Each script handler's handover of the account's current state, by capability and key: run again once the document
  // may use the account (its service approved), since what the handler did before that was refused.
  const sessionHandovers = new Map<string, () => void>();
  // Script handlers told when a collection's output writes records, by capability and key.
  const recordWatchers = new Map<string, (change: RecordsChange) => void>();

  // The plugin must be allowed in this file (the reference implementation's per-file plugin authorization).
  function requirePlugin(pluginId: string, displayName: string): void {
    if (!deps.isPluginAuthorized(pluginId)) {
      throw new WebAutomationError('not_authorized', `Allow ${displayName} in this file before it is used.`);
    }
  }

  // The service approval: what this document does with your account there, tied to its configuration.
  function requireAuthorized(capabilityId: string, parts: Record<string, unknown>, profileId: string): void {
    const review = reviewAuthorization(deps.settings.get().authorizations, deps.documentPath(), capabilityId, parts, profileId);
    if (review.reason !== 'authorized') {
      throw new WebAutomationError('not_authorized', `This document must be authorized before it can use "${capabilityId}" (${review.reason}).`);
    }
  }

  /** The local profile the document's instance uses, as the document names it. Null until the user chooses one. */
  function profileOf(capabilityId: string): BrowserProfile | null {
    return profileNamed(deps.profileName(capabilityId));
  }

  function profileNamed(name: string | null): BrowserProfile | null {
    return resolveProfile(name, deps.profiles());
  }

  function profileFor(capabilityId: string, name: string): string {
    const profile = profileOf(capabilityId);
    if (!profile) throw new WebAutomationError('no_profile', `Choose a browser profile for "${name}".`);
    return profile.id;
  }

  // Each queue that calls a web API, by its capability: allowing that service resumes the queue (resumeAfterAllowed).
  const queueCapabilities = new Map<string, string>();

  /**
   * A queue that calls a web API, paused because its account was signed out, resumes once that account (the site, in
   * the profile this document uses there) is signed in again: the sign-in was the user's answer. Other pauses wait
   * for Resume.
   */
  function resumeAfterSignIn(queueId: string, target: PluginCallTarget): void {
    const capabilityId = target.pluginId === WEB_API_PLUGIN_ID && typeof target.args.capabilityId === 'string' ? target.args.capabilityId : null;
    if (!capabilityId) return;
    queueCapabilities.set(queueId, capabilityId);
    const watcherKey = `queue\0${queueId}`;
    sessionWatchers.get(watcherKey)?.();
    sessionWatchers.set(watcherKey, sessions.onChange((state) => {
      const item = queues.get(queueId);
      const paused = item?.getState();
      if (!item || state.status !== 'signed-in' || !paused?.paused || paused.pauseReason !== 'not_authenticated') return;
      if (state.origin !== deps.webApiOrigin(capabilityId) || state.profileId !== profileOf(capabilityId)?.id) return;
      emit('queue', `${queueId}: signed in again, resuming`);
      item.resume();
    }));
  }

  /**
   * The queues calling a service, paused because the document wasn't allowed to use it, resume once it is: allowing it
   * was the user's answer, as signing in again is (resumeAfterSignIn). A queue the user paused waits for Resume.
   */
  function resumeAfterAllowed(capabilityId: string): void {
    for (const [queueId, queueCapability] of queueCapabilities) {
      const item = queues.get(queueId);
      const paused = item?.getState();
      if (!item || queueCapability !== capabilityId || !paused?.paused || paused.pauseReason !== 'not_authorized') continue;
      emit('queue', `${queueId}: ${capabilityId} allowed, resuming`);
      item.resume();
    }
  }

  /**
   * A group's results, once none of its queues has anything queued, running, or waiting to retry (paused counts as
   * drained, as for being busy): read back from the spool and given to its script in one call. A result missing from
   * the spool (kept on another computer, or cleared) stops it: nothing is processed, and its queues pause saying why.
   */
  async function drain(group: DrainGroup): Promise<void> {
    if (group.running || !group.queueIds.every((queueId) => queue(queueId).isIdle())) return;
    const pending = group.queueIds.flatMap((queueId) => queue(queueId).unhandled().map((entry) => ({ queueId, entry })));
    if (!pending.length) return;
    group.running = true;
    let processedThese = false;
    const process = group.process;
    try {
      const results: DrainedResult[] = [];
      for (const { queueId, entry } of pending) {
        const result = entry.status !== 'done' ? null : entry.spooled ? await spool.get(queueId, entry.idempotencyKey) : JSON.stringify(entry.result ?? null);
        if (entry.status === 'done' && result === null) {
          for (const id of group.queueIds) queue(id).pause('spool', 'A fetched result is missing from this computer\'s temporary storage, so nothing was processed.');
          return;
        }
        const status = entry.status as DrainedResult['status'];
        results.push({ queueId, key: entry.key, status, httpStatus: entry.lastStatus ?? null, error: status === 'done' ? null : entry.lastError ?? (status === 'failed' ? 'Failed.' : null), context: JSON.stringify(entry.context ?? null), result });
      }
      processedThese = await process(results);
      if (processedThese) {
        for (const queueId of group.queueIds) queue(queueId).handled(pending.filter((item) => item.queueId === queueId).map((item) => item.entry.idempotencyKey));
        processed.push(...pending.filter((item) => item.entry.spooled).map((item) => ({ queueId: item.queueId, idempotencyKey: item.entry.idempotencyKey })));
      }
    } finally {
      group.running = false;
      noteBusy();
    }
    // More may have finished while it ran; or its script run was replaced meanwhile (the load script ran again, as the
    // last round's commit makes it), and the handler registered since gets them.
    if (processedThese || group.process !== process) void drain(group);
  }

  function drainAll(): void {
    for (const group of drainGroups.values()) void drain(group);
  }

  function queue(queueId: string): DurableQueue {
    const existing = queues.get(queueId);
    if (!existing) throw new WebAutomationError('invalid_request', `Queue "${queueId}" is not open.`);
    return existing;
  }

  return {
    // UI: every renderer (web-api, collection, and queue blocks; Background activity) reads this.
    getState(): WebAutomationState {
      return {
        sessions: sessions.getState(),
        scheduler: scheduler.getState(),
        runs: collections.getState(),
        queues: Object.fromEntries([...queues].map(([id, item]) => [id, item.getState()])),
      };
    },

    // UI: web plugin readers, the profile an instance uses ("Signed in · Personal"), or none yet.
    profileOf,
    // UI: the profile a reader's block names, read from the block itself.
    profileNamed,

    // UI: the browser profile dialog, once the choice is saved in the document: for the file ("this file") or for a web
    // profile context ("a web profile context"). Every web reader redraws in it (they redraw on events), and the log
    // records it.
    profileChosen(name: string, scope: string): void {
      emit('document', `${scope} uses browser profile ${name}`);
    },

    // UI: "Sign in" modal for a galaxy.web-api block: what the document does with your account, and what changed.
    reviewWebApi(capability: WebApiCapability, profileId = profileFor(capability.capabilityId, capability.name)): AuthorizationReview {
      return webApi.review(deps.documentPath(), capability, profileId);
    },

    // UI: "Web API - Allow [service]…" modal, "Allow", for a galaxy.web-api block; signing in follows if the profile is not signed in.
    authorizeWebApi(capability: WebApiCapability): void {
      const profileId = profileFor(capability.capabilityId, capability.name);
      deps.settings.update((settings) => ({
        ...settings,
        authorizations: recordAuthorization(settings.authorizations, deps.documentPath(), capability.capabilityId, webApi.authorizationParts(capability), profileId, deps.clock.now(), capability.name),
      }));
      for (const [key, handOver] of sessionHandovers) if (key.startsWith(`${capability.capabilityId}\0`)) handOver();
      resumeAfterAllowed(capability.capabilityId);
    },

    // UI: app settings, "Web services for this file", unchecking a service and saving. The next use asks again.
    revokeWebApi(capability: WebApiCapability): void {
      deps.settings.update((settings) => ({
        ...settings,
        authorizations: revokeAuthorization(settings.authorizations, deps.documentPath(), capability.capabilityId),
      }));
    },

    // UI: galaxy.web-api reader, account status on first use.
    async probeSession(capability: WebApiCapability): Promise<SessionState> {
      requirePlugin(WEB_API_PLUGIN_ID, 'Web API');
      const profileId = profileFor(capability.capabilityId, capability.name);
      requireAuthorized(capability.capabilityId, webApi.authorizationParts(capability), profileId);
      return sessions.probe(capability, profileId);
    },

    // UI: galaxy.web-api reader, "Sign in" button.
    async beginSignIn(capability: WebApiCapability): Promise<void> {
      requirePlugin(WEB_API_PLUGIN_ID, 'Web API');
      const profileId = profileFor(capability.capabilityId, capability.name);
      requireAuthorized(capability.capabilityId, webApi.authorizationParts(capability), profileId);
      await sessions.beginSignIn(capability, profileId);
    },

    // UI: scripting doc.plugins.call("galaxy.web-api", "on_session", { key, handler }), registered by a form's initial
    // script, such as a resume list that fills in once you sign in. The same key replaces an earlier handler. A known
    // state is handed over at once: the script may register after the account check that signed it in. A state the
    // document's handler already heard is not handed over again when the document is mounted again (see heardSessions);
    // an unsaved document has no path to remember it by, so it always hears it.
    onSessionChange(capability: WebApiCapability, key: string, handler: (state: SessionState) => void): void {
      const watcherKey = `${capability.capabilityId}\0${key}`;
      const boundProfile = () => profileOf(capability.capabilityId)?.id;
      const heardKey = () => (deps.documentPath() ? `${deps.documentPath()}\0${watcherKey}` : null);
      const tell = (state: SessionState) => {
        const heard = heardKey();
        if (heard) runtime.heardSessions.set(heard, state.status);
        handler(state);
      };
      sessionWatchers.get(watcherKey)?.();
      sessionWatchers.set(watcherKey, sessions.onChange((state) => {
        if (state.origin === capabilityOrigin(capability) && state.profileId === boundProfile()) tell(state);
      }));
      const handOver = (again: boolean) => {
        const profileId = boundProfile();
        const current = profileId ? sessions.stateFor(capability, profileId) : null;
        const heard = heardKey();
        if (current && current.status !== 'unknown' && (again || !heard || runtime.heardSessions.get(heard) !== current.status)) tell(current);
      };
      // Approving the service hands it over again: what the handler did before that was refused.
      sessionHandovers.set(watcherKey, () => handOver(true));
      handOver(false);
    },

    // UI: scripting doc.plugins.call("galaxy.web-collection", "on_records", { capabilityId, key, handler }), registered by
    // the document's load script: told the keys of the records a collection's output wrote, as it writes them, so the
    // script reads what changed when it changed; and the key of each item whose page a run starts reading. The same key
    // replaces an earlier handler.
    onRecordsWritten(capabilityId: string, key: string, handler: (change: RecordsChange) => void): void {
      recordWatchers.set(`${capabilityId}\0${key}`, handler);
    },

    // A collection block's output wrote records (documentAutomation's sink).
    recordsWritten(capabilityId: string, keys: string[]): void {
      active();
      for (const [watcherKey, handler] of recordWatchers) if (watcherKey.startsWith(`${capabilityId}\0`)) handler({ keys, reading: null });
    },

    // UI: scripting doc.plugins.call("galaxy.web-collection", "in_progress", { capabilityId }): the items the collection's
    // runs are reading on their own pages now, by key; what a document shows as queued or being read follows it.
    itemsInProgress(capabilityId: string): ItemsInProgress {
      return collections.inProgress(capabilityId);
    },

    // A collection block's run starts reading an item's page (`extract`), its record written after.
    itemReading(capabilityId: string, key: string): void {
      for (const [watcherKey, handler] of recordWatchers) if (watcherKey.startsWith(`${capabilityId}\0`)) handler({ keys: [], reading: key });
    },

    // UI: galaxy.web-api reader, "Sign out" button.
    async signOut(capability: WebApiCapability): Promise<void> {
      await sessions.signOut(capability, profileFor(capability.capabilityId, capability.name));
    },

    // UI: galaxy.web-api reader, endpoint form "Run"; scripting doc.plugins.call("galaxy.web-api", "call", …).
    callEndpoint(capability: WebApiCapability, endpointId: string, input: Record<string, unknown>, options: CallOptions = {}): Promise<WebApiResult> {
      requirePlugin(WEB_API_PLUGIN_ID, 'Web API');
      return webApi.call(deps.documentPath(), capability, profileFor(capability.capabilityId, capability.name), endpointId, input, options);
    },

    // Scripting galaxy.similarity rank: a query from a document the site serves (a resume's sections). Galaxy reads it;
    // the script never sees it.
    openServedDocument(capability: WebApiCapability, endpointId: string, documentId: string): Promise<VisualDocument> {
      requirePlugin(WEB_API_PLUGIN_ID, 'Web API');
      return webApi.openDocument(deps.documentPath(), capability, profileFor(capability.capabilityId, capability.name), endpointId, documentId);
    },

    // UI: galaxy.web-collection reader, "Collect"; scripting collect({ … }). Records go to the consumer (usually a record sink).
    // `due`: of those pages, only the ones due (`cadence.ts`), the most overdue first, as many as a run takes.
    startCollection(definition: CollectionDefinition, consumer: RecordConsumer, onlyStartUrls?: string[], options: { due?: boolean } = {}): { runId: string; done: Promise<CollectionRunState> } {
      const profileId = profileFor(definition.capabilityId, definition.name);
      requirePlugin(WEB_COLLECTION_PLUGIN_ID, 'Web Collection');
      // Collecting everything skips the start pages left out of it; naming a start page collects it either way.
      const chosen = onlyStartUrls ? definition.startPages.filter((page) => onlyStartUrls.includes(page.url)) : definition.startPages.filter((page) => !page.disabled);
      const startPages = options.due ? duePages(definition, chosen, deps.clock.now()) : chosen;
      if (onlyStartUrls?.some((url) => !definition.startPages.some((page) => page.url === url))) {
        throw new WebAutomationError('invalid_request', "Only the block's own start pages can be collected.");
      }
      const run = collections.start(definition, profileId, consumer, startPages, { unattended: deps.unattended?.() === true });
      // Each page read without a problem was checked now, however the run ended (stopped, its other pages failing).
      void run.done.then((state) => {
        const checked = Object.entries(state.startPages).filter(([id, progress]) => progress.status === 'done' && !state.startPageProblems[id]).map(([id]) => id);
        if (checked.length) deps.startPagesChecked(definition.capabilityId, checked, new Date(deps.clock.now()).toISOString());
      });
      return run;
    },

    // UI: galaxy.web-collection reader, a run's pages with problems, Retry; scripting extract({ url }) or extract({ items }):
    // items read on their own pages, keeping what their lists showed.
    extractItems(definition: CollectionDefinition, items: ExtractItem[], consumer: RecordConsumer): { runId: string; done: Promise<CollectionRunState> } {
      const profileId = profileFor(definition.capabilityId, definition.name);
      requirePlugin(WEB_COLLECTION_PLUGIN_ID, 'Web Collection');
      return collections.extract(definition, profileId, items, consumer, { unattended: deps.unattended?.() === true });
    },

    // UI: a link clicked in the document. One to a site a web plugin instance here uses (a report, a job posting) opens in
    // Galaxy's browser window, in that instance's profile, signed in as the user is there. False for any other link, or
    // before the instance has a profile: it opens in the default browser.
    openLink(url: string): boolean {
      const owner = deps.linkOwner(url);
      const profile = owner ? profileOf(owner) : null;
      if (!profile) return false;
      emit('user', `opens ${new URL(url).host} in the browser window`, { profileId: profile.id });
      void deps.host.openUserWindow(profile.id, url);
      return true;
    },

    // Document open: each web API block that uses a service's published file has it fetched. UI: "Try again" after a
    // failed fetch (`reload`), and the inline editor asking whether the page's service publishes one. Readers redraw
    // when it arrives.
    async fetchPublishedService(origin: string, reload = false): Promise<PublishedService> {
      const loaded = await loadPublishedService(origin, (url, limits) => deps.host.fetchFile(url, limits), reload);
      emit('document', loaded.status === 'failed' ? `couldn’t read ${new URL(origin).host}’s published file: ${loaded.error}` : `read ${new URL(origin).host}’s published file`);
      return loaded;
    },

    // UI: Needs attention item, "Show".
    showAttention(runId: string): Promise<void> {
      return collections.show(runId);
    },

    // UI: Needs attention item, "Open page".
    openAttentionPage(runId: string): Promise<void> {
      return collections.openPage(runId);
    },

    // UI: Needs attention notice, "Retry".
    resumeAttention(runId: string): void {
      collections.resume(runId);
    },

    // UI: Needs attention notice, "Skip", and "Add as example" (while its site is set up): the page is let go, reported as
    // a problem, and the run carries on.
    skipAttention(runId: string): void {
      collections.skip(runId);
    },

    // UI: galaxy.web-collection reader and Background activity, "Stop".
    stopCollection(runId: string): void {
      collections.stop(runId);
    },

    // Document load: openDocumentAutomation opens each queue block, from the state saved in it. A queue still in
    // memory from an earlier open of this file is reattached with that state, and the block's settings now: what it did
    // since for the saved entries stays (a call that finished while the file was closed), and entries never saved go
    // with the unsaved changes.
    // `settings`: the queue's settings as its block has them now, read as they're used (an edit applies at once).
    openQueue(queueId: string, target: PluginCallTarget, config: QueueConfig = DEFAULT_QUEUE_CONFIG, saved: QueueState | null = null, settings: (() => QueueConfig) | null = null): void {
      // A Web API call that can't reach its site comes back unreachable at once: the queue waits for the site, without
      // holding a queue-job slot.
      const unreachableNow = target.pluginId === WEB_API_PLUGIN_ID ? { wait: false } : {};
      const call: QueueTarget = async (input, { idempotencyKey }) => deps.callPlugin(target.pluginId, target.method, { ...target.args, input, idempotencyKey, ...unreachableNow });
      const registryKey = `${deps.documentPath()}\u0000${queueId}`;
      const keep = (idempotencyKey: string, result: unknown) => spool.put(queueId, idempotencyKey, JSON.stringify(result ?? null));
      const existing = runtime.queues.get(registryKey);
      if (existing) {
        existing.reopen(saved, config);
        existing.attach(call, keep, settings);
        existing.onHandedOver(noteBusy);
        queues.set(queueId, existing);
        resumeAfterSignIn(queueId, target);
        return;
      }
      const item = new DurableQueue({
        id: queueId,
        config,
        clock: deps.clock,
        random: deps.random,
        emit,
        createId: deps.createId,
        target: call,
        slots: runtime.queueSlots,
        network: runtime.network,
        spool: keep,
        ...(settings ? { settings } : {}),
      });
      if (saved) item.restore(saved);
      item.onHandedOver(noteBusy);
      runtime.queues.set(registryKey, item);
      queues.set(queueId, item);
      resumeAfterSignIn(queueId, target);
    },

    // Document save: what the queue block keeps (DocumentAutomation.saveQueues writes it before serializing).
    savedQueueState(queueId: string): QueueState {
      saving = [...processed];
      return queue(queueId).savedState();
    },

    // Document saved (DocumentAutomation.saved): the results processed before it are in the file now, as what their
    // script wrote, so the spool lets them go.
    queuesSaved(): void {
      const covered = new Set(saving.map((item) => `${item.queueId}\u0000${item.idempotencyKey}`));
      processed = processed.filter((item) => !covered.has(`${item.queueId}\u0000${item.idempotencyKey}`));
      const done = saving;
      saving = [];
      if (done.length) void spool.remove(done);
    },

    // UI: scripting doc.plugins.call(queue, "enqueue", …), called from an item's Evaluate form.
    enqueue(queueId: string, key: string, input: unknown, options: { delayMs?: number; context?: unknown; label?: string } = {}): { added: boolean } {
      return queue(queueId).enqueue(key, input, options);
    },

    // UI: scripting doc.plugins.call(queue, "on_result", { handler }), registered by the document load script.
    onQueueResult(queueId: string, handler: QueueResultHandler): void {
      if (drainedQueueIds.has(queueId)) throw new WebAutomationError('invalid_request', `Queue "${queueId}" already has an on_drained handler; a queue takes on_result or on_drained, not both.`);
      resultQueueIds.add(queueId);
      queue(queueId).onResult(handler);
    },

    // UI: scripting doc.plugins.call(queue, "on_drained", { queueIds, handler }), registered by the document's load script:
    // these queues' results are kept (the spool) as they finish, and processed together once all of them are drained.
    onQueuesDrained(queueIds: string[], process: (results: DrainedResult[]) => Promise<boolean>): void {
      const taken = queueIds.find((queueId) => resultQueueIds.has(queueId));
      if (taken) throw new WebAutomationError('invalid_request', `Queue "${taken}" already has an on_result handler; a queue takes on_result or on_drained, not both.`);
      for (const queueId of queueIds) drainedQueueIds.add(queueId);
      const groupKey = [...queueIds].sort().join('\u0000');
      const group = drainGroups.get(groupKey);
      // Registered again (its load script ran again): the same group, so a run still going isn't doubled.
      if (group) group.process = process;
      else drainGroups.set(groupKey, { queueIds: [...queueIds], process, running: false });
      for (const queueId of queueIds) queue(queueId).collect(drainAll);
    },

    // UI: scripting doc.plugins.call(queue, "on_start", { handler }), registered by the document's load script: told as
    // each entry's call starts.
    onQueueStart(queueId: string, handler: (started: { key: string; context: unknown }) => void): void {
      queue(queueId).onStart(handler);
    },

    // UI: queue reader, "Resume" (also after reopening a document with waiting entries).
    resumeQueue(queueId: string): void {
      queue(queueId).resume();
    },

    // UI: queue reader, "Pause".
    pauseQueue(queueId: string): void {
      queue(queueId).pause();
    },

    // UI: queue reader and Background activity, "Stop" (and "Stop all"): what waits is cancelled.
    stopQueue(queueId: string): void {
      queue(queueId).stop();
    },

    // UI: queue reader, failed entry "Retry".
    retryQueueEntry(queueId: string, key: string): void {
      queue(queueId).retry(key);
    },

    // UI: queue reader, entry "Run next" ("Run now" while the queue is paused).
    runQueueEntryNext(queueId: string, key: string): void {
      queue(queueId).runNext(key);
    },

    // UI: queue reader, entry "Cancel".
    cancelQueueEntry(queueId: string, key: string): void {
      queue(queueId).cancel(key);
    },

    // UI: queue reader, entry list.
    listQueue(queueId: string): QueueEntry[] {
      return queue(queueId).list();
    },

    // Document close: DocumentAutomation.close. Calls already sent finish and their results wait for the next open.
    /**
     * Calls into one of the document's scripts: a callback it registered with a plugin. In order with the others, once
     * heavy-file-format's limits allow (ScriptCalls). Resolves whether it ran: false if the document closed first.
     */
    callScript(run: () => void): Promise<boolean> {
      calling += 1;
      active();
      return scriptCalls.call(run).then((ran) => {
        if (ran) deps.scriptRan?.();
        return ran;
      }).finally(() => {
        calling -= 1;
        active();
      });
    },

    /** Holds the calls into the document's scripts until let go (a checkpoint writing it): see ScriptCalls.hold. */
    holdScriptCalls(): () => void {
      return scriptCalls.hold();
    },

    /** Work a script of the document started through a plugin (a fetch, a page read, a call): counted until it ends. */
    async tracked<T>(work: () => Promise<T>): Promise<T> {
      outstanding += 1;
      active();
      try {
        return await work();
      } finally {
        outstanding -= 1;
        active();
      }
    },

    /** Scheduled jobs: what is still to come in the document (work and calls waiting), and when anything last happened. */
    activity(): { outstanding: number; lastActivityAt: number } {
      return { outstanding: outstanding + scriptCalls.pending(), lastActivityAt };
    },

    /** Whether the document has background work: see isBusy. */
    isBusy,

    /** Told each time the document's background work starts or ends (Galaxy turns its undo off while it has some). */
    onBusyChange(listener: (busy: boolean) => void): () => void {
      busyListeners.add(listener);
      return () => busyListeners.delete(listener);
    },

    /** Calls into the document's scripts waiting their turn. */
    scriptCallsPending(): number {
      return scriptCalls.pending();
    },

    closeDocument(): void {
      scriptCalls.close();
      for (const run of collections.getState()) collections.stop(run.runId);
      for (const item of queues.values()) item.detach();
      stopWatchingEvents();
      busyListeners.clear();
      for (const stop of sessionWatchers.values()) stop();
      sessionWatchers.clear();
      sessionHandovers.clear();
      recordWatchers.clear();
    },

    isQueueIdle(queueId: string): boolean {
      return queue(queueId).isIdle();
    },
  };
}

export type WebAutomation = ReturnType<typeof createWebAutomation>;
export type { AutomationEvent };
