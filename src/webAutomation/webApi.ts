import { reviewAuthorization, type AuthorizationReview } from './authorization';
import type { Clock } from './clock';
import { documentInputLinks, documentTextInputs, endpointTimeoutMs, onlyInput, readJsonPointer, resolveEndpointRequest, type ApiEndpointDefinition } from './endpoints';
import { readServedDocument, type ServedDocumentDefinition } from './servedDocuments';
import type { ScriptingSessionState } from '../../../heavy-file-format/src/plugins/scripting/scripting-session';
import type { VisualDocument } from '../../../heavy-file-format/src/types';
import { isUnreachable, WebAutomationError, type ResponseAction } from './errors';
import type { AutomationEmit } from './events';
import type { BrowserHost, HostResponse, PageLocation } from './host';
import type { NetworkGate } from './network';
import type { WorkerScheduler } from './scheduler';
import type { SessionService } from './session';
import type { AutomationSettingsStore } from './settings';

export const DEFAULT_SIGNED_OUT_STATUSES = [401];

export interface SessionDefinition {
  loginUrl: string;
  /** Exact origin + path that signals the site's login finished. Only a successful probe counts. */
  completeUrl: string;
  probe: {
    endpointId: string;
    signedOutStatuses?: number[];
  };
  logoutEndpointId?: string;
  loginAllowedOrigins?: string[];
}

/** The document snapshot stored in a galaxy.web-api block. Contains no profile, cookie, or account data. */
export interface WebApiCapability {
  capabilityId: string;
  name: string;
  pageUrl: string;
  /**
   * Page the API worker parks on. Unset, Galaxy finds a page of the site with no scripts of its own (ApiTransport.arrive),
   * or else uses pageUrl. Set it for a site whose calls need one of its own pages (a token read from one): then every
   * call is made from the site's own pages, those to its other call origins from their root page, as named.
   */
  apiPageUrl?: string;
  session?: SessionDefinition;
  endpoints: ApiEndpointDefinition[];
  /** Origins a served document may be read from (for example, a storage bucket), besides the page's own. */
  readOrigins?: string[];
  /**
   * Other origins the block's endpoints are called on (an endpoint's `origin`), in the profile, as the page's are: with
   * the profile's cookies, unlike reads. For a service spread over sites, such as one whose cookie comes from another.
   */
  callOrigins?: string[];
  /** What to do about particular responses, the first that matches: see ResponseRule. */
  responses?: ResponseRule[];
  /**
   * Built from what the service publishes about itself (serviceManifests.ts): the permissions this document was
   * granted, in the service's words. Its endpoints are the ones those permissions grant, and the sign-in's.
   */
  published?: { permissions: PublishedPermission[] };
}

/**
 * A response the service gives that calls for something particular, such as one saying the user ran out of quota:
 * any of its statuses, with the body's values at these JSON pointers ("/code": "quota_exceeded"), if any. Its action
 * (ResponseAction) is the call's error's, and its message, the text at `message` in the body, when it has one.
 * Responses no rule matches are handled as before: an error status fails, and a queue retries the statuses it retries.
 */
export interface ResponseRule {
  status: number[];
  body?: Record<string, string | number | boolean | null>;
  action: ResponseAction;
  message?: string;
}

/** The first of the service's response rules this response matches, if any. */
export function matchingResponseRule(capability: WebApiCapability, response: { status: number; body: unknown }): ResponseRule | null {
  return capability.responses?.find((rule) => rule.status.includes(response.status)
    && Object.entries(rule.body ?? {}).every(([pointer, value]) => readJsonPointer(response.body, pointer) === value)) ?? null;
}

/** A permission a service publishes: what it lets a document do, in the service's words. */
export interface PublishedPermission {
  id: string;
  description: string;
  /** One of its endpoints is not a GET: it can change data on the site as the user. */
  changesData: boolean;
}

/** A stable key for the call (a queue entry's), sent in the endpoint's idempotency header. */
export interface CallOptions {
  idempotencyKey?: string;
  /** Someone is waiting on the answer (an account check): it goes ahead of queued background calls. */
  interactive?: boolean;
  /**
   * Offline, or the site couldn't be reached: wait for it and try again (the default, but not for someone waiting on
   * the answer), or fail as unreachable now (false, as a queue's calls do: the queue waits, and keeps its slot free).
   */
  wait?: boolean;
  /** The calling document's session (its scripts' `session.state`), which keeps the documents its document-text inputs send. */
  session?: ScriptingSessionState;
}

/**
 * Where a session keeps a served document's text and revision, as `{ text, revision }`: the web API block, the
 * endpoint serving it, and the document's ID there. Prefixed apart from the keys the document's scripts choose.
 */
export function servedDocumentSessionKey(capabilityId: string, endpointId: string, documentId: string): string {
  return `galaxy-document:${[capabilityId, endpointId, documentId].map(encodeURIComponent).join('/')}`;
}

interface ServedDocumentText {
  text: string;
  revision: string | null;
}

function keptDocumentText(session: ScriptingSessionState | undefined, key: string): ServedDocumentText | null {
  const kept = session?.get(key);
  if (!kept || typeof kept !== 'object' || Array.isArray(kept) || typeof kept.text !== 'string') return null;
  return { text: kept.text, revision: typeof kept.revision === 'string' ? kept.revision : null };
}


export interface WebApiResult {
  status: number;
  body: unknown;
}

/**
 * What the user approves for a service, by category so a review names what
 * changed. Which document's text is sent is part of `endpoints`: each
 * document-text input declares the endpoint that serves it.
 */
export function webApiAuthorizationParts(capability: WebApiCapability): Record<string, unknown> {
  // A published service owns what its permissions do: the user approves the service, the permissions asked for, and
  // the sites files are read from. Its endpoints may change within a permission without asking again.
  if (capability.published) {
    return {
      service: capabilityOrigin(capability),
      permissions: capability.published.permissions.map((permission) => permission.id).sort(),
      reads: [...(capability.readOrigins ?? [])].sort(),
    };
  }
  return {
    page: { pageUrl: capability.pageUrl, apiPageUrl: capability.apiPageUrl ?? null },
    session: capability.session ?? null,
    endpoints: capability.endpoints
      // Headers only when it has some, so an endpoint without them is approved as before.
      .map((endpoint) => ({ id: endpoint.id, method: endpoint.method, ...(endpoint.origin ? { origin: endpoint.origin } : {}), path: endpoint.path, inputSchema: endpoint.inputSchema, idempotency: endpoint.idempotency ?? null, servesDocument: endpoint.servesDocument ?? null, ...(endpoint.headers ? { headers: endpoint.headers } : {}) }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    reads: [...(capability.readOrigins ?? [])].sort(),
    ...calledOrigins(capability),
  };
}

/** The call origins, for approval: only when there are any, so a block without them is approved as it was. */
function calledOrigins(capability: WebApiCapability): { calls?: string[] } {
  return capability.callOrigins?.length ? { calls: [...capability.callOrigins].sort() } : {};
}

export function capabilityOrigin(capability: WebApiCapability): string {
  return new URL(capability.pageUrl).origin;
}

export function findEndpoint(capability: WebApiCapability, endpointId: string): ApiEndpointDefinition {
  const endpoint = capability.endpoints.find((candidate) => candidate.id === endpointId);
  if (!endpoint) throw new WebAutomationError('invalid_request', `"${capability.name}" has no endpoint "${endpointId}".`);
  return endpoint;
}

/**
 * The statuses that mean the user is signed out: only a service with a sign-in has one. Without it a 401 is an ordinary
 * error, such as a token the service wants refreshed (Yahoo's crumb), not a sign-in to wait on.
 */
export function signedOutStatuses(capability: WebApiCapability): number[] {
  if (!capability.session) return [];
  return capability.session.probe.signedOutStatuses ?? DEFAULT_SIGNED_OUT_STATUSES;
}

/**
 * The pages tried first for a site's API calls, on its origin: ones nearly every site serves without scripts of its own,
 * so nothing on them navigates the page away mid-call (an app reloading itself, or sending the page to sign in).
 */
const QUIET_PAGE_PATHS = ['/favicon.ico', '/robots.txt'];
/** A page with no scripts of its own: a text file, or an image. A missing file's 404 page, or an app answering every path, is HTML. */
const QUIET_CONTENT_TYPE = /^(text\/plain|image\/)/i;

/** Runs one endpoint request in the profile's API worker. Does not check authorization. */
export class ApiTransport {
  /** Each API worker's way to its page: calls sharing the worker wait for the one load there, rather than each loading it. */
  private readonly arrivals = new Map<string, { origin: string; arrived: Promise<unknown>; url?: string }>();

  constructor(private readonly deps: { scheduler: WorkerScheduler; host: BrowserHost; clock: Clock; emit: AutomationEmit; network: NetworkGate; settings: AutomationSettingsStore }) {}

  call(capability: WebApiCapability, profileId: string, endpoint: ApiEndpointDefinition, input: Record<string, unknown>, options: CallOptions = {}): Promise<HostResponse> {
    // An endpoint on one of the block's call origins is called from that origin's root page, as the rest from the API page.
    const pageUrl = endpoint.origin ? `${endpoint.origin}/` : capability.apiPageUrl ?? capability.pageUrl;
    // A capability naming its API page is called from the pages it names, on every origin; otherwise a quiet page of
    // each site is found first.
    const findsPage = !capability.apiPageUrl;
    const request = resolveEndpointRequest(pageUrl, endpoint, input, options);
    const origin = new URL(pageUrl).origin;
    // The call itself, so the same call made twice is told from two calls of one endpoint.
    const identity = `${capability.name}: ${endpoint.name}\0${request.method} ${request.url}\0${typeof request.body === 'string' ? request.body : JSON.stringify(request.body ?? null)}`;
    // Waits at the gate before it takes a worker; a load or request that never reached the site is made again.
    return this.deps.network.reach(pageUrl, () => this.send(capability, profileId, endpoint, pageUrl, findsPage, request, origin, identity, options), { wait: options.wait ?? !options.interactive });
  }

  /**
   * Loads the page the site's calls are made from: the one it was last found to be (WebApiPages), or else the first quiet
   * page of QUIET_PAGE_PATHS it serves, each checked as it loads (still on the site, and no HTML); a remembered one that
   * no longer is quiet is forgotten, and the others tried. With none, `pageUrl`, whose own icon, if it names one on the
   * site, is tried first next time.
   */
  private async arrive(workerId: string, origin: string, pageUrl: string, findsPage: boolean): Promise<PageLocation> {
    if (!findsPage) return this.deps.host.navigate(workerId, pageUrl);
    const remembered = this.deps.settings.get().apiPages[origin];
    if (remembered && !remembered.quiet) return this.deps.host.navigate(workerId, remembered.url);
    const tried = [...new Set([...(remembered ? [remembered.url] : []), ...QUIET_PAGE_PATHS.map((path) => `${origin}${path}`)])];
    for (const url of tried) {
      try {
        const location = await this.deps.host.navigate(workerId, url);
        const page = await this.deps.host.pageInfo(workerId);
        if (new URL(page.url).origin === origin && QUIET_CONTENT_TYPE.test(page.contentType)) {
          this.remember(origin, { url, quiet: true });
          return location;
        }
      } catch (error) {
        // A site that can't be reached has no other page to try (the gate tries it again later); a file that fails to
        // load, as an empty 404 does in some browsers, is passed over.
        if (isUnreachable(error)) throw error;
      }
    }
    const location = await this.deps.host.navigate(workerId, pageUrl);
    const { icon } = await this.deps.host.pageInfo(workerId);
    const untried = icon && new URL(icon).origin === origin && !tried.includes(icon) ? icon : null;
    this.remember(origin, untried ? { url: untried, quiet: true } : { url: pageUrl, quiet: false });
    return location;
  }

  private remember(origin: string, page: { url: string; quiet: boolean }): void {
    const known = this.deps.settings.get().apiPages[origin];
    if (known?.url === page.url && known.quiet === page.quiet) return;
    this.deps.emit('api', `${origin} calls from ${page.url}`);
    this.deps.settings.update((settings) => ({ ...settings, apiPages: { ...settings.apiPages, [origin]: page } }));
  }

  private send(capability: WebApiCapability, profileId: string, endpoint: ApiEndpointDefinition, pageUrl: string, findsPage: boolean, request: ReturnType<typeof resolveEndpointRequest>, origin: string, identity: string, options: CallOptions): Promise<HostResponse> {
    return this.deps.scheduler.run({ profileId, kind: 'api', origin, label: `${capability.name}: ${endpoint.name}`, identity, interactive: options.interactive }, async (lease) => {
      // Loaded again when the worker is elsewhere: on another site's page, or sent off this one (to sign in).
      let arrival = this.arrivals.get(lease.workerId);
      if (!arrival || arrival.origin !== origin || (arrival.url !== undefined && new URL(arrival.url).origin !== origin)) {
        const next: { origin: string; arrived: Promise<unknown>; url?: string } = { origin, arrived: Promise.resolve() };
        next.arrived = this.arrive(lease.workerId, origin, pageUrl, findsPage).then((location) => {
          next.url = location.url;
        }, (error: unknown) => {
          // A load that failed is tried again by the next call.
          if (this.arrivals.get(lease.workerId) === next) this.arrivals.delete(lease.workerId);
          throw error;
        });
        arrival = next;
        this.arrivals.set(lease.workerId, arrival);
      }
      await arrival.arrived;
      this.deps.emit('api', `${request.method} ${new URL(request.url).pathname}`, { workerId: lease.workerId });
      const controller = new AbortController();
      const timeoutMs = endpointTimeoutMs(endpoint);
      const timeout = this.deps.clock.sleep(timeoutMs, controller.signal).then(() => {
        throw new WebAutomationError('http_error', `"${endpoint.name}" timed out after ${timeoutMs / 1000}s.`, 0);
      });
      try {
        const response = await Promise.race([this.deps.host.request(lease.workerId, request), timeout]);
        this.deps.emit('api', `→ ${response.status}`, { workerId: lease.workerId });
        return response;
      } finally {
        controller.abort();
        timeout.catch(() => undefined);
      }
    });
  }

}

export class WebApiService {
  constructor(private readonly deps: {
    transport: ApiTransport;
    sessions: SessionService;
    settings: AutomationSettingsStore;
    createId(): string;
    /** Reads a served document's file (host.fetchFile). */
    fetchFile(url: string, options: { maxBytes: number }): Promise<Uint8Array>;
    /** The text a document contributes to an input: the reference Markdown export. */
    exportDocumentText(document: VisualDocument): string;
  }) {}

  authorizationParts(capability: WebApiCapability): Record<string, unknown> {
    return webApiAuthorizationParts(capability);
  }

  /** Whether the document may use the site in this profile (the document's, as it names it). */
  review(documentPath: string, capability: WebApiCapability, profileId: string): AuthorizationReview {
    return reviewAuthorization(
      this.deps.settings.get().authorizations,
      documentPath,
      capability.capabilityId,
      this.authorizationParts(capability),
      profileId,
    );
  }

  /**
   * Fills document-text inputs the caller did not supply. Each declares the
   * endpoint that serves its document (`x-hvy-document-endpoint`), the input
   * holding the document's ID, and the input its revision fills. The text and
   * its revision always come from the same response: the copy the calling
   * document's session keeps, or the document opened when the call runs.
   */
  private async withDocumentInputs(
    capability: WebApiCapability,
    profileId: string,
    endpoint: ApiEndpointDefinition,
    input: Record<string, unknown>,
    session?: ScriptingSessionState,
  ): Promise<{ filled: Record<string, unknown>; fetched: Array<{ key: string; value: ServedDocumentText }> }> {
    const filled = { ...input };
    const fetched: Array<{ key: string; value: ServedDocumentText }> = [];
    for (const name of documentTextInputs(endpoint)) {
      if (filled[name] !== undefined) continue;
      const { endpointId, idInput, revisionInput } = documentInputLinks(endpoint, name);
      const documentId = idInput ? filled[idInput] : undefined;
      if (!endpointId || documentId === undefined || documentId === '') {
        throw new WebAutomationError('invalid_request', `"${name}" needs a document ID in "${idInput ?? '(none declared)'}".`);
      }
      // The document's text as the calling document's session keeps it; else fetched, and kept once the call is accepted.
      const key = servedDocumentSessionKey(capability.capabilityId, endpointId, String(documentId));
      let value = keptDocumentText(session, key);
      if (!value) {
        const served = await this.openServedDocument(capability, profileId, endpointId, documentId);
        value = { text: this.deps.exportDocumentText(served.document), revision: served.revision };
        fetched.push({ key, value });
      }
      filled[name] = value.text;
      if (revisionInput && value.revision !== null) filled[revisionInput] = value.revision;
    }
    return { filled, fetched };
  }

  /** Asks the endpoint that serves a document for it, and opens it: fetched from the read URL it names, and decrypted. */
  private async openServedDocument(capability: WebApiCapability, profileId: string, endpointId: string, documentId: unknown) {
    const serving = findEndpoint(capability, endpointId);
    if (!serving.servesDocument) throw new WebAutomationError('invalid_request', `"${serving.name}" does not serve a document.`);
    const response = await this.send(capability, profileId, serving, { [onlyInput(serving)]: documentId });
    return readServedDocument(
      { fetchFile: (url, options) => this.deps.fetchFile(url, options) },
      serving as ApiEndpointDefinition & { servesDocument: ServedDocumentDefinition },
      response.body,
      [capabilityOrigin(capability), ...(capability.readOrigins ?? [])],
    );
  }

  /**
   * Opens a document the site serves (an endpoint with `servesDocument`), for Galaxy's own use: what it reads from it
   * goes only where Galaxy sends it, never to the calling script.
   */
  async openDocument(documentPath: string, capability: WebApiCapability, profileId: string, endpointId: string, documentId: string): Promise<VisualDocument> {
    this.requireReviewed(documentPath, capability, profileId);
    return (await this.openServedDocument(capability, profileId, endpointId, documentId)).document;
  }

  private requireReviewed(documentPath: string, capability: WebApiCapability, profileId: string): void {
    const review = this.review(documentPath, capability, profileId);
    if (review.reason !== 'authorized') {
      throw new WebAutomationError('not_authorized', `"${capability.name}" must be reviewed before it can run (${review.reason}).`);
    }
  }

  async call(documentPath: string, capability: WebApiCapability, profileId: string, endpointId: string, input: Record<string, unknown>, options: CallOptions = {}): Promise<WebApiResult> {
    this.requireReviewed(documentPath, capability, profileId);
    const endpoint = findEndpoint(capability, endpointId);
    // An endpoint whose key is not derived from inputs gets a fresh key per direct call; queued calls bring their own.
    const idempotencyKey = options.idempotencyKey ?? (endpoint.idempotency && !endpoint.idempotency.fromInputs ? this.deps.createId() : undefined);
    const { filled, fetched } = await this.withDocumentInputs(capability, profileId, endpoint, input, options.session);
    const response = await this.send(capability, profileId, endpoint, filled, { idempotencyKey });
    // Kept only once the service accepted it: text it called stale is not kept, so it is fetched again, not sent again.
    for (const { key, value } of fetched) options.session?.set(key, value);
    return { status: response.status, body: response.body };
  }

  /** Sends one request in the profile and turns sign-out and error statuses into errors. */
  private async send(capability: WebApiCapability, profileId: string, endpoint: ApiEndpointDefinition, input: Record<string, unknown>, options: CallOptions = {}): Promise<HostResponse> {
    const response = await this.deps.transport.call(capability, profileId, endpoint, input, options);
    if (signedOutStatuses(capability).includes(response.status)) {
      this.deps.sessions.markSignedOut(capability, profileId);
      throw new WebAutomationError('not_authenticated', `Sign in to ${capability.name} again.`, response.status);
    }
    const rule = matchingResponseRule(capability, response);
    if (rule) {
      const said = rule.message ? readJsonPointer(response.body, rule.message) : null;
      const detail = endpoint.errorMessagePointer ? readJsonPointer(response.body, endpoint.errorMessagePointer) : null;
      const message = [said, detail].find((text) => typeof text === 'string' && text) as string | undefined;
      throw new WebAutomationError('http_error', message ?? `"${endpoint.name}" returned ${response.status}.`, response.status, rule.action);
    }
    if (response.status < 200 || response.status >= 300) {
      const detail = endpoint.errorMessagePointer ? readJsonPointer(response.body, endpoint.errorMessagePointer) : null;
      throw new WebAutomationError('http_error', typeof detail === 'string' && detail ? detail : `"${endpoint.name}" returned ${response.status}.`, response.status);
    }
    return response;
  }
}
