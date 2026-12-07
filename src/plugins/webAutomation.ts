import type { JsonObject } from '../../../heavy-file-format/src/hvy/types';
import { redrawWhenFree } from './redrawWhenFree';
import type { HvyPlugin, HvyPluginContext, HvyPluginFactory, HvyPluginInstance } from '../../../heavy-file-format/src/plugins/types';
import type { VisualBlock } from '../../../heavy-file-format/src/editor/types';
import { openExternalUrl, readSystemClipboardText } from '../backend';
import { state } from '../state';
import { subscribeWebAutomation } from '../webAutomation/app';
import type { CollectionDefinition, CollectionField, CollectionProblem, CollectionRunState, CollectionSite, StartPageProgress, StartPage } from '../webAutomation/collection';
import type { AuthorizationReview } from '../webAutomation/authorization';
import { blockSettings, SETTINGS_IN_TEXT, settingsText, storedSettings } from '../webAutomation/blockSettings';
import { checkedText, duePages, scheduleText } from '../webAutomation/cadence';
import { runScheduledJobNow, scheduledDocuments, scheduledJobWaitsIn, updateScheduledDocuments } from '../webAutomation/scheduleStore';
import { runtimeDocumentById, type FileKey } from '../runtimeDocuments';
import { jobTiming, scheduledFor, scheduleStatusText, timingText, withChangesApplied, withJobOn, withJobTiming, withScheduleChange, type ScheduledDocument } from '../webAutomation/scheduleSettings';
import { LIMIT_BOUNDS, readCollectionBlockConfig, readProfileContextBlockConfig, readQueueBlockConfig, readScheduleBlockConfig, readWebApiBlockConfig, switchToPublishedService, QUEUE_PLUGIN_ID, SCHEDULE_MIN_MINUTES, type ScheduleTiming, SCHEDULE_PLUGIN_ID, SIMILARITY_PLUGIN_ID, WEB_API_PLUGIN_ID, WEB_AUTOMATION_SCHEMA_VERSION, WEB_COLLECTION_PLUGIN_ID, WEB_PROFILE_CONTEXT_PLUGIN_ID } from '../webAutomation/configs';
import { createWebAutomationPlugins, profileNameIn, resolveDocumentAutomation } from '../webAutomation/documentAutomation';
import { errorMessage } from '../webAutomation/errors';
import { copyIcon } from '../ui/render-shell';
import { isIgnoredProfileContext, profileContextFor } from '../webAutomation/profileContexts';
import { publishedService, publishedServices, SERVICE_MANIFEST_FORMAT, SERVICE_MANIFEST_PATH } from '../webAutomation/serviceManifests';
import { documentProfileName, resolveProfile, withDocumentProfile, type BrowserProfile } from '../webAutomation/profiles';
import { DEFAULT_QUEUE_CONFIG, type QueueEntry } from '../webAutomation/queue';
import type { DocumentAutomationLookup } from '../webAutomation/scripting';
import { canSetUpSites, canShowSiteMatching, setUpSite, showSiteMatching, type SiteSetupSettings } from '../webAutomation/siteSetupOpener';
import {
  fieldsNotRead, newSiteId, patternsOf, startPagesReadBy, planSiteSetupPaste, readSiteSetupText, recognizeAddress, siteSetupOf, siteSetupText, startPageId, websitesOf, withSiteSetups, withoutSiteSetup,
  type SiteSetup, type SiteSetupPaste,
} from '../webAutomation/siteSetups';
import { capabilityOrigin, type WebApiCapability } from '../webAutomation/webApi';
import { button } from './webCapabilities';
import './webCapabilities.css';
import './webAutomation.css';

function paragraph(text: string, className?: string): HTMLParagraphElement {
  const element = document.createElement('p');
  element.className = className ? `hvy-web-automation-text ${className}` : 'hvy-web-automation-text';
  element.textContent = text;
  return element;
}

/** A run's progress line: one line that cuts off at the block's edge (its CSS), with the whole of it on hover. */
function progressLine(text: string, className: string): HTMLParagraphElement {
  const line = paragraph(text, className);
  line.title = text;
  return line;
}

function heading(text: string): HTMLElement {
  const element = document.createElement('strong');
  element.textContent = text;
  return element;
}

/** A Web API block, its modal, or its button: says it is the Web API plugin, not the service itself. */
function webApiLabel(text: string): string {
  return `Web API - ${text}`;
}

function status(text: string): HTMLElement {
  const element = paragraph(text, 'hvy-web-automation-status');
  element.setAttribute('role', 'status');
  return element;
}

/** How long a "needs you" notice pulses when it first appears: a few soft rings, then it stays still. */
const NEEDS_YOU_PULSE_MS = 3_600;
/** When each notice first appeared, by document (its automation), so a reader redrawing does not restart its pulse. */
const needsYouSince = new WeakMap<object, Map<string, number>>();

/**
 * Something here waits for the user: a highlighted box beside the thing that needs them, which pulses briefly when it
 * first appears (not with reduced motion). `key` names the occurrence; a new one pulses again.
 */
function needsYouNotice(lookup: DocumentAutomationLookup, key: string, ...children: HTMLElement[]): HTMLElement {
  const box = document.createElement('div');
  box.className = 'hvy-web-needs-you';
  box.setAttribute('role', 'alert');
  const seen = needsYouSince.get(lookup.automation) ?? new Map<string, number>();
  needsYouSince.set(lookup.automation, seen);
  const since = seen.get(key) ?? Date.now();
  seen.set(key, since);
  const elapsed = Date.now() - since;
  if (elapsed < NEEDS_YOU_PULSE_MS) {
    box.classList.add('is-pulsing');
    // Continues the pulse where the last drawing left it.
    box.style.animationDelay = `-${elapsed}ms`;
  }
  box.append(...children);
  return box;
}

function actions(...buttons: HTMLButtonElement[]): HTMLElement {
  const row = document.createElement('div');
  row.className = 'hvy-web-automation-actions';
  row.append(...buttons);
  return row;
}

/** A status with its buttons beside it at the right: one row, as tall as its buttons. */
function statusRow(text: string, buttons: HTMLElement): HTMLElement {
  const row = document.createElement('div');
  row.className = 'hvy-web-status-row';
  row.append(status(text), buttons);
  return row;
}

/**
 * A reader that rerenders from the automation's published state: on every
 * automation event, and after the reader's own actions. Rendering opens the
 * document's automation, inside the document's state runtime. Not while it's in use (redrawWhenFree).
 */
function reader(ctx: HvyPluginContext, render: (root: HTMLElement, lookup: DocumentAutomationLookup, sync: () => void) => void): HvyPluginInstance {
  const root = document.createElement('div');
  root.className = 'hvy-web-capability hvy-web-automation';
  const lookup = resolveDocumentAutomation(ctx);
  let scheduled = false;
  const sync = redrawWhenFree(root, () => {
    root.replaceChildren();
    render(root, lookup, sync);
  });
  const unsubscribe = subscribeWebAutomation(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      sync();
    });
  });
  sync();
  return { element: root, refresh: sync, unmount: unsubscribe };
}

function reviewReason(review: AuthorizationReview, name: string): string {
  if (review.reason === 'profile-changed') return 'You’re seeing this again because a different browser profile is selected.';
  if (review.reason === 'capability-changed') return `You’re seeing this again because what this file does with ${name} changed (${review.changedCategories.join(', ')}).`;
  return `You’re seeing this because this file has not used ${name} with this browser profile before.`;
}

/** Signs in: checks for a session in the profile first, and opens the site's sign-in window only without one. */
async function signInTo(lookup: DocumentAutomationLookup, capability: WebApiCapability): Promise<void> {
  const session = await lookup.automation.probeSession(capability);
  if (session.status !== 'signed-in') await lookup.automation.beginSignIn(capability);
}

/** A select of this machine's browser profiles, by name (as the document names them), starting on `current`. */
function profileSelect(current: string | null): HTMLSelectElement {
  const select = document.createElement('select');
  select.className = 'hvy-galaxy-select';
  select.name = 'profile';
  select.required = true;
  const choose = document.createElement('option');
  choose.value = '';
  choose.textContent = 'Choose a profile';
  select.append(choose, ...state.integrationRegistry.profiles.map((profile) => {
    const option = document.createElement('option');
    option.value = profile.name;
    option.textContent = profile.name;
    option.selected = profile.name === current;
    return option;
  }));
  return select;
}

/** This machine's browser profiles, as the document's names resolve against them. */
function localProfiles(): BrowserProfile[] {
  return state.integrationRegistry.profiles.map(({ id, name }) => ({ id, name }));
}

/**
 * The one dialog where a browser profile is chosen: the file's, or a web profile context's. The choice is saved in
 * the document by name; a site is asked about again before it is used with another profile.
 */
function openProfileDialog(options: { current: string | null; note: string; onChosen(name: string): void }): void {
  const { form, body, row, close } = openModal('Browser profile', 'hvy-web-profile-dialog');
  const select = profileSelect(options.current);
  const label = document.createElement('label');
  label.className = 'hvy-web-profile';
  const name = document.createElement('span');
  name.textContent = 'Browser profile';
  label.append(name, select);
  body.append(label, paragraph(options.note, 'hvy-web-page-hint'));
  const cancel = button('Cancel');
  cancel.addEventListener('click', close);
  const save = button('Confirm', true);
  save.type = 'submit';
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!select.value) return;
    close();
    options.onChosen(select.value);
  });
  row.append(cancel, save);
  select.focus();
}

const KEPT_BY_NAME = 'The document keeps it by name. A site is asked about again before it is used with another profile.';

/** The file's profile, for the web plugins outside any web profile context, saved in the front matter. */
function chooseFileProfile(ctx: HvyPluginContext, lookup: DocumentAutomationLookup, then: () => void = () => { }): void {
  openProfileDialog({
    current: documentProfileName(ctx.rawDocument.meta),
    note: `For the web plugins in this file outside a web profile context. ${KEPT_BY_NAME}`,
    onChosen: (name) => {
      ctx.header.set('metadata', withDocumentProfile(ctx.header.get('metadata'), name));
      lookup.automation.profileChosen(name, 'this file');
      then();
    },
  });
}

const OPEN_PAGE_HINT = 'Opens the page in this collection’s browser profile, as you would see it, to sign in, pass a check that you’re human, or accept its cookies. Collecting uses what you do there.';

const WAITING_FOR_CONTEXT = 'Waiting for a browser profile from the web profile context of this section or container.';

/**
 * Which browser profile a web plugin uses, where that is a choice: with several profiles on this machine, or before
 * one is chosen. Inside a web profile context, the context is where it is chosen.
 */
/**
 * The web profile context around a reader's block, and the profile it uses: read from the block, once per draw. Every
 * reader draws again whenever the document changes, so finding the block by its capability first would walk the whole
 * document again for each.
 */
function readerProfile(ctx: HvyPluginContext, lookup: DocumentAutomationLookup): { context: VisualBlock | null; profile: BrowserProfile | null } {
  const context = profileContextFor(ctx.rawDocument, ctx.block);
  return { context, profile: lookup.automation.profileNamed(profileNameIn(ctx.rawDocument, context)) };
}

function profileLine(ctx: HvyPluginContext, lookup: DocumentAutomationLookup, { context, profile: current }: ReturnType<typeof readerProfile>): HTMLElement[] {
  const several = state.integrationRegistry.profiles.length > 1;
  if (context) {
    if (!current) return [status(WAITING_FOR_CONTEXT)];
    return several ? [paragraph(`Browser profile: ${current.name}, from the web profile context here`, 'hvy-web-page-hint')] : [];
  }
  if (current && !several) return [];
  const change = button(current ? 'Change profile…' : 'Choose a browser profile…', !current);
  change.addEventListener('click', () => chooseFileProfile(ctx, lookup));
  return [paragraph(current ? `Browser profile: ${current.name}` : 'No browser profile chosen yet.', 'hvy-web-page-hint'), actions(change)];
}

/**
 * Allow this file to use a web API's site, in the browser profile the document names for it, shown so it can be
 * checked. A block with a sign-in then signs in, if the profile is not signed in already. Explicit modal, as for
 * Galaxy's other web capabilities; it asks again when the profile or what the block does changes.
 */
function openApprovalDialog(lookup: DocumentAutomationLookup, capability: WebApiCapability, profile: BrowserProfile, onOutcome: (problem: string) => void): void {
  if (!state.document) return;
  const { form, body, row, close } = openModal(webApiLabel(capability.session ? `Let this file use your ${capability.name} account?` : `Let this file use ${capability.name}?`), 'hvy-web-authorization-dialog wide-dialog');
  const details = document.createElement('dl');
  const rows: Array<[string, string]> = [
    ['Document', state.document.source.name],
    ['Browser profile', profile.name],
    // The page you are sent to, in full, so its address can be checked before signing in.
    capability.session ? ['Sign-in page', capability.session.loginUrl] : ['Website', capability.pageUrl],
    // A published service's permissions, in its own words; otherwise the endpoints the file declares.
    ['What it can do', capability.published
      ? capability.published.permissions.map((permission) => `${permission.description}${permission.changesData ? ' (can change your data there)' : ''}`).join('; ')
      : capability.endpoints.map((endpoint) => endpoint.name).join(', ')],
    ...(capability.callOrigins?.length ? [['Also calls', capability.callOrigins.map((origin) => new URL(origin).host).join(', ')] as [string, string]] : []),
    ...(capability.readOrigins?.length ? [['Also reads from', capability.readOrigins.map((origin) => new URL(origin).host).join(', ')] as [string, string]] : []),
  ];
  for (const [term, description] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = term;
    const dd = document.createElement('dd');
    dd.textContent = description;
    details.append(dt, dd);
  }
  body.append(
    paragraph(capability.session
      ? `This file asks to call ${capability.name} as you, with your sign-in in the ${profile.name} browser profile. Nothing is called until you allow it.`
      : `This file asks to call ${capability.name} from the ${profile.name} browser profile. Nothing is called until you allow it.`, 'hvy-web-authorization-reason'),
    details,
    paragraph(`${reviewReason(lookup.automation.reviewWebApi(capability, profile.id), capability.name)} What the file sends and keeps is in the document.`, 'hvy-web-page-hint'),
  );
  const cancel = button('Cancel');
  cancel.addEventListener('click', close);
  // Allowing checks the account first: the sign-in window opens only when the profile is not signed in there.
  const allow = button('Allow', true);
  allow.type = 'submit';
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    lookup.automation.authorizeWebApi(capability);
    close();
    if (capability.session) signInTo(lookup, capability).catch((error: unknown) => onOutcome(errorMessage(error)));
    // Nothing follows: the reader shows the block as ready.
    else onOutcome('');
  });
  row.append(cancel, allow);
  allow.focus();
}

/**
 * A web profile context: the browser profile for the web plugins in its section or container, and anything nested
 * there. Chosen here; the document keeps it by name.
 */
const profileContextView: HvyPluginFactory = (ctx) => reader(ctx, (root, lookup) => {
  const result = readProfileContextBlockConfig(ctx.block.schema.pluginConfig);
  if (!result.ok) {
    root.append(paragraph(result.errors.join(' '), 'hvy-web-error'));
    return;
  }
  const name = result.value.profile ?? null;
  const profile = resolveProfile(name, localProfiles());
  const choose = button(profile ? 'Change profile…' : 'Choose a browser profile…', !profile);
  choose.addEventListener('click', () => openProfileDialog({
    current: profile?.name ?? name,
    note: `For the web plugins in this section or container. ${KEPT_BY_NAME}`,
    onChosen: (chosen) => {
      ctx.setConfig({ schemaVersion: WEB_AUTOMATION_SCHEMA_VERSION, profile: chosen });
      lookup.automation.profileChosen(chosen, 'a web profile context');
    },
  }));
  const ignored = isIgnoredProfileContext(ctx.rawDocument, ctx.block);
  root.append(
    heading('Browser profile'),
    status(ignored
      ? 'Another web profile context comes first in this section or container, so this one sets nothing.'
      : profile
        ? `${profile.name}, for the web plugins in this section or container.`
        : name ? `No browser profile here is called “${name}”.` : 'No browser profile chosen yet.'),
    actions(choose),
  );
});

const ENDPOINT_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
/** An endpoint's fields the dialog edits on their own; the rest (idempotency, a served document, an error pointer) are JSON. */
const ENDPOINT_FIELDS = ['id', 'name', 'description', 'method', 'origin', 'path', 'inputSchema', 'timeoutMs', 'headers'];

/** An endpoint's headers as the dialog shows them: one "Name: value" a line. */
function headerLines(headers: unknown): string {
  return Object.entries(isObject(headers) ? headers : {}).map(([name, value]) => `${name}: ${String(value)}`).join('\n');
}

/** The dialog's header lines, read back: each "Name: value", split at its first colon; a line without one is a problem. */
function readHeaderLines(text: string): { headers: Record<string, string> } | { error: string } {
  const headers: Record<string, string> = {};
  for (const line of lines(text)) {
    const colon = line.indexOf(':');
    if (colon <= 0) return { error: `Headers: "${line}" needs a name, a colon, and its value.` };
    headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return { headers };
}

/** A site's host, for choosing it ("fc.yahoo.com"), or '' for an address that doesn't read. */
function siteHost(address: string): string {
  try {
    return new URL(address).host;
  } catch {
    return '';
  }
}

function textArea(name: string, value: string, rows: number): HTMLTextAreaElement {
  const area = document.createElement('textarea');
  area.className = 'hvy-galaxy-input hvy-web-json';
  area.name = name;
  area.rows = rows;
  area.value = value;
  return area;
}

function select(name: string, options: Array<[string, string]>, current: string): HTMLSelectElement {
  const element = document.createElement('select');
  element.className = 'hvy-galaxy-select';
  element.name = name;
  for (const [value, text] of options) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = text;
    option.selected = value === current;
    element.append(option);
  }
  return element;
}

function checkboxRow(text: string, checked: boolean, onChange: (checked: boolean) => void): HTMLLabelElement {
  const label = document.createElement('label');
  label.className = 'checkbox-row hvy-web-checkbox';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.className = 'hvy-galaxy-input';
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  const span = document.createElement('span');
  span.textContent = text;
  label.append(input, span);
  return label;
}

function fieldset(legendText: string, ...children: HTMLElement[]): HTMLFieldSetElement {
  const box = document.createElement('fieldset');
  box.className = 'hvy-web-page-values';
  const legend = document.createElement('legend');
  legend.textContent = legendText;
  box.append(legend, ...children);
  return box;
}

const lines = (value: string) => value.split('\n').map((line) => line.trim()).filter(Boolean);
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Parses a JSON object from a textarea, or says why it could not. */
function jsonObject(value: string, what: string): { value: Record<string, unknown> } | { error: string } {
  if (!value.trim()) return { value: {} };
  try {
    const parsed: unknown = JSON.parse(value);
    return isObject(parsed) ? { value: parsed } : { error: `${what} must be a JSON object.` };
  } catch (error) {
    return { error: `${what} is not valid JSON: ${errorMessage(error)}` };
  }
}

/** A block's configuration being edited in place. */
interface ConfigEditing {
  /** The configuration as stored now. */
  config: Record<string, unknown>;
  /** Makes a change, kept only when the block accepts it. Returns why it was refused, if it was. */
  commit(change: (draft: Record<string, unknown>) => void): string[];
  /** Why the last change was refused: the editor places it under its heading. */
  problem: HTMLElement;
}

/** Writes a block's settings where it keeps them (blockSettings.ts): in its text, or in its pluginConfig. */
function storeSettings(ctx: HvyPluginContext, settings: Record<string, unknown>): void {
  if (SETTINGS_IN_TEXT.has(ctx.block.schema.plugin ?? '')) ctx.setText(settingsText(settings));
  else ctx.setConfig(settings as JsonObject);
}

/**
 * A web plugin's configuration edited in place, in the editor. `render` draws it from the stored configuration; each
 * change is checked as the block's loader and `hvy lint` check it (`read`) and kept only when it passes, otherwise the
 * reason shows and the block stays as it was. A key a change removes is set to undefined, since the stored
 * configuration is merged with the change.
 */
function configEditor(
  ctx: HvyPluginContext,
  read: (value: unknown) => { ok: true } | { ok: false; errors: string[] },
  className: string,
  render: (root: HTMLElement, editing: ConfigEditing) => void,
): HvyPluginInstance {
  const root = document.createElement('div');
  root.className = `hvy-web-capability hvy-web-automation hvy-web-config-editor ${className}`;
  // Why the last change was refused, kept across the redraw that follows it.
  let refused = '';
  const stored = () => storedSettings(ctx.block);
  const commit = (change: (draft: Record<string, unknown>) => void): string[] => {
    const draft = stored();
    change(draft);
    const result = read(draft);
    refused = result.ok ? '' : result.errors.join(' ');
    if (result.ok) storeSettings(ctx, draft);
    draw();
    return result.ok ? [] : result.errors;
  };
  // Not while it's in use (redrawWhenFree): a field's change, on blur, as the next control is pressed, would redraw it away.
  const draw = redrawWhenFree(root, () => {
    root.replaceChildren();
    const problem = paragraph(refused, 'hvy-web-error');
    problem.setAttribute('role', 'alert');
    render(root, { config: stored(), commit, problem });
  });
  draw();
  return { element: root, refresh: draw };
}

/** A number input whose stored value is in milliseconds, shown in seconds. */
function secondsInput(name: string, milliseconds: unknown, max: number): HTMLInputElement {
  const input = textInput(name, typeof milliseconds === 'number' ? String(milliseconds / 1000) : '');
  input.type = 'number';
  input.min = '0';
  input.max = String(max);
  input.step = 'any';
  return input;
}

/**
 * The inline editor's offer when the page's service publishes what documents may do: use that instead of the calls
 * described in the file, asking for the permissions checked (at first, those that cover the block's endpoints). The
 * block keeps its id, and what AI tools may call within what the permissions grant.
 */
function publishedOffer(origin: string, manifest: Record<string, unknown>, endpoints: Record<string, unknown>[], commit: ConfigEditing['commit']): HTMLElement[] {
  const offered = (Array.isArray(manifest.permissions) ? manifest.permissions : []).filter(isObject);
  if (!offered.length) return [];
  const granted = (permission: Record<string, unknown>) => (Array.isArray(permission.endpoints) ? permission.endpoints.map(String) : []);
  const current = new Set(endpoints.map((endpoint) => String(endpoint.id)));
  const chosen = new Set(offered.filter((permission) => granted(permission).some((id) => current.has(id))).map((permission) => String(permission.id)));
  const rows = offered.map((permission) => checkboxRow(String(permission.description ?? permission.id), chosen.has(String(permission.id)), (on) => {
    if (on) chosen.add(String(permission.id));
    else chosen.delete(String(permission.id));
  }));
  const use = button('Use what it publishes', true);
  use.addEventListener('click', () => commit((draft) => {
    Object.assign(draft, switchToPublishedService(draft, origin, manifest, [...chosen]));
  }));
  return [fieldset('Published by the service',
    paragraph(`${String(manifest.name ?? new URL(origin).host)} publishes what documents may do with it. Use that instead of the calls described here: the service decides what each permission allows, and this file asks for the ones checked.`, 'hvy-web-page-hint'),
    ...rows,
    actions(use))];
}

/** The site (origin) of an address, or null when it is not one. */
function originOf(address: unknown): string | null {
  try {
    return new URL(String(address)).origin;
  } catch {
    return null;
  }
}

/** "Try again" for a service whose published file could not be read: it is fetched again. */
function tryAgain(lookup: DocumentAutomationLookup, origin: string): HTMLElement {
  const again = button('Try again', true);
  again.addEventListener('click', () => void lookup.automation.fetchPublishedService(origin, true));
  return actions(again);
}

/**
 * A Web API block that uses a service's published file, in the editor: the service, the permissions it asks for (as
 * the service describes them), and which of their endpoints AI tools may call. The service decides what each
 * permission allows; asking for another one is approved again before the file uses it.
 */
function publishedServiceEditor(ctx: HvyPluginContext, root: HTMLElement, { config, commit, problem }: ConfigEditing): void {
  const service = textInput('service', String(config.service ?? ''));
  service.type = 'url';
  service.addEventListener('change', () => commit((draft) => {
    draft.service = service.value.trim();
  }));
  const origin = originOf(config.service);
  const published = origin ? publishedService(origin) : null;
  const asked = Array.isArray(config.permissions) ? config.permissions.map(String) : [];
  const exposed = isObject(config.mcp) && Array.isArray(config.mcp.endpointIds) ? config.mcp.endpointIds.map(String) : [];
  const offered = published?.status === 'loaded' && Array.isArray(published.manifest.permissions) ? published.manifest.permissions.filter(isObject) : [];
  const permissions = published?.status === 'loaded'
    ? offered.map((permission) => {
      const id = String(permission.id ?? '');
      return checkboxRow(String(permission.description ?? id), asked.includes(id), (on) => commit((draft) => {
        draft.permissions = on ? [...asked, id] : asked.filter((candidate) => candidate !== id);
      }));
    })
    : published?.status === 'failed'
      ? [paragraph(`Couldn’t read its published file: ${published.error}`, 'hvy-web-error'), tryAgain(resolveDocumentAutomation(ctx), origin!)]
      // Turned off, the block's problem says so.
      : publishedServices.enabled ? [paragraph('Reading its published file…', 'hvy-web-page-hint')] : [];
  // The endpoints the permissions asked for grant, once the file is read.
  const read = readWebApiBlockConfig(config);
  const endpoints = read.ok && read.value.capability ? read.value.capability.endpoints : [];
  const tools = endpoints.map((endpoint) => checkboxRow(`AI tools can call ${endpoint.name}`, exposed.includes(endpoint.id), (on) => commit((draft) => {
    draft.mcp = { ...(isObject(draft.mcp) ? draft.mcp : {}), endpointIds: on ? [...exposed, endpoint.id] : exposed.filter((candidate) => candidate !== endpoint.id) };
  })));
  root.append(
    heading(read.ok && read.value.capability ? webApiLabel(read.value.capability.name) : (origin ? webApiLabel(new URL(origin).host) : 'Web API')),
    paragraph(`Id: ${String(config.capabilityId ?? '')}. Uses what the service publishes about itself (${SERVICE_MANIFEST_PATH} on its site): the file asks for permissions, and the service decides what they allow.`, 'hvy-web-page-hint'),
    problem,
    fieldset('Service', labelled('Service address', service, 'The service’s site.')),
    fieldset('Permissions it asks for', ...permissions),
    ...(tools.length ? [fieldset('AI tools', ...tools)] : []),
  );
}

/**
 * The Web API block in the editor: its service, sign-in, endpoints, and what AI tools may call. A changed
 * configuration is approved again before the file uses the service.
 */
function webApiEditor(ctx: HvyPluginContext): HvyPluginInstance {
  const instance = configEditor(ctx, readWebApiBlockConfig, 'hvy-web-api-editor', (root, editing) => {
    // A block that uses a service's published file edits what it asks of the service; an inline block, its snapshot.
    if (editing.config.service !== undefined) {
      publishedServiceEditor(ctx, root, editing);
      return;
    }
    const { config, commit, problem } = editing;
    const endpoints = (Array.isArray(config.endpoints) ? config.endpoints : []).filter(isObject);
    const session = isObject(config.session) ? config.session : null;
    const exposed = isObject(config.mcp) && Array.isArray(config.mcp.endpointIds) ? config.mcp.endpointIds.map(String) : [];
    const pageOrigin = originOf(config.pageUrl) ?? '';
    // Whether the page's service publishes what documents may do (asked once); if it does, the offer to use that.
    const publishedHere = pageOrigin ? publishedService(pageOrigin) : null;
    if (pageOrigin && !publishedHere && publishedServices.enabled) void resolveDocumentAutomation(ctx).automation.fetchPublishedService(pageOrigin);
    const offer = publishedHere?.status === 'loaded' && publishedHere.manifest.hvy === SERVICE_MANIFEST_FORMAT
      ? publishedOffer(pageOrigin, publishedHere.manifest, endpoints, commit)
      : [];

    // The service.
    const name = textInput('name', String(config.name ?? ''));
    name.addEventListener('change', () => commit((draft) => {
      draft.name = name.value.trim();
    }));
    const pageUrl = textInput('pageUrl', String(config.pageUrl ?? ''));
    pageUrl.type = 'url';
    pageUrl.addEventListener('change', () => commit((draft) => {
      draft.pageUrl = pageUrl.value.trim();
    }));
    // Empty: calls are made from a page of the site with no scripts of its own (webApi.ts, ApiTransport.arrive).
    const apiPageUrl = textInput('apiPageUrl', String(config.apiPageUrl ?? ''));
    apiPageUrl.type = 'url';
    apiPageUrl.placeholder = 'A \'parking\' page to make API calls from.';
    apiPageUrl.addEventListener('change', () => commit((draft) => {
      draft.apiPageUrl = apiPageUrl.value.trim() || undefined;
    }));
    const callOrigins = textArea('callOrigins', (Array.isArray(config.callOrigins) ? config.callOrigins.map(String) : []).join('\n'), 2);
    callOrigins.addEventListener('change', () => commit((draft) => {
      draft.callOrigins = lines(callOrigins.value).length ? lines(callOrigins.value) : undefined;
    }));
    const readOrigins = textArea('readOrigins', (Array.isArray(config.readOrigins) ? config.readOrigins.map(String) : []).join('\n'), 2);
    readOrigins.addEventListener('change', () => commit((draft) => {
      draft.readOrigins = lines(readOrigins.value).length ? lines(readOrigins.value) : undefined;
    }));

    // The sign-in.
    const getEndpoints = endpoints.filter((endpoint) => String(endpoint.method ?? '').toUpperCase() === 'GET');
    const signIn: HTMLElement[] = [checkboxRow('Has a sign-in', Boolean(session), (on) => commit((draft) => {
      draft.session = on
        ? { loginUrl: `${pageOrigin}/login`, completeUrl: `${pageOrigin}/`, probe: { endpointId: String(getEndpoints[0]?.id ?? '') } }
        : undefined;
    }))];
    if (session) {
      const sessionField = (key: 'loginUrl' | 'completeUrl') => {
        const input = textInput(key, String(session[key] ?? ''));
        input.type = 'url';
        input.addEventListener('change', () => commit((draft) => {
          (draft.session as Record<string, unknown>)[key] = input.value.trim();
        }));
        return input;
      };
      const probe = isObject(session.probe) ? session.probe : {};
      const statuses = textInput('signedOutStatuses', (Array.isArray(probe.signedOutStatuses) ? probe.signedOutStatuses : []).join(', '));
      statuses.placeholder = '401 (default)';
      statuses.addEventListener('change', () => commit((draft) => {
        const draftSession = draft.session as Record<string, unknown>;
        const numbers = statuses.value.split(',').map((part) => Number(part.trim())).filter((status) => Number.isInteger(status));
        draftSession.probe = { ...(isObject(draftSession.probe) ? draftSession.probe : {}), signedOutStatuses: numbers.length ? numbers : undefined };
      }));
      signIn.push(
        labelled('Sign-in page', sessionField('loginUrl'), 'Where the user signs in, on the service’s site.'),
        labelled('Page after signing in', sessionField('completeUrl'), 'Reaching it means the sign-in finished.'),
        labelled('Signed-out statuses', statuses, 'The session check’s answers that mean signed out.'),
        paragraph('Which endpoint checks the session, and which signs out, is chosen on the endpoints above.', 'hvy-web-page-hint'),
      );
    }

    // The endpoints.
    const list = document.createElement('div');
    list.setAttribute('role', 'list');
    list.className = 'hvy-web-queue-entries';
    for (const endpoint of endpoints) {
      const id = String(endpoint.id ?? '');
      const item = document.createElement('div');
      item.setAttribute('role', 'listitem');
      item.className = 'hvy-web-queue-entry';
      const edit = button('Edit');
      edit.addEventListener('click', () => openEndpointDialog(endpoint));
      const remove = button('Remove');
      remove.addEventListener('click', () => commit((draft) => {
        draft.endpoints = (draft.endpoints as unknown[]).filter((candidate) => !isObject(candidate) || candidate.id !== id);
        draft.mcp = { ...(isObject(draft.mcp) ? draft.mcp : {}), endpointIds: exposed.filter((candidate) => candidate !== id) };
      }));
      // Its part in the sign-in: the session check (a GET endpoint that fails while signed out), or sign-out.
      const role = session
        ? select('role', [['', 'Nothing else'], ...(String(endpoint.method ?? '').toUpperCase() === 'GET' ? [['probe', 'Checking the session'] as [string, string]] : []), ['logout', 'Signing out']],
          isObject(session.probe) && session.probe.endpointId === id ? 'probe' : session.logoutEndpointId === id ? 'logout' : '')
        : null;
      role?.addEventListener('change', () => commit((draft) => {
        const draftSession = draft.session as Record<string, unknown>;
        const draftProbe = isObject(draftSession.probe) ? draftSession.probe : {};
        if (role.value === 'probe') draftSession.probe = { ...draftProbe, endpointId: id };
        if (role.value === 'logout') draftSession.logoutEndpointId = id;
        // No longer the session check leaves the sign-in without one, which is refused with the reason.
        if (role.value !== 'probe' && draftProbe.endpointId === id) draftSession.probe = { ...draftProbe, endpointId: '' };
        if (role.value !== 'logout' && draftSession.logoutEndpointId === id) draftSession.logoutEndpointId = undefined;
      }));
      item.append(
        paragraph(String(endpoint.name ?? id), 'hvy-web-automation-entry'),
        paragraph(`${String(endpoint.method ?? '')} ${String(endpoint.path ?? '')}`, 'hvy-web-page-hint'),
        ...(role ? [labelled('Also used for', role)] : []),
        checkboxRow('AI tools can call it', exposed.includes(id), (on) => commit((draft) => {
          draft.mcp = { ...(isObject(draft.mcp) ? draft.mcp : {}), endpointIds: on ? [...exposed, id] : exposed.filter((candidate) => candidate !== id) };
        })),
        actions(edit, remove),
      );
      list.append(item);
    }
    const add = button('+ Add endpoint');
    add.addEventListener('click', () => openEndpointDialog(null));

    root.append(
      heading(config.name ? webApiLabel(String(config.name)) : 'Web API'),
      paragraph(`Id: ${String(config.capabilityId ?? '')}. Scripts and queues call it by this id. A changed configuration is approved again before the file uses the service.`, 'hvy-web-page-hint'),
      problem,
      ...offer,
      fieldset('Service',
        labelled('Name', name),
        labelled('Page address', pageUrl, 'The service’s page.'),
        labelled('API page', apiPageUrl, 'The page on the service’s site that calls are made from. Empty, a page with no scripts of its own is found, such as its favicon. Set it for a site whose calls need one of its own pages, such as one they read a token from: calls to the other sites it calls are then made from their main page.'),
        labelled('Other sites it calls', callOrigins, 'One per line. An endpoint on one of these is called from that site, in your browser profile, with your sign-in there: such as a site that hands out the cookie the service wants.'),
        labelled('Other sites it reads from', readOrigins, 'One per line. Galaxy reads what the service points it to on these sites, without your sign-in and keeping nothing: such as a document the service stores elsewhere.')),
      fieldset('Endpoints', ...(endpoints.length ? [list] : [paragraph('No endpoints yet.', 'hvy-web-page-hint')]), actions(add)),
      fieldset('Sign-in', ...signIn),
    );

    /** An endpoint's own dialog: its fields, its inputs as JSON Schema, and the rest as JSON. Confirming checks the whole block. */
    function openEndpointDialog(endpoint: Record<string, unknown> | null): void {
      const { form, body, errors, row, close } = openModal(endpoint ? `Endpoint: ${String(endpoint.name ?? endpoint.id)}` : 'New endpoint', 'hvy-web-page-dialog wide-dialog');
      const field = (key: string, value: unknown) => textInput(key, value === undefined ? '' : String(value));
      const id = field('id', endpoint?.id);
      const endpointName = field('name', endpoint?.name);
      const description = field('description', endpoint?.description);
      const method = select('method', ENDPOINT_METHODS.map((value): [string, string] => [value, value]), String(endpoint?.method ?? 'GET'));
      const path = field('path', endpoint?.path);
      path.placeholder = '/api/items/{id}';
      // Which site the endpoint is on: the page's, or one of the other sites it calls (shown only when there are any).
      const sites = Array.isArray(config.callOrigins) ? config.callOrigins.map(String) : [];
      const site = select('origin', [['', siteHost(String(config.pageUrl ?? '')) || 'Page'], ...sites.map((origin): [string, string] => [origin, siteHost(origin) || origin])], String(endpoint?.origin ?? ''));
      const timeout = secondsInput('timeout', endpoint?.timeoutMs, 60);
      timeout.min = '1';
      timeout.placeholder = '15 (default)';
      const headerText = textArea('headers', headerLines(endpoint?.headers), 2);
      headerText.placeholder = 'Accept: text/plain';
      const inputs = textArea('inputSchema', JSON.stringify(endpoint?.inputSchema ?? { type: 'object', properties: {} }, null, 2), 8);
      const rest = Object.fromEntries(Object.entries(endpoint ?? {}).filter(([key]) => !ENDPOINT_FIELDS.includes(key)));
      const more = textArea('more', Object.keys(rest).length ? JSON.stringify(rest, null, 2) : '', 6);
      more.placeholder = '{ "idempotency": { "header": "Idempotency-Key" } }';
      body.append(
        labelled('Id', id, 'How scripts and queues name it.'),
        labelled('Name', endpointName),
        labelled('Description', description),
        labelled('Method', method, 'Anything but GET can change data on the site as the user.'),
        ...(sites.length ? [labelled('Site', site)] : []),
        labelled('Path', path, sites.length ? 'On the site chosen. {name} takes the input of that name.' : 'On the page’s site. {name} takes the input of that name.'),
        labelled('Timeout (seconds)', timeout),
        labelled('Headers', headerText, 'One per line, as Name: value. In place of Galaxy’s own of that name: Accept (application/json, text/plain, */*), and Content-Type (application/json) on a call with a body.'),
        labelled('Inputs (JSON Schema)', inputs, 'Its properties are the only inputs the endpoint accepts.'),
        labelled('More (JSON)', more, 'Idempotency, a served document, or an error message pointer.'),
      );
      const cancel = button('Cancel');
      cancel.addEventListener('click', close);
      const confirm = button('Confirm', true);
      confirm.type = 'submit';
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const schema = jsonObject(inputs.value, 'Inputs');
        const extra = jsonObject(more.value, 'More');
        const sent = readHeaderLines(headerText.value);
        if ('error' in schema || 'error' in extra || 'error' in sent) {
          errors.textContent = ['error' in schema ? schema.error : '', 'error' in extra ? extra.error : '', 'error' in sent ? sent.error : ''].filter(Boolean).join(' ');
          return;
        }
        const previousId = endpoint ? String(endpoint.id ?? '') : null;
        const next: Record<string, unknown> = {
          ...extra.value,
          id: id.value.trim(),
          name: endpointName.value.trim(),
          description: description.value.trim(),
          method: method.value,
          ...(site.value ? { origin: site.value } : {}),
          path: path.value.trim(),
          inputSchema: schema.value,
          ...(timeout.value.trim() ? { timeoutMs: Number(timeout.value) * 1000 } : {}),
          ...(Object.keys(sent.headers).length ? { headers: sent.headers } : {}),
        };
        const problems = commit((draft) => {
          const current = (Array.isArray(draft.endpoints) ? draft.endpoints : []) as unknown[];
          draft.endpoints = previousId === null ? [...current, next] : current.map((candidate) => (isObject(candidate) && candidate.id === previousId ? next : candidate));
          // A renamed endpoint keeps its place in the sign-in and in what AI tools may call.
          if (previousId !== null && previousId !== next.id) {
            if (isObject(draft.session)) {
              const draftSession = draft.session;
              if (isObject(draftSession.probe) && draftSession.probe.endpointId === previousId) draftSession.probe = { ...draftSession.probe, endpointId: next.id };
              if (draftSession.logoutEndpointId === previousId) draftSession.logoutEndpointId = next.id;
            }
            if (isObject(draft.mcp) && Array.isArray(draft.mcp.endpointIds)) draft.mcp = { ...draft.mcp, endpointIds: draft.mcp.endpointIds.map((candidate) => (candidate === previousId ? next.id : candidate)) };
          }
        });
        if (problems.length) errors.textContent = problems.join(' ');
        else close();
      });
      row.append(cancel, confirm);
      id.focus();
    }
  });
  // A published service's file arriving (or failing) redraws the editor: its permissions are read from it.
  const unsubscribe = subscribeWebAutomation((event) => {
    if (event.source === 'document') instance.refresh?.();
  });
  return { ...instance, unmount: unsubscribe };
}

/** The queue block in the editor: what it calls, how its calls are paced, and how failures are retried. */
function queueEditor(ctx: HvyPluginContext): HvyPluginInstance {
  return configEditor(ctx, readQueueBlockConfig, 'hvy-web-queue-editor', (root, { config, commit, problem }) => {
    const target = isObject(config.target) ? config.target : {};
    const pacing = isObject(config.config) ? config.config : {};
    const retry = isObject(pacing.retry) ? pacing.retry : {};
    const defaults = DEFAULT_QUEUE_CONFIG;
    // A change to the pacing or the retries, in the stored `config`.
    const setPacing = (change: (pacing: Record<string, unknown>) => void) => commit((draft) => {
      const next = isObject(draft.config) ? draft.config : {};
      change(next);
      draft.config = next;
    });
    const setRetry = (change: (retry: Record<string, unknown>) => void) => setPacing((next) => {
      const nextRetry = isObject(next.retry) ? next.retry : {};
      change(nextRetry);
      next.retry = nextRetry;
    });
    const number = (name: string, value: unknown, min: number, max: number, placeholder: number) => {
      const input = textInput(name, typeof value === 'number' ? String(value) : '');
      input.type = 'number';
      input.min = String(min);
      input.max = String(max);
      input.placeholder = `${placeholder} (default)`;
      return input;
    };
    const asNumber = (input: HTMLInputElement, scale = 1) => (input.value.trim() ? Number(input.value) * scale : undefined);

    const pluginId = textInput('pluginId', String(target.pluginId ?? ''));
    const method = textInput('method', String(target.method ?? ''));
    const args = textArea('args', JSON.stringify(target.args ?? {}, null, 2), 4);
    const setTarget = () => {
      const parsed = jsonObject(args.value, 'Arguments');
      if ('error' in parsed) {
        problem.textContent = parsed.error;
        return;
      }
      commit((draft) => {
        draft.target = { pluginId: pluginId.value.trim(), method: method.value.trim(), args: parsed.value };
      });
    };
    for (const input of [pluginId, method, args]) input.addEventListener('change', setTarget);

    const concurrency = number('concurrency', pacing.concurrency, 1, 4, defaults.concurrency);
    concurrency.addEventListener('change', () => setPacing((next) => {
      next.concurrency = asNumber(concurrency);
    }));
    const interval = secondsInput('minIntervalMs', pacing.minIntervalMs, 3_600);
    interval.placeholder = `${defaults.minIntervalMs / 1000} (default)`;
    interval.addEventListener('change', () => setPacing((next) => {
      next.minIntervalMs = asNumber(interval, 1000);
    }));
    const jitter = secondsInput('jitterMs', pacing.jitterMs, 600);
    jitter.placeholder = `${defaults.jitterMs / 1000} (default)`;
    jitter.addEventListener('change', () => setPacing((next) => {
      next.jitterMs = asNumber(jitter, 1000);
    }));

    const listText = (value: unknown, fallback: unknown[]) => (Array.isArray(value) ? value : fallback).join(', ');
    const statuses = textInput('statuses', listText(retry.statuses, defaults.retry.statuses));
    statuses.addEventListener('change', () => setRetry((next) => {
      next.statuses = statuses.value.split(',').map((part) => Number(part.trim())).filter((status) => Number.isInteger(status));
    }));
    const codes = textInput('codes', listText(retry.codes, defaults.retry.codes));
    codes.addEventListener('change', () => setRetry((next) => {
      next.codes = codes.value.split(',').map((part) => part.trim()).filter(Boolean);
    }));
    const attempts = number('maxAttempts', retry.maxAttempts, 1, 10, defaults.retry.maxAttempts);
    attempts.addEventListener('change', () => setRetry((next) => {
      next.maxAttempts = asNumber(attempts);
    }));
    const firstWait = secondsInput('baseDelayMs', retry.baseDelayMs, 3_600);
    firstWait.placeholder = `${defaults.retry.baseDelayMs / 1000} (default)`;
    firstWait.addEventListener('change', () => setRetry((next) => {
      next.baseDelayMs = asNumber(firstWait, 1000);
    }));
    const longestWait = secondsInput('maxDelayMs', retry.maxDelayMs, 86_400);
    longestWait.placeholder = `${defaults.retry.maxDelayMs / 1000} (default)`;
    longestWait.addEventListener('change', () => setRetry((next) => {
      next.maxDelayMs = asNumber(longestWait, 1000);
    }));

    root.append(
      heading(`Queue: ${String(config.queueId ?? '')}`),
      paragraph('Scripts add work to it by this id.', 'hvy-web-page-hint'),
      problem,
      fieldset('What it calls',
        labelled('Plugin', pluginId, 'Another plugin in this file, such as galaxy.web-api.'),
        labelled('Method', method, 'Its method each entry calls, such as call.'),
        labelled('Arguments (JSON)', args, 'Sent with every call, beside the entry’s input: such as the web API and endpoint.')),
      fieldset('Pacing',
        labelled('Calls at once', concurrency),
        labelled('Seconds between calls', interval),
        labelled('Random extra seconds', jitter, 'Up to this much more between calls, so they do not come at a fixed beat.')),
      fieldset('Retries',
        labelled('Retry on statuses', statuses, 'Comma-separated, such as 429, 503.'),
        labelled('Retry on error codes', codes, 'Comma-separated.'),
        labelled('Attempts', attempts, 'In all, the first one included.'),
        labelled('First retry after (seconds)', firstWait, 'Each retry waits twice as long as the one before.'),
        labelled('Longest wait (seconds)', longestWait)),
    );
  });
}

/**
 * The collection block's settings in the editor: its name, what an item is called, its fields, how a record is told
 * apart, where its records go, and whether AI tools may run it. Its pages, site setups, and limits are edited in its
 * reader below, as in the viewer.
 */
function collectionSettingsEditor(ctx: HvyPluginContext): HvyPluginInstance {
  return configEditor(ctx, readCollectionBlockConfig, 'hvy-web-collection-editor', (root, { config, commit, problem }) => {
    const fields = (Array.isArray(config.fields) ? config.fields : []).filter(isObject);
    const name = textInput('name', String(config.name ?? ''));
    name.addEventListener('change', () => commit((draft) => {
      draft.name = name.value.trim();
    }));
    const itemName = textInput('itemName', String(config.itemName ?? ''));
    itemName.placeholder = 'item (default)';
    itemName.addEventListener('change', () => commit((draft) => {
      draft.itemName = itemName.value.trim() || undefined;
    }));
    const fieldsJson = textArea('fields', JSON.stringify(fields, null, 2), 6);
    fieldsJson.addEventListener('change', () => {
      try {
        const parsed: unknown = JSON.parse(fieldsJson.value);
        commit((draft) => {
          draft.fields = parsed;
        });
      } catch (error) {
        problem.textContent = `Fields is not valid JSON: ${errorMessage(error)}`;
      }
    });
    const key = isObject(config.key) ? config.key : { kind: 'url' };
    const keyValue = key.kind === 'field' ? `field:${String(key.field)}` : key.kind === 'fields' ? 'fields' : 'url';
    const identity = select('key', [
      ['url', 'Its page’s address'],
      ...fields.map((field): [string, string] => [`field:${String(field.id)}`, `Its ${String(field.label ?? field.id)}`]),
      ...(key.kind === 'fields' ? [['fields', `Its ${(Array.isArray(key.fields) ? key.fields : []).join(' and ')}`] as [string, string]] : []),
    ], keyValue);
    identity.addEventListener('change', () => commit((draft) => {
      if (identity.value === 'fields') return;
      draft.key = identity.value === 'url' ? undefined : { kind: 'field', field: identity.value.slice('field:'.length) };
    }));
    const ignored = textArea('ignoredQueryParameters', (Array.isArray(config.ignoredQueryParameters) ? config.ignoredQueryParameters.map(String) : []).join('\n'), 2);
    ignored.placeholder = 'Tracking parameters (default)';
    ignored.addEventListener('change', () => commit((draft) => {
      draft.ignoredQueryParameters = lines(ignored.value).length ? lines(ignored.value) : undefined;
    }));
    const output = textArea('output', config.output === undefined ? '' : JSON.stringify(config.output, null, 2), 8);
    output.placeholder = 'Records go to the script that runs the collection.';
    output.addEventListener('change', () => {
      const parsed = jsonObject(output.value, 'Output');
      if ('error' in parsed) {
        problem.textContent = parsed.error;
        return;
      }
      commit((draft) => {
        draft.output = Object.keys(parsed.value).length ? parsed.value : undefined;
      });
    });
    root.append(
      heading(`Settings: ${String(config.name ?? 'Collection')}`),
      paragraph(`Id: ${String(config.capabilityId ?? '')}. Scripts collect by this id.`, 'hvy-web-page-hint'),
      problem,
      fieldset('Collection',
        labelled('Name', name),
        labelled('What one item is called', itemName, 'Such as job: used in the pages and setup wording.'),
        labelled('Fields (JSON)', fieldsJson, 'What each record holds: [{ "id": "title", "label": "Title" }, …]. Long text: "kind": "long-text".'),
        labelled('A record is the same as another by', identity),
        labelled('Address parameters to ignore', ignored, 'One per line: two addresses that differ only in these are one page.'),
        // Off, a run lists each new item (in the output as soon as its list shows it), and its page is read when asked for.
        checkboxRow(`Visit and read each ${String(config.itemName ?? '').trim() || 'item'}'s page`, config.readItemPages !== false, (on) => commit((draft) => {
          if (on) delete draft.readItemPages;
          else draft.readItemPages = false;
        })),
        checkboxRow('Follow links to other sites', config.followLinksToOtherSites === true, (on) => commit((draft) => {
          draft.followLinksToOtherSites = on;
        })),
        checkboxRow('AI tools can run it', isObject(config.mcp) && config.mcp.collect === true, (on) => commit((draft) => {
          draft.mcp = { ...(isObject(draft.mcp) ? draft.mcp : {}), collect: on };
        }))),
      fieldset('Where records go',
        labelled('Output (JSON)', output, 'The list in this document its records are written to, and how a record updates one there.')),
    );
  });
}

/** An editor and a reader of the same block, one above the other: both redraw when the block changes. */
function stacked(editor: HvyPluginInstance, view: HvyPluginInstance): HvyPluginInstance {
  const element = document.createElement('div');
  element.className = 'hvy-web-editor-stack';
  element.append(editor.element, view.element);
  return {
    element,
    refresh: () => {
      editor.refresh?.();
      view.refresh?.();
    },
    unmount: () => {
      editor.unmount?.();
      view.unmount?.();
    },
  };
}

/** A web profile context in the editor: the profile by name, typed, for one this machine may not have. */
function profileContextEditor(ctx: HvyPluginContext): HvyPluginInstance {
  return configEditor(ctx, readProfileContextBlockConfig, 'hvy-web-context-editor', (root, { config, commit, problem }) => {
    const name = textInput('profile', String(config.profile ?? ''));
    name.placeholder = 'Chosen when the file is opened';
    name.addEventListener('change', () => commit((draft) => {
      draft.schemaVersion = WEB_AUTOMATION_SCHEMA_VERSION;
      draft.profile = name.value.trim() || undefined;
    }));
    root.append(problem, labelled('Browser profile name', name, 'Matched by name on each machine. Blank: whoever opens the file chooses one.'));
  });
}

const webApiReader: HvyPluginFactory = (ctx) => {
  // The editor edits the block's configuration; the reader shows the account and signs in.
  if (ctx.mode === 'editor') return webApiEditor(ctx);
  // A probe or sign-in failure is shown until the user acts again.
  let problem = '';
  const probing = new Set<string>();
  return reader(ctx, (root, lookup, sync) => {
    const result = readWebApiBlockConfig(blockSettings(ctx.block));
    if (!result.ok) {
      root.append(paragraph(result.errors.join(' '), 'hvy-web-error'));
      // A service whose published file could not be read: it can be fetched again.
      const origin = originOf(storedSettings(ctx.block).service);
      if (origin && publishedService(origin)?.status === 'failed') root.append(tryAgain(lookup, origin));
      return;
    }
    const capability = result.value.capability;
    // A published service's capability is known once its file is fetched (the document opening fetches it).
    if (!capability) {
      root.append(heading(webApiLabel(new URL(result.value.service!.origin).host)), status('Reading the service’s published permissions…'));
      return;
    }
    const showProblem = (message: string) => {
      problem = message;
      sync();
    };
    const { context, profile } = readerProfile(ctx, lookup);
    const inContext = Boolean(context);
    // The approval, in the profile the document names: without one yet, the file's profile is chosen first. (A block in
    // a web profile context without one waits for it, with no Sign in.)
    const openApproval = (label: string, primary: boolean) => {
      const open = button(label, primary);
      open.addEventListener('click', () => {
        problem = '';
        const profile = lookup.automation.profileOf(capability.capabilityId);
        if (profile) openApprovalDialog(lookup, capability, profile, showProblem);
        else chooseFileProfile(ctx, lookup, () => openApprovalDialog(lookup, capability, lookup.automation.profileOf(capability.capabilityId)!, showProblem));
      });
      return open;
    };
    // With several browser profiles here, the file's profile can change from here; a context changes it itself.
    const changeProfile = (): HTMLButtonElement[] => {
      if (inContext || state.integrationRegistry.profiles.length <= 1) return [];
      const change = button('Change profile…');
      change.addEventListener('click', () => chooseFileProfile(ctx, lookup));
      return [change];
    };
    root.append(heading(webApiLabel(capability.name)));
    const finish = () => {
      if (problem) root.append(paragraph(problem, 'hvy-web-error'));
    };
    // Inside a web profile context that has no profile here yet, the block waits for it.
    if (!profile && inContext) {
      root.append(status(WAITING_FOR_CONTEXT));
      finish();
      return;
    }
    if (!profile || lookup.automation.reviewWebApi(capability, profile.id).reason !== 'authorized') {
      // Whether the profile is signed in there is not checked before the file may use the site.
      root.append(statusRow(profile ? 'Not allowed in this file yet.' : 'No browser profile chosen yet.', actions(openApproval(webApiLabel(`Allow ${capability.name}…`), true))));
      finish();
      return;
    }
    // Without a sign-in there is no account to check: allowed is ready.
    if (!capability.session) {
      root.append(statusRow(`Ready · ${profile.name}`, actions(...changeProfile())));
      finish();
      return;
    }
    const session = lookup.automation.getState().sessions.find((candidate) => candidate.origin === capabilityOrigin(capability) && candidate.profileId === profile.id);
    const key = `${capability.capabilityId}\0${profile.id}`;
    // While it checks, the row of buttons the answer brings is already there (a button's room kept by one not shown), so
    // the block doesn't grow, and the page below it shift, when the answer comes.
    const checking = () => {
      const room = button('Sign out');
      room.classList.add('hvy-web-placeholder');
      room.tabIndex = -1;
      room.setAttribute('aria-hidden', 'true');
      root.append(statusRow('Checking your account…', actions(room, ...changeProfile())));
    };
    if (!session || session.status === 'unknown') {
      if (!probing.has(key)) {
        probing.add(key);
        lookup.automation.probeSession(capability).catch((error: unknown) => {
          problem = errorMessage(error);
        }).finally(sync);
        checking();
        return;
      }
      // The check finished without an answer (the page did not load, or the site answered with an error, which the
      // session keeps): say why, and let the user check again.
      const failure = problem || session?.error;
      if (failure) {
        const again = button('Check again', true);
        again.addEventListener('click', () => {
          problem = '';
          probing.delete(key);
          sync();
        });
        root.append(statusRow('Couldn’t check your account.', actions(again, ...changeProfile())), paragraph(failure, 'hvy-web-error'));
        return;
      }
      checking();
      return;
    }
    probing.delete(key);
    if (session.status === 'signed-in') {
      const signOut = button('Sign out');
      signOut.addEventListener('click', () => void lookup.automation.signOut(capability).finally(sync));
      root.append(statusRow(`Signed in · ${profile.name}`, actions(signOut, ...changeProfile())));
    } else {
      const signIn = button(`Sign in to ${capability.name}`, true);
      signIn.addEventListener('click', () => {
        problem = '';
        void lookup.automation.beginSignIn(capability).catch((error: unknown) => showProblem(errorMessage(error)));
      });
      root.append(statusRow(session.status === 'pending-login' ? 'Finish signing in in the browser window.' : 'Not signed in.', actions(signIn, ...changeProfile())));
    }
    const message = problem || session.error;
    if (message) root.append(paragraph(message, 'hvy-web-error'));
  });
};

/** Why a run waits for a person, by the reason it records. */
const ATTENTION_REASONS: Record<string, string> = {
  'unexpected-page': 'A page doesn’t look as its site setup expects. It may want you to sign in or prove you’re human.',
  challenge: 'The site wants you to prove you’re human.',
  'sign-in-wall': 'The site wants you to sign in.',
  'page-not-ready': 'A page didn’t finish loading.',
  'list-not-there': 'The list isn’t where its setup reads it from, after its steps to get there.',
};

const RUN_STATUS: Record<string, string> = {
  running: 'Collecting',
  'needs-attention': 'Needs your attention',
  done: 'Done',
  stopped: 'Stopped',
  failed: 'Failed',
};

/**
 * An address short enough to scan: the host, and the path's last two parts when it is longer. Its query and fragment
 * stay: on a single-page site the fragment is the page (Gmail's `#label/…`), so two pages differ only there.
 */
function shortAddress(value: string): string {
  const url = new URL(value);
  const parts = url.pathname.split('/').filter(Boolean);
  const path = parts.length > 2 ? `/…/${parts.slice(-2).join('/')}` : url.pathname === '/' ? '' : url.pathname;
  return `${url.host}${path}${url.search}${url.hash}`;
}

/** What a start page is called: its first fixed value (a careers page's company), or its address. */
/** A start page as it is listed: its name, or without one, its address. */
function pageName(_collection: CollectionDefinition, page: StartPage): string {
  return page.name?.trim() || shortAddress(page.url);
}

function items(collection: CollectionDefinition): string {
  return `${collection.itemName?.trim() || 'item'}s`;
}

function setupName(site: CollectionSite): string {
  return `${site.name}${site.from ? ` (${site.from.name} v${site.from.version})` : ''}`;
}

/** What reads an address, in words: its site setup, or a hand-written pattern's name. Null when nothing does. */
function readsWith(collection: CollectionDefinition, url: string): string | null {
  const recognized = recognizeAddress(collection, url);
  return recognized ? (recognized.site ? setupName(recognized.site) : recognized.pattern.name) : null;
}

type CollectionPatch = Partial<Pick<CollectionDefinition, 'startPages' | 'sites' | 'patterns' | 'maxPages' | 'maxItems' | 'stopAtKnownPage' | 'readItemPages' | 'checkTiming' | 'duePagesPerRun'>>;

/** Why the block would refuse a change, checked over the whole configuration as the loader and lint do. */
function checkCollection(ctx: HvyPluginContext, patch: CollectionPatch): string[] {
  const checked = readCollectionBlockConfig({ ...storedSettings(ctx.block), ...patch });
  return checked.ok ? [] : checked.errors;
}

/** Writes a change into the block, after checking it. Returns why it was refused, if it was. */
function saveCollection(ctx: HvyPluginContext, patch: CollectionPatch): string[] {
  const problems = checkCollection(ctx, patch);
  if (!problems.length) storeSettings(ctx, { ...storedSettings(ctx.block), ...patch });
  return problems;
}

/** The block's collection as it is now: a dialog open for a while, or a setup, saves onto the latest. */
function currentCollection(ctx: HvyPluginContext, fallback: CollectionDefinition): CollectionDefinition {
  const current = readCollectionBlockConfig(blockSettings(ctx.block));
  return current.ok ? current.value.collection : fallback;
}

/** An explicit modal: a title, a body to fill, a start page for a refused change's reason, and its buttons' row. */
function openModal(title: string, className: string): { form: HTMLFormElement; body: HTMLElement; errors: HTMLElement; row: HTMLElement; close(): void } {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.setAttribute('role', 'presentation');
  const form = document.createElement('form');
  form.className = `dialog ${className}`;
  form.setAttribute('role', 'dialog');
  form.setAttribute('aria-modal', 'true');
  form.setAttribute('aria-label', title);
  const heading = document.createElement('h2');
  heading.className = 'hvy-web-dialog-title';
  heading.textContent = title;
  const body = document.createElement('div');
  body.className = 'hvy-web-dialog-body';
  const errors = paragraph('', 'hvy-web-error');
  errors.setAttribute('role', 'alert');
  const row = document.createElement('div');
  row.className = 'dialog-actions';
  form.append(heading, body, errors, row);
  backdrop.appendChild(form);
  document.body.appendChild(backdrop);
  const close = () => backdrop.remove();
  // Clicking off the dialog closes it, as the app's own dialogs do: only a press that also started off it, so
  // selecting text in a field and releasing outside keeps it open.
  let pressedOff = false;
  backdrop.addEventListener('pointerdown', (event) => {
    pressedOff = event.target === backdrop;
  });
  backdrop.addEventListener('click', (event) => {
    if (pressedOff && event.target === backdrop) close();
    pressedOff = false;
  });
  return { form, body, errors, row, close };
}

function labelled(text: string, input: HTMLElement, hint?: string): HTMLLabelElement {
  const label = document.createElement('label');
  const name = document.createElement('span');
  name.textContent = text;
  label.append(name, input);
  if (hint) label.append(paragraph(hint, 'hvy-web-page-hint'));
  return label;
}

function textInput(name: string, value = ''): HTMLInputElement {
  const input = document.createElement('input');
  input.className = 'hvy-galaxy-input';
  input.name = name;
  input.value = value;
  return input;
}

/** Inputs for fixed values: what a start page's pages don't show, the same for every item from it. */
function valueInputs(fields: CollectionField[], values: Record<string, string> = {}): { element: HTMLElement; read(): Record<string, string> } {
  const inputs = fields.filter((field) => field.kind === 'text').map((field) => ({ field, input: textInput(`value-${field.id}`, values[field.id] ?? '') }));
  const fieldset = document.createElement('fieldset');
  fieldset.className = 'hvy-web-page-values';
  const legend = document.createElement('legend');
  legend.textContent = 'Defaults';
  fieldset.append(legend, paragraph('Used when the page doesn’t show one.', 'hvy-web-page-hint'));
  for (const { field, input } of inputs) fieldset.append(labelled(field.label, input));
  fieldset.hidden = !inputs.length;
  return {
    element: fieldset,
    read: () => Object.fromEntries(inputs.flatMap(({ field, input }) => (input.value.trim() ? [[field.id, input.value.trim()]] : []))),
  };
}

function withPage(collection: CollectionDefinition, url: string, values: Record<string, string>): StartPage[] {
  return [...collection.startPages, { id: startPageId(collection, url), url, ...(Object.keys(values).length ? { values } : {}) }];
}

/** The last step of adding a start page set up just now: the fields its new setup doesn't read, then the start page. */
function openPageValuesDialog(url: string, fields: CollectionField[], save: (values: Record<string, string>) => string[]): void {
  const { form, body, errors, row, close } = openModal(`Add ${shortAddress(url)}`, 'hvy-web-page-dialog wide-dialog');
  const values = valueInputs(fields);
  body.append(values.element);
  const cancel = button('Cancel');
  cancel.addEventListener('click', close);
  const submit = button('Add', true);
  submit.type = 'submit';
  row.append(cancel, submit);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const problems = save(values.read());
    if (problems.length) errors.textContent = problems.join(' ');
    else close();
  });
  form.querySelector('input')?.focus();
}

/**
 * Sets up a site by pointing at it, on an address. A new setup is named for the address. `finish` saves it (Done);
 * until then nothing is saved, and `check` shows what the block would refuse.
 */
function setUpSiteFor(ctx: HvyPluginContext, collection: CollectionDefinition, url: string, site: CollectionSite | null, finish: (setup: SiteSetup) => string[], options: { itemExample?: boolean } = {}): void {
  const setup = site ?? { id: newSiteId(collection, url), name: shortAddress(new URL('.', url).href) };
  setUpSite({
    collection,
    url,
    ...options,
    site: setup,
    patterns: site ? patternsOf(collection, site.id) : [],
    check: (patterns, settings) => checkCollection(ctx, withSiteSetups(currentCollection(ctx, collection), [{ ...withSettings(setup, settings), patterns }])),
    finish: (patterns, settings) => finish({ ...withSettings(setup, settings), patterns }),
  });
}

/** A site with the settings setup decided: each it leaves unset is removed. */
function withSettings(site: CollectionSite, settings: SiteSetupSettings): CollectionSite {
  const { browse: _browse, keepUrlFragment: _keepUrlFragment, rowKey: _rowKey, ...rest } = site;
  return { ...rest, ...settings };
}

/** Adding a start page nothing reads: set its site up, then the fields the setup doesn't read, then the start page. Cancelling adds nothing. */
function addPageBySettingUp(ctx: HvyPluginContext, collection: CollectionDefinition, url: string): void {
  setUpSiteFor(ctx, collection, url, null, (setup) => {
    const now = currentCollection(ctx, collection);
    const withSetup = { ...now, ...withSiteSetups(now, [setup]) };
    const unread = fieldsNotRead(withSetup, setup.patterns).filter((field) => field.kind === 'text');
    if (!unread.length) return saveCollection(ctx, { ...withSiteSetups(now, [setup]), startPages: withPage(now, url, {}) });
    const problems = checkCollection(ctx, withSiteSetups(now, [setup]));
    if (problems.length) return problems;
    openPageValuesDialog(url, unread, (values) => {
      const latest = currentCollection(ctx, collection);
      return saveCollection(ctx, { ...withSiteSetups(latest, [setup]), startPages: withPage(latest, url, values) });
    });
    return [];
  });
}

function trustworthyAddress(value: string): string | null {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/** A pasted site setup, in a few lines: what it is, what it reads, where, and whether it updates one here. */
function setupPlanText(collection: CollectionDefinition, plan: SiteSetupPaste): HTMLElement {
  const { setup, replaces, pages } = plan;
  const labels = [...new Set(setup.patterns.flatMap((pattern) => pattern.fields.filter((field) => field.kind === 'text').map((field) => field.id)))]
    .map((id) => collection.fields.find((field) => field.id === id)?.label ?? id);
  const change = !replaces
    ? 'Not in this document yet.'
    : !replaces.from || !setup.from
      ? 'Replaces the one in this document.'
      : setup.from.version > replaces.from.version
        ? `Newer than the one in this document (v${replaces.from.version} to v${setup.from.version}).`
        : setup.from.version === replaces.from.version
          ? `Same version as the one in this document (v${replaces.from.version}); it is replaced.`
          : `Older than the one in this document (v${replaces.from.version}); it is replaced with v${setup.from.version}.`;
  const element = document.createElement('div');
  element.className = 'hvy-web-page-setup';
  element.append(
    paragraph(setupName(setup), 'hvy-web-page-name'),
    paragraph(pages.length
      ? `Adds ${pages.length === 1 ? 'the page' : 'the pages'} ${pages.map((page) => shortAddress(page.url)).join(', ')}`
      : setup.pages?.length ? 'Its pages are already here.' : 'Adds no pages.', 'hvy-web-page-hint'),
    paragraph(`Website: ${websitesOf(setup).join(', ')}`, 'hvy-web-page-hint'),
    paragraph(`Reads: ${labels.join(', ') || 'nothing yet'}`, 'hvy-web-page-hint'),
    paragraph(change, 'hvy-web-page-hint'),
  );
  return element;
}

/**
 * "Add from clipboard": a site setup copied from a site (its Copy button) or another document, read from the clipboard
 * and reviewed before anything changes: what each setup reads, on which sites, whether it is new or replaces one here,
 * and whether this collection takes it (the check saving runs). Where the clipboard cannot be read directly, a paste
 * area takes ⌘V instead of a text box. Wrong or broken text adds nothing, and says why.
 */
function openPasteSetupDialog(ctx: HvyPluginContext, collection: CollectionDefinition): void {
  const { body, errors, row, close } = openModal('Add from clipboard', 'hvy-web-page-dialog wide-dialog');
  const review = document.createElement('div');
  review.className = 'hvy-web-page-result';
  review.setAttribute('role', 'status');
  // Where the clipboard cannot be read directly: a place to paste into, not a text box.
  const zone = document.createElement('div');
  zone.className = 'hvy-web-paste-zone';
  zone.tabIndex = 0;
  zone.setAttribute('role', 'button');
  zone.textContent = `Press ${/Mac/.test(navigator.userAgent) ? '⌘V' : 'Ctrl+V'} here to paste the site setup.`;
  zone.hidden = true;
  body.append(review, zone);
  const cancel = button('Cancel');
  cancel.addEventListener('click', close);
  const again = button('Read clipboard again');
  const add = button('Add', true);
  row.append(cancel, again, add);
  let accept: (() => string[]) | null = null;

  const show = (text: string) => {
    review.replaceChildren();
    errors.textContent = '';
    accept = null;
    add.disabled = true;
    add.textContent = 'Add';
    let setups: SiteSetup[] | null;
    try {
      setups = readSiteSetupText(text);
    } catch (error) {
      review.append(paragraph(errorMessage(error), 'hvy-web-error'));
      return;
    }
    if (!setups) {
      review.append(paragraph(trustworthyAddress(text.trim())
        ? 'That’s a page’s address. Use Add a page for it.'
        : 'The clipboard doesn’t have a site setup. Copy one, then paste again.', 'hvy-web-page-hint'));
      return;
    }
    review.append(paragraph('From your clipboard:', 'hvy-web-page-hint'));
    const plansArea = document.createElement('div');
    // Each page it carries, its address and defaults editable: the same setup for another site on the same platform.
    const fieldsNow = currentCollection(ctx, collection);
    const addresses = setups.flatMap((setup, setupIndex) => (setup.pages ?? []).map((page, pageIndex) => {
      const input = textInput(`address-${setupIndex}-${pageIndex}`, page.url);
      input.placeholder = 'https://';
      input.autocomplete = 'off';
      const hint = paragraph('', 'hvy-web-page-hint');
      const unread = fieldsNotRead(fieldsNow, setup.patterns);
      const fields = fieldsNow.fields.filter((field) => unread.includes(field) || page.values?.[field.id] !== undefined);
      const values = valueInputs(fields, page.values);
      const element = document.createElement('div');
      element.className = 'hvy-web-paste-page';
      const address = labelled('Address', input);
      address.append(hint);
      element.append(address, values.element);
      return { setupIndex, pageIndex, original: page.url, input, hint, values, element };
    }));
    const addressesArea = document.createElement('div');
    for (const address of addresses) addressesArea.append(address.element);
    // Everything it holds, for anyone who wants to read it before adding it.
    const details = document.createElement('details');
    details.className = 'hvy-web-paste-details';
    const summary = document.createElement('summary');
    summary.textContent = 'Show details';
    const raw = document.createElement('pre');
    raw.className = 'hvy-web-json';
    details.append(summary, raw);
    const problemsArea = document.createElement('div');
    review.append(plansArea, addressesArea, details, problemsArea);
    const parsed = setups;

    const refresh = () => {
      accept = null;
      add.disabled = true;
      add.textContent = 'Add';
      plansArea.replaceChildren();
      problemsArea.replaceChildren();
      const urls = addresses.map((address) => trustworthyAddress(address.input.value));
      const edited = parsed.map((setup, setupIndex) => (setup.pages ? {
        ...setup,
        pages: setup.pages.map((page, pageIndex) => {
          const at = addresses.findIndex((address) => address.setupIndex === setupIndex && address.pageIndex === pageIndex);
          const url = urls[at] ?? addresses[at].input.value.trim();
          const { name, values: _values, ...rest } = page;
          const values = addresses[at].values.read();
          // Its name is the page it was copied from's: another address goes by its own.
          return { ...rest, ...(name && url === addresses[at].original ? { name } : {}), url, ...(Object.keys(values).length ? { values } : {}) };
        }),
      } : setup));
      const now = currentCollection(ctx, collection);
      const plans = planSiteSetupPaste(now, edited);
      for (const plan of plans) plansArea.append(setupPlanText(now, plan));
      raw.textContent = JSON.stringify(edited, null, 2);
      const merged = { ...now, ...withSiteSetups(now, edited) };
      addresses.forEach((entry, at) => {
        const url = urls[at];
        entry.hint.textContent = !url
          ? 'That isn’t an address.'
          : now.startPages.some((page) => page.url === url)
            ? 'Already one of the pages.'
            : readsWith(merged, url) ? `Reads with: ${readsWith(merged, url)}` : 'This setup doesn’t read this address, so runs will skip it.';
      });
      if (urls.some((url) => !url)) return;
      // Checked as saving checks it: all of it is added, or none.
      const problems = checkCollection(ctx, withSiteSetups(now, edited));
      if (problems.length) {
        problemsArea.append(paragraph(`This collection can’t take it: ${problems.join(' ')}`, 'hvy-web-error'));
        return;
      }
      add.textContent = plans.every((plan) => plan.replaces && !plan.pages.length) ? 'Update' : 'Add';
      accept = () => saveCollection(ctx, withSiteSetups(currentCollection(ctx, collection), edited));
      add.disabled = false;
    };
    for (const entry of addresses) entry.element.addEventListener('input', refresh);
    refresh();
  };
  zone.addEventListener('paste', (event) => {
    event.preventDefault();
    show(event.clipboardData?.getData('text/plain') ?? '');
  });
  const readClipboard = () => readSystemClipboardText().then(show, () => {
    // This host cannot read the clipboard directly: the paste area takes it.
    zone.hidden = false;
    again.textContent = 'Paste again';
    review.replaceChildren(paragraph('Copy a site setup, then paste it below.', 'hvy-web-page-hint'));
    zone.focus();
  });
  again.addEventListener('click', () => {
    if (zone.hidden) void readClipboard();
    else zone.focus();
  });
  add.addEventListener('click', () => {
    if (!accept) return;
    const problems = accept();
    if (problems.length) errors.textContent = problems.join(' ');
    else close();
  });
  add.disabled = true;
  void readClipboard();
}

/**
 * Add a page: its address. An address a setup reads asks only for the fields that setup doesn't read; one nothing
 * reads goes on to setting its site up. Cancelling at any point adds nothing. Site setups come in through Add from
 * clipboard.
 */
function openAddPageDialog(ctx: HvyPluginContext, collection: CollectionDefinition): void {
  const { form, body, errors, row, close } = openModal('Add a page', 'hvy-web-page-dialog wide-dialog');
  const input = textInput('address');
  input.placeholder = 'https://';
  input.autocomplete = 'off';
  const result = document.createElement('div');
  result.className = 'hvy-web-page-result';
  result.setAttribute('role', 'status');
  let values = valueInputs([]);
  body.append(labelled('Address', input, `Paste the address of a list of ${items(collection)}: a careers page, or a search on a job board.`), result, values.element);
  const cancel = button('Cancel');
  cancel.addEventListener('click', close);
  const submit = button('Add', true);
  submit.type = 'submit';
  row.append(cancel, submit);
  let action: (() => string[]) | null = null;

  const update = () => {
    errors.textContent = '';
    result.replaceChildren();
    action = null;
    submit.textContent = 'Add';
    const entered = input.value.trim();
    // A site setup pasted here belongs to Add from clipboard, which reviews it.
    const isSetup = (() => {
      try {
        return readSiteSetupText(entered) !== null;
      } catch {
        return entered.includes('"hvy"');
      }
    })();
    const url = isSetup || !entered ? null : trustworthyAddress(entered);
    const now = currentCollection(ctx, collection);
    const duplicate = url !== null && now.startPages.some((page) => page.url === url);
    const known = url && !duplicate ? recognizeAddress(now, url) : null;
    const recognized = url && !duplicate ? readsWith(now, url) : null;
    const next = valueInputs(known ? fieldsNotRead(now, known.site ? patternsOf(now, known.site.id) : [known.pattern]) : []);
    values.element.replaceWith(next.element);
    values = next;
    if (isSetup) {
      result.append(paragraph('That’s a site setup. Use Add from clipboard for it.', 'hvy-web-page-hint'));
    } else if (entered && !url) {
      result.append(paragraph('That isn’t an address.', 'hvy-web-page-hint'));
    } else if (duplicate) {
      result.append(paragraph('Already one of the pages.', 'hvy-web-page-hint'));
    } else if (url && recognized) {
      result.append(paragraph(`Reads with: ${recognized}`, 'hvy-web-page-hint'));
      action = () => saveCollection(ctx, { startPages: withPage(currentCollection(ctx, collection), url, values.read()) });
    } else if (url && canSetUpSites()) {
      result.append(paragraph(`This site isn’t set up yet. Next, pick an example of one of its ${items(now)}.`, 'hvy-web-page-hint'));
      submit.textContent = 'Set up this site';
      action = () => {
        close();
        addPageBySettingUp(ctx, now, url);
        return [];
      };
    } else if (url) {
      result.append(paragraph('This site isn’t set up yet, so runs will skip it.', 'hvy-web-page-hint'));
      action = () => saveCollection(ctx, { startPages: withPage(currentCollection(ctx, collection), url, {}) });
    }
    submit.disabled = !action;
  };
  input.addEventListener('input', update);
  update();
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!action) return;
    const problems = action();
    if (problems.length) errors.textContent = problems.join(' ');
    else close();
  });
  input.focus();
}

/** Copies a site setup as text, for pasting into another collection. */
function copySetup(collection: CollectionDefinition, siteId: string, control: HTMLButtonElement, errors: HTMLElement): void {
  const setup = siteSetupOf(collection, siteId);
  if (!setup) return;
  navigator.clipboard.writeText(siteSetupText([setup])).then(() => {
    // An icon button: it says so in its label, and shows a check.
    control.title = 'Copied';
    control.setAttribute('aria-label', 'Copied');
    control.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6.5 9 17.5l-5-5"/></svg>';
  }, (error: unknown) => {
    errors.textContent = `Couldn’t copy: ${errorMessage(error)}`;
  });
}

/**
 * A start page: its address and fixed values, and the site setup that reads it (set up again, copy, or remove). Saving
 * checks the whole block's configuration first, so a change that breaks a reference is refused here.
 */
function openPageDialog(ctx: HvyPluginContext, collection: CollectionDefinition, startPage: StartPage): void {
  const { form, body, errors, row, close } = openModal('Edit Page', 'hvy-web-page-dialog hvy-web-edit-page-dialog wide-dialog');
  const name = textInput('name', startPage.name ?? '');
  name.placeholder = shortAddress(startPage.url);
  name.autocomplete = 'off';
  const address = textInput('url', startPage.url);
  address.type = 'url';
  address.required = true;
  const values = valueInputs(collection.fields, startPage.values);
  // Under the address: the site setup that reads it, and what can be done with it.
  const site = recognizeAddress(collection, startPage.url)?.site ?? null;
  const reads = readsWith(collection, startPage.url);
  const setupActions = actions();
  if (canSetUpSites() && (site || !reads)) {
    const again = button(site ? 'Edit Setup' : 'Set up this site');
    again.addEventListener('click', () => {
      close();
      setUpSiteFor(ctx, collection, startPage.url, site, (setup) => saveCollection(ctx, withSiteSetups(currentCollection(ctx, collection), [setup])));
    });
    setupActions.append(again);
  }
  // A site whose list opens items by clicking in their rows can be read by clicking through it, as a person browses.
  const opens = site !== null && patternsOf(collection, site.id).some((pattern) => pattern.role === 'listing' && Boolean((pattern.matcher as { pattern?: { opener?: unknown } } | undefined)?.pattern?.opener));
  let browse = site?.browse === true;
  const item = collection.itemName?.trim() || 'item';
  const browseBox = opens ? fieldset(`${item[0].toUpperCase()}${item.slice(1)} pages`, checkboxRow(`Click through ${items(collection)}`, browse, (on) => {
    browse = on;
  }), paragraph(`Automatically reuses the ${item} page window to visit each ${item} rather treating each ${item} visit as its own page and opening each ${item} page in its own window.`, 'hvy-web-page-hint')) : null;
  // Copy: the whole setup (its list and item pages, and the pages it reads), so in the dialog's corner, apart from
  // what this page alone has.
  if (site) {
    const copy = button('');
    copy.classList.add('icon-button', 'hvy-web-dialog-corner');
    copy.title = 'Copy setup to clipboard';
    copy.setAttribute('aria-label', 'Copy setup to clipboard');
    copy.innerHTML = copyIcon();
    copy.addEventListener('click', () => copySetup(currentCollection(ctx, collection), site.id, copy, errors));
    form.append(copy);
  }
  body.append(
    labelled('Name', name, 'Optional: without a name, the page is listed by its address.'),
    labelled('Address', address),
    paragraph(reads ? `Reads with: ${reads}` : 'Not set up: runs skip this page.', 'hvy-web-page-hint'),
    ...(setupActions.childElementCount ? [setupActions] : []),
    ...(browseBox ? [browseBox] : []),
    values.element,
  );
  // This page's own limits; blank fields use the default limits.
  const limitsBox = document.createElement('fieldset');
  limitsBox.className = 'hvy-web-page-values';
  const limitsLegend = document.createElement('legend');
  limitsLegend.textContent = 'Limits';
  const limits = limitFields(collection, startPage, false);
  limitsBox.append(limitsLegend, paragraph('Leave blank to use the default limits.', 'hvy-web-page-hint'), ...limits.elements);
  body.append(limitsBox, limits.scheduling);
  const removePage = button('Remove page');
  removePage.addEventListener('click', () => {
    // The page's site setup goes with it when it reads no other page here.
    const now = currentCollection(ctx, collection);
    const reader = recognizeAddress(now, startPage.url)?.site;
    const lastRead = reader && startPagesReadBy(now, reader.id).every((page) => page.id === startPage.id);
    const problems = saveCollection(ctx, {
      ...(lastRead ? withoutSiteSetup(now, reader.id) : {}),
      startPages: now.startPages.filter((page) => page.id !== startPage.id),
    });
    if (problems.length) errors.textContent = problems.join(' ');
    else close();
  });
  const cancel = button('Cancel');
  cancel.addEventListener('click', close);
  const submit = button('Confirm', true);
  submit.type = 'submit';
  row.append(removePage, cancel, submit);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const { maxPages: _maxPages, maxItems: _maxItems, stopAtKnownPage: _stopAtKnownPage, checkTiming: _checkTiming, disabled: _disabled, name: _name, ...rest } = startPage;
    const next: StartPage = { ...rest, ...(name.value.trim() ? { name: name.value.trim() } : {}), url: address.value.trim(), values: values.read(), ...limits.read() };
    if (!Object.keys(next.values!).length) delete next.values;
    const now = currentCollection(ctx, collection);
    const sites = site && browse !== (site.browse === true)
      ? now.sites.map((other) => {
        if (other.id !== site.id) return other;
        const { browse: _browse, ...rest } = other;
        return browse ? { ...rest, browse: true as const } : rest;
      })
      : null;
    const problems = saveCollection(ctx, { startPages: now.startPages.map((page) => (page.id === startPage.id ? next : page)), ...(sites ? { sites } : {}) });
    if (problems.length) errors.textContent = problems.join(' ');
    else close();
  });
  address.focus();
}

/**
 * A start page's part of a run, in a line: how far it has got while the run goes (counts only, not the page or item it is
 * on, so the line keeps its size as the run goes), and how it went afterwards.
 */
function pageProgressText(progress: StartPageProgress, items: string, needsYou: boolean): string {
  const listed = `${progress.found} found, ${progress.known} already in the list`;
  // The start page the run is on when it waits for the user: the card below, and the toolbar, say why.
  if (needsYou && (progress.status === 'reading' || progress.status === 'collecting')) return 'Needs you: a page here doesn’t look as expected. Show it from below.';
  switch (progress.status) {
    case 'waiting': return 'Waiting for its turn…';
    case 'reading': return progress.pages ? `Reading the list: page ${progress.pages}, ${listed}` : 'Opening the list…';
    case 'collecting': return `Collecting ${progress.read + 1} of ${progress.toCollect} (${listed})`;
    // What a finished run found, after when it was checked.
    case 'done': return `${progress.collected} new, ${progress.listed ? `${progress.listed} not read yet, ` : ''}${progress.leftUnread ? `${progress.leftUnread} left unread, ` : ''}${progress.known} already in the list, ${progress.problems} with problems (${progress.found} ${items} on ${progress.pages} ${progress.pages === 1 ? 'page' : 'pages'})`;
    case 'stopped': return `Last run stopped after ${progress.read} of ${progress.toCollect}.`;
    case 'failed': return `Last run failed after ${progress.read} of ${progress.toCollect}.`;
  }
}

/**
 * A run's pages with problems, from its summary: each page (a start page by its name, an item by its title from the
 * list) and why it couldn't be read. Its address opens it in the browser window, signed in as the run was, to look at.
 */
function openProblemsDialog(ctx: HvyPluginContext, lookup: DocumentAutomationLookup, collection: CollectionDefinition, run: CollectionRunState): void {
  const count = run.problemPages.length;
  const { body, errors, row, close } = openModal(`${count} ${count === 1 ? 'page' : 'pages'} with problems`, 'hvy-web-page-dialog wide-dialog');
  // Read again, into the block's output: an item on its own page, keeping what its list showed; a start page, collected
  // again. One page retried keeps the dialog open, so the others can be too (each retry is a run of its own, and becomes
  // the block's last); Retry all retries those not retried yet, and closes it. Why one couldn't start is said here.
  const sink = lookup.sink(collection.capabilityId);
  const retried = new Set<CollectionProblem>();
  const retry = (problems: CollectionProblem[], then: () => void) => {
    if (!sink) return;
    const latest = currentCollection(ctx, collection);
    const items = problems.filter((problem) => problem.kind === 'item').map(({ url, values, siteId }) => ({ url, ...(values ? { values } : {}), ...(siteId ? { siteId } : {}) }));
    const pages = problems.filter((problem) => problem.kind === 'start-page').map((problem) => problem.url);
    try {
      if (items.length) lookup.automation.extractItems(latest, items, sink);
      if (pages.length) lookup.automation.startCollection(latest, sink, pages);
      for (const problem of problems) retried.add(problem);
      then();
    } catch (error) {
      errors.textContent = errorMessage(error);
    }
  };
  body.append(paragraph('Pages the last run opened and couldn’t read. Open one to look at it, or add it to its site setup as another example, so the next run reads pages like it. Retry reads it again; Retry all, every one not retried yet.', 'hvy-web-page-hint'));
  const list = document.createElement('div');
  list.className = 'hvy-web-problems';
  for (const problem of run.problemPages) {
    const startPage = problem.kind === 'start-page' ? collection.startPages.find((page) => page.url === problem.url) : undefined;
    const entry = document.createElement('div');
    entry.className = 'hvy-web-problem';
    const address = document.createElement('a');
    address.className = 'hvy-web-automation-entry hvy-web-problem-link';
    address.href = problem.url;
    address.textContent = shortAddress(problem.url);
    address.addEventListener('click', (event) => {
      event.preventDefault();
      if (!lookup.automation.openLink(problem.url)) void openExternalUrl(problem.url);
    });
    entry.append(
      paragraph(startPage ? `Start page: ${pageName(collection, startPage)}` : problem.title ?? shortAddress(problem.url), 'hvy-web-automation-entry hvy-web-page-name'),
      address,
      paragraph(problem.problem, 'hvy-web-error'),
    );
    // An item its site setup didn't read (a page laid out differently, or one it didn't cover): pick it as another
    // example, keeping those it has; Done saves the setup.
    const site = problem.kind === 'item' && problem.siteId ? collection.sites.find((candidate) => candidate.id === problem.siteId) : undefined;
    if (site && canSetUpSites()) {
      const addAsExample = () => {
        close();
        setUpSiteFor(ctx, currentCollection(ctx, collection), problem.url, site, (setup) => saveCollection(ctx, withSiteSetups(currentCollection(ctx, collection), [setup])), { itemExample: true });
      };
      // The page with its setup's item page matched against it: how close it came, and which fields failed or overlapped.
      const itemPage = patternsOf(collection, site.id).find((pattern) => pattern.role === 'detail');
      if (itemPage && canShowSiteMatching()) {
        const show = button('Show matching');
        show.classList.add('hvy-web-problem-action');
        show.addEventListener('click', () => showSiteMatching({ url: problem.url, itemName: collection.itemName?.trim() || 'item', pattern: itemPage, addExample: addAsExample }));
        entry.append(show);
      }
      const addExample = button('Add as example');
      addExample.classList.add('hvy-web-problem-action');
      addExample.addEventListener('click', addAsExample);
      entry.append(addExample);
    }
    if (sink) {
      const again = button('Retry');
      again.classList.add('hvy-web-problem-action');
      // Retried, it says so, and can't be retried again from here.
      again.addEventListener('click', () => retry([problem], () => {
        again.textContent = 'Retrying…';
        entry.querySelectorAll('button').forEach((control) => { control.disabled = true; });
      }));
      entry.append(again);
    }
    list.append(entry);
  }
  const retryAll = () => {
    const all = button('Retry all');
    all.addEventListener('click', () => retry(run.problemPages.filter((problem) => !retried.has(problem)), close));
    return all;
  };
  body.append(list);
  const done = button('Close', true);
  done.addEventListener('click', close);
  row.append(...(sink && count > 1 ? [retryAll()] : []), done);
  done.focus();
}

/** Each start page's progress in the latest run that included it. */
function latestPageProgress(runs: CollectionRunState[]): Record<string, { progress: StartPageProgress; problem: string | null; running: boolean; needsYou: boolean }> {
  const latest: Record<string, { progress: StartPageProgress; problem: string | null; running: boolean; needsYou: boolean }> = {};
  for (const run of runs) {
    for (const [pageId, progress] of Object.entries(run.startPages)) {
      latest[pageId] = { progress, problem: run.startPageProblems[pageId] ?? null, running: run.status === 'running' || run.status === 'needs-attention', needsYou: run.status === 'needs-attention' };
    }
  }
  return latest;
}

type Limit = 'maxPages' | 'maxItems' | 'duePagesPerRun';
type Limits = Partial<Record<Limit, number>> & { stopAtKnownPage?: boolean; disabled?: true; checkTiming?: ScheduleTiming };

/**
 * How far a run goes at a page: list pages read, items taken from its list (known ones included), and whether a list page of items already in the list ends it.
 * Apart from those (`scheduling`): how often it is checked, for Fetch due and scheduled jobs (`cadence.ts`), and, for
 * the defaults, how many due pages a Fetch due reads.
 * For the default limits the numbers are required; for a page, a blank field (or "Default") uses the default, which
 * it shows.
 */
function limitFields(collection: CollectionDefinition, current: Limits, defaults: boolean): { elements: HTMLElement[]; scheduling: HTMLFieldSetElement; read(): Limits } {
  const input = (limit: Limit) => {
    const field = textInput(limit, current[limit] === undefined ? '' : String(current[limit]));
    field.type = 'number';
    field.min = '1';
    // The bounds the block's configuration allows.
    field.max = String(LIMIT_BOUNDS[limit]);
    field.required = defaults;
    if (!defaults) field.placeholder = `${collection[limit]} (default)`;
    return field;
  };
  const pages = input('maxPages');
  const itemCount = input('maxItems');
  const perRun = input('duePagesPerRun');
  const capitalized = `${items(collection).charAt(0).toUpperCase()}${items(collection).slice(1)}`;
  const stopText = `Stop at a list page of ${items(collection)} already in the list`;
  const stopHint = 'For lists with the newest first: the pages after it are older.';
  const numbers = () => Object.fromEntries(([['maxPages', pages], ['maxItems', itemCount], ...(defaults ? [['duePagesPerRun', perRun]] as const : [])] as const)
    .flatMap(([limit, field]) => (field.value.trim() ? [[limit, Number(field.value)]] : [])));
  const elements = [
    labelled('Pages to read', pages, 'The page itself, then each Next.'),
    labelled(`${capitalized} to read`, itemCount, `The first this many on the list, ${items(collection)} already in it included.`),
  ];
  // How often a page is checked: only Fetch due and scheduled jobs go by it (Fetch reads every page ticked).
  const scheduling = document.createElement('fieldset');
  scheduling.className = 'hvy-web-page-values';
  const schedulingLegend = document.createElement('legend');
  schedulingLegend.textContent = 'Scheduling';
  // A page disabled: fetching everything skips it (scheduled jobs, scripts, AI tools); it can still be chosen in the table.
  let disabled = current.disabled === true;
  const disable = checkboxRow('Disable', disabled, (checked) => {
    disabled = checked;
  });
  // When a page is checked, with the control a scheduled job uses: every so long, or at a time of day; a page may keep
  // the default. Drawn again as it changes (every and at show different fields).
  let check: ScheduleTiming | undefined = defaults ? collection.checkTiming : current.checkTiming;
  const checkRow = document.createElement('div');
  checkRow.className = 'hvy-web-check-timing';
  const drawCheck = () => checkRow.replaceChildren(timingInput('Check', check, (timing) => {
    check = timing ?? (defaults ? collection.checkTiming : undefined);
    drawCheck();
  }, defaults ? {} : { fallback: collection.checkTiming }));
  drawCheck();
  const checkLabel = document.createElement('span');
  checkLabel.textContent = 'Check';
  const checkField = document.createElement('div');
  checkField.className = 'hvy-web-check-field';
  checkField.append(checkLabel, checkRow);
  scheduling.append(
    schedulingLegend,
    paragraph('For Fetch due and scheduled jobs: a page is due again once its time comes after it was last checked.', 'hvy-web-page-hint'),
    checkField,
    ...(defaults
      ? [labelled('Due pages per run', perRun, 'Fetch due reads at most this many, the most overdue first.')]
      : [disable, paragraph('Scheduled jobs, scripts, and AI tools skip it. Choosing it in the table still fetches it.', 'hvy-web-page-hint')]),
  );
  const ownDisabled = (): { disabled?: true } => (!defaults && disabled ? { disabled: true } : {});
  const checked = (): { checkTiming?: ScheduleTiming } => (check ? { checkTiming: check } : {});
  if (defaults) {
    const stop = document.createElement('input');
    stop.type = 'checkbox';
    stop.className = 'hvy-galaxy-input';
    stop.name = 'stopAtKnownPage';
    stop.checked = current.stopAtKnownPage === true;
    const stopLabel = document.createElement('label');
    stopLabel.className = 'checkbox-row hvy-web-checkbox';
    const stopName = document.createElement('span');
    stopName.textContent = stopText;
    stopLabel.append(stop, stopName);
    return { elements: [...elements, stopLabel, paragraph(stopHint, 'hvy-web-page-hint')], scheduling, read: () => ({ ...numbers(), stopAtKnownPage: stop.checked, ...checked() }) };
  }
  // A page follows the default, or sets its own either way.
  const choice = document.createElement('select');
  choice.className = 'hvy-galaxy-select';
  choice.name = 'stopAtKnownPage';
  for (const [value, text] of [['', `Default (${collection.stopAtKnownPage ? 'stop' : 'keep going'})`], ['true', 'Stop'], ['false', 'Keep going']]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = text;
    option.selected = value === (current.stopAtKnownPage === undefined ? '' : String(current.stopAtKnownPage));
    choice.append(option);
  }
  const choiceLabel = document.createElement('label');
  const choiceName = document.createElement('span');
  choiceName.textContent = `At a list page of ${items(collection)} already in the list`;
  choiceLabel.append(choiceName, choice, paragraph(stopHint, 'hvy-web-page-hint'));
  return {
    elements: [...elements, choiceLabel],
    scheduling,
    read: () => ({ ...numbers(), ...(choice.value ? { stopAtKnownPage: choice.value === 'true' } : {}), ...ownDisabled(), ...checked() }),
  };
}

/** A page's own limits, in words, or nothing when it uses the defaults. */
function ownLimitsText(collection: CollectionDefinition, page: StartPage): string | null {
  const parts = [
    ...(page.maxPages !== undefined ? [`${page.maxPages} ${page.maxPages === 1 ? 'page' : 'pages'}`] : []),
    ...(page.maxItems !== undefined ? [`${page.maxItems} ${items(collection)}`] : []),
    ...(page.stopAtKnownPage !== undefined ? [page.stopAtKnownPage ? 'stops at a page already in the list' : 'keeps going past pages already in the list'] : []),
  ];
  return parts.length ? `Limits: ${parts.join(', ')}` : null;
}

/** "Defaults…": how far a run goes, and how often a page is checked, for each page that doesn't set its own; saved into the block. */
function openDefaultLimitsDialog(ctx: HvyPluginContext, collection: CollectionDefinition): void {
  const { form, body, errors, row, close } = openModal('Defaults', 'hvy-web-limits-dialog');
  const limits = limitFields(collection, collection, true);
  body.append(paragraph('For each page that doesn’t set its own.', 'hvy-web-page-hint'), ...limits.elements, limits.scheduling);
  const cancel = button('Cancel');
  cancel.addEventListener('click', close);
  const save = button('Confirm', true);
  save.type = 'submit';
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const problems = saveCollection(ctx, limits.read());
    if (problems.length) errors.textContent = problems.join(' ');
    else close();
  });
  row.append(cancel, save);
  limits.elements[0].querySelector('input')?.focus();
}

/**
 * Where a run looks: the block's start pages, as a table. Each row has a tick choosing it for Fetch and Fetch due (not
 * saved; every page not disabled until some are chosen), what reads it, how its last run went (or that it has none), opening it, and editing it. Above it: collecting the
 * pages ticked, adding a page or a pasted site setup, the defaults (on the right), and whether a run reads each
 * item's own page. `collectPages` is null without an output to collect into, and `openPage` until the block has a
 * browser profile. Stop is always there, beside Fetch, and enabled while a run is going (`stop` stops them), so a run
 * starting or ending never moves what is below the block.
 */
function pagesSection(ctx: HvyPluginContext, collection: CollectionDefinition, runs: CollectionRunState[], collectPages: ((pages: StartPage[]) => void) | null, openPage: ((page: StartPage) => void) | null, stop: (() => void) | null, selection: { chosen: Set<string> | null; choose(next: Set<string>): void }): HTMLElement {
  const progressByPage = latestPageProgress(runs);
  const busy = runs.some((run) => run.status === 'running' || run.status === 'needs-attention');
  // The pages ticked: chosen in the table (not saved), or every page not disabled until some are.
  const isChosen = (page: StartPage) => (selection.chosen ? selection.chosen.has(page.id) : !page.disabled);
  const included = collection.startPages.filter(isChosen);
  const section = document.createElement('section');
  section.className = 'hvy-web-pages';
  section.setAttribute('aria-label', 'Pages to look at');
  const title = document.createElement('h3');
  title.className = 'hvy-web-pages-title';
  title.textContent = 'Pages to look at';

  // The bar: what acts on the pages ticked, and on the block, then the default limits on the right.
  const collect = button(`Fetch ${items(collection)}${included.length ? ` (${included.length})` : ''}`, true);
  collect.title = 'Fetches from the pages ticked.';
  collect.disabled = !collectPages || busy || !included.some((page) => readsWith(collection, page.url));
  collect.addEventListener('click', () => collectPages?.(included.filter((page) => readsWith(collection, page.url))));
  // The pages ticked that are due, the most overdue first, as many as a run takes (`cadence.ts`).
  const due = duePages(collection, included.filter((page) => readsWith(collection, page.url)), Date.now());
  const fetchDue = button(`Fetch due${due.length ? ` (${due.length})` : ''}`);
  fetchDue.title = `Fetches from the pages ticked that are due: each is checked ${timingText(collection.checkTiming)} unless it sets its own, at most ${collection.duePagesPerRun} a run.`;
  fetchDue.disabled = !collectPages || busy || !due.length;
  fetchDue.addEventListener('click', () => collectPages?.(due));
  const stopRuns = button('Stop');
  stopRuns.disabled = !stop;
  stopRuns.addEventListener('click', () => stop?.());
  const add = button('+ Add a page');
  add.addEventListener('click', () => openAddPageDialog(ctx, collection));
  // A site setup copied from a site or another document: read from the clipboard and reviewed before it is added.
  const paste = button('Add from clipboard');
  paste.addEventListener('click', () => openPasteSetupDialog(ctx, collection));
  // How far a run goes at each page that doesn't set its own limits.
  const limits = button('Defaults…');
  limits.title = `Default limits: ${collection.maxPages} ${collection.maxPages === 1 ? 'page' : 'pages'} and ${collection.maxItems} ${items(collection)} from each page${collection.stopAtKnownPage ? ', stopping at a list page already in the list' : ''}, checked ${timingText(collection.checkTiming)}, ${collection.duePagesPerRun} due pages a run.`;
  limits.addEventListener('click', () => openDefaultLimitsDialog(ctx, collection));
  const bar = document.createElement('div');
  bar.className = 'hvy-web-pages-bar';
  bar.append(actions(collect, fetchDue, stopRuns, add, paste), actions(limits));

  // Whether a run reads each item's page as its list is read, or lists them for their pages to be read when chosen.
  const itemPages = checkboxRow(`Visit and read each ${collection.itemName?.trim() || 'item'}'s page`, collection.readItemPages !== false, (on) => {
    saveCollection(ctx, { readItemPages: on ? undefined : false });
  });
  itemPages.classList.add('hvy-web-page-include');
  section.append(
    title,
    bar,
    itemPages,
    paragraph(`Follows the link to each ${collection.itemName?.trim() || 'item'}'s page and extracts additional info.`, 'hvy-web-page-hint'),
  );
  if (!collection.startPages.length) {
    section.append(paragraph('No pages yet.'));
    return section;
  }

  // The table: not table/tr/td, which the reader styles inside a document block as prose.
  const table = document.createElement('div');
  table.className = 'hvy-web-pages-table';
  table.setAttribute('role', 'table');
  table.setAttribute('aria-label', 'Pages to look at');
  const cell = (className: string, ...children: Array<HTMLElement | string>) => {
    const created = document.createElement('div');
    created.className = `hvy-web-pages-cell ${className}`;
    created.setAttribute('role', 'cell');
    created.append(...children);
    return created;
  };
  const row = (...cells: HTMLElement[]) => {
    const created = document.createElement('div');
    created.className = 'hvy-web-pages-row';
    created.setAttribute('role', 'row');
    created.append(...cells);
    return created;
  };
  const tick = (checked: boolean, label: string, onChange: (checked: boolean) => void) => {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'hvy-galaxy-input';
    box.checked = checked;
    box.setAttribute('aria-label', label);
    box.addEventListener('change', () => onChange(box.checked));
    return box;
  };
  // Every page ticked, or none; part ticked shows as such. Choosing, not a setting: nothing is saved.
  const all = tick(included.length === collection.startPages.length, 'Choose every page', (on) => {
    selection.choose(new Set(on ? collection.startPages.map((page) => page.id) : []));
  });
  all.indeterminate = included.length > 0 && included.length < collection.startPages.length;
  const heading = row(cell('hvy-web-pages-tick', all), cell('hvy-web-pages-head', 'Page'), cell('hvy-web-pages-head', 'Status'), cell('hvy-web-pages-head', ''));
  heading.classList.add('hvy-web-pages-heading');
  table.append(heading);
  for (const page of collection.startPages) {
    const recognized = recognizeAddress(collection, page.url);
    const reads = readsWith(collection, page.url);
    const name = pageName(collection, page);
    const latest = progressByPage[page.id];
    const include = tick(isChosen(page), `Choose ${name}`, (on) => {
      const next = new Set(collection.startPages.filter(isChosen).map((candidate) => candidate.id));
      if (on) next.add(page.id);
      else next.delete(page.id);
      selection.choose(next);
    });
    // Its name, its address on hover; its address and setup are in Edit. Said here only what needs doing: not set up.
    const title = paragraph(name, 'hvy-web-automation-entry hvy-web-page-name');
    title.title = page.url;
    const about = [
      title,
      ...(reads ? [] : [paragraph('Not set up', 'hvy-web-page-hint')]),
      ...(ownLimitsText(collection, page) ? [paragraph(ownLimitsText(collection, page)!, 'hvy-web-page-hint')] : []),
    ];
    // Its status: a run under way, a problem from the last run, or when it was checked (saved with the page), with what
    // a run since the app started found there; then when it's next due.
    const now = Date.now();
    const status = latest?.problem
      ? paragraph(`Couldn’t read this page. ${latest.problem}`, 'hvy-web-error')
      : latest && latest.progress.status !== 'done'
        ? progressLine(pageProgressText(latest.progress, items(collection), latest.needsYou), latest.needsYou ? 'hvy-web-page-progress hvy-web-page-needs-you' : latest.running ? 'hvy-web-page-progress' : 'hvy-web-page-hint')
        : paragraph(`${checkedText(page, now)}${latest ? ` · ${pageProgressText(latest.progress, items(collection), false)}` : ''}`, 'hvy-web-page-hint');
    const schedule = paragraph(page.disabled ? 'Disabled: fetching everything skips it' : scheduleText(collection, page, now), 'hvy-web-page-hint');
    const edit = button('Edit');
    edit.setAttribute('aria-label', `Edit ${name}`);
    edit.addEventListener('click', () => openPageDialog(ctx, collection, page));
    // Setting a page up for runs: the page in its own window, as a person sees it, in the block's browser profile and
    // with nothing of Galaxy's in it, to sign in, pass a check that you're human, or accept its cookies. Runs use what
    // was done there, as they share the profile.
    const open = button('Open page');
    open.setAttribute('aria-label', `Open ${name}`);
    open.title = openPage ? OPEN_PAGE_HINT : 'Choose a browser profile first.';
    open.disabled = !openPage;
    open.addEventListener('click', () => openPage?.(page));
    const controls = actions(open, edit);
    if (canSetUpSites() && (!reads || (latest?.problem && recognized?.site))) {
      const site = recognized?.site ?? null;
      const fix = button(site ? 'Fix' : 'Set up this site', true);
      fix.setAttribute('aria-label', `${site ? 'Fix' : 'Set up'} ${name}`);
      fix.addEventListener('click', () => setUpSiteFor(ctx, collection, page.url, site, (setup) => saveCollection(ctx, withSiteSetups(currentCollection(ctx, collection), [setup]))));
      controls.prepend(fix);
    }
    table.append(row(cell('hvy-web-pages-tick', include), cell('hvy-web-pages-page', ...about), cell('hvy-web-pages-run', status, schedule), cell('hvy-web-pages-actions', controls)));
  }
  section.append(table);
  return section;
}

const collectionView: HvyPluginFactory = (ctx) => {
  // Why collecting one start page could not start, shown until the next try.
  let problem = '';
  // The pages chosen in the table, by id: what Fetch and Fetch due act on. Not saved; until chosen, every page not
  // disabled (null).
  let chosen: Set<string> | null = null;
  return reader(ctx, (root, lookup, sync) => {
    const result = readCollectionBlockConfig(blockSettings(ctx.block));
    if (!result.ok) {
      root.append(paragraph(result.errors.join(' '), 'hvy-web-error'));
      return;
    }
    const collection = result.value.collection;
    const runs = lookup.automation.getState().runs.filter((candidate) => candidate.capabilityId === collection.capabilityId);
    const run = runs.at(-1);
    // The pages ticked, into the block's output, as collecting everything does. The sink is opened when used: the
    // reader draws again with every change to the document.
    const output = Boolean(result.value.output);
    const collectPages = output ? (pages: StartPage[]) => {
      problem = '';
      try {
        lookup.automation.startCollection(collection, lookup.sink(collection.capabilityId)!, pages.map((page) => page.url));
      } catch (error) {
        problem = errorMessage(error);
      }
      sync();
    } : null;
    const profile = readerProfile(ctx, lookup);
    const openPage = profile.profile ? (page: StartPage) => {
      lookup.automation.openLink(page.url);
    } : null;
    const running = runs.filter((candidate) => candidate.status === 'running');
    const stop = running.length ? () => {
      for (const candidate of running) lookup.automation.stopCollection(candidate.runId);
    } : null;
    root.append(heading(collection.name), ...profileLine(ctx, lookup, profile), pagesSection(ctx, collection, runs, collectPages, openPage, stop, { chosen, choose: (next) => { chosen = next; sync(); } }));
    if (problem) root.append(paragraph(problem, 'hvy-web-error'));
    if (!run) return;
    // Which run this is: of one page, by its name; of several, how many; or items read on their own pages.
    const runPages = Object.keys(run.startPages).flatMap((id) => collection.startPages.filter((page) => page.id === id));
    const which = runPages.length === 1 ? pageName(collection, runPages[0]) : runPages.length ? `${runPages.length} pages` : `${items(collection)} read on their own pages`;
    const summary = status(`Last run (${which}): ${RUN_STATUS[run.status].toLowerCase()}, ${run.collected} new, ${run.listed ? `${run.listed} not read yet, ` : ''}${run.leftUnread ? `${run.leftUnread} left unread as this document asks, ` : ''}${run.skipped} already in the list, `);
    if (run.problemPages.length) {
      // The pages it couldn't read, and why, in a dialog.
      const problems = document.createElement('button');
      problems.type = 'button';
      problems.className = 'hvy-web-link-button';
      problems.textContent = `${run.problems} with problems`;
      problems.addEventListener('click', () => openProblemsDialog(ctx, lookup, collection, run));
      summary.append(problems, '.');
    } else {
      summary.append(`${run.problems} with problems.`);
    }
    root.append(summary);
    // A run that read only lists: the pages of the items it listed, read now, keeping what their lists showed.
    if (run.listedItems.length && output && run.status !== 'running' && run.status !== 'needs-attention') {
      const read = button(`Read ${run.listedItems.length === 1 ? 'its page' : 'their pages'}`);
      read.addEventListener('click', () => {
        problem = '';
        try {
          lookup.automation.extractItems(collection, run.listedItems, lookup.sink(collection.capabilityId)!);
        } catch (error) {
          problem = errorMessage(error);
        }
        sync();
      });
      root.append(actions(read));
    }
    if (run.status === 'needs-attention' && run.attention) {
      // The page in its own window, as you would see it; Show is the window collecting it, Galaxy's scripts and all.
      const open = button('Open page', true);
      open.title = 'Opens the page as you would see it, to sign in, pass a check that you’re human, or accept its cookies. Retry loads it again.';
      open.addEventListener('click', () => void lookup.automation.openAttentionPage(run.runId));
      const show = button('Show');
      show.addEventListener('click', () => void lookup.automation.showAttention(run.runId));
      const retry = button('Retry');
      retry.addEventListener('click', () => lookup.automation.resumeAttention(run.runId));
      // Let go: the page is reported with the run's problems (and can be read again later), and the run carries on.
      const skip = button('Skip');
      skip.addEventListener('click', () => lookup.automation.skipAttention(run.runId));
      const stop = button('Stop');
      stop.addEventListener('click', () => lookup.automation.stopCollection(run.runId));
      // An item's page that is fine, only laid out differently: added to its site setup as another example, as from the
      // run's problems. The run lets it go first (it is reported, and can be retried once the setup reads it), so the
      // setup has the site's worker.
      const { url, siteId } = run.attention;
      const site = siteId ? collection.sites.find((candidate) => candidate.id === siteId) : undefined;
      const addExample = site && canSetUpSites() ? [button('Add as example')] : [];
      addExample[0]?.addEventListener('click', () => {
        lookup.automation.skipAttention(run.runId);
        setUpSiteFor(ctx, currentCollection(ctx, collection), url, site!, (setup) => saveCollection(ctx, withSiteSetups(currentCollection(ctx, collection), [setup])), { itemExample: true });
      });
      root.append(needsYouNotice(
        lookup,
        `${run.runId}\0${run.attention.workerId}\0${url}`,
        paragraph(`${ATTENTION_REASONS[run.attention.reason] ?? 'This page needs you.'}${run.attention.detail ? ` ${run.attention.detail}` : ''} (${new URL(url).host}) Open it, deal with it there, and press Retry.${addExample.length ? ' If nothing looks wrong, you can try adding it as an example.' : ''}`),
        actions(open, show, retry, skip, ...addExample, stop),
      ));
    }
    if (run.error) root.append(paragraph(run.error, 'hvy-web-error'));
  });
};

const PAUSE_REASONS: Record<string, string> = {
  not_authenticated: 'Paused until you sign in again.',
  not_authorized: 'Paused until the service is allowed in this file.',
  no_profile: 'Paused until a browser profile is chosen for this file.',
  paused: 'Paused.',
};

const queueView: HvyPluginFactory = (ctx) => reader(ctx, (root, lookup, sync) => {
  const result = readQueueBlockConfig(blockSettings(ctx.block));
  if (!result.ok) {
    root.append(paragraph(result.errors.join(' '), 'hvy-web-error'));
    return;
  }
  const { queueId } = result.value;
  const queue = lookup.automation.getState().queues[queueId];
  if (!queue) return;
  const count = (statuses: QueueEntry['status'][]) => queue.entries.filter((entry) => statuses.includes(entry.status)).length;
  const waiting = count(['queued', 'waiting-retry']);
  const running = count(['running']);
  const failed = queue.entries.filter((entry) => entry.status === 'failed');
  // An idle queue is an implementation detail to readers: it shows only while it has work, is paused, or has failures. In
  // the editor it always shows (its heading and counts), so the block can be found to edit.
  root.hidden = ctx.view !== 'editor' && !queue.paused && !queue.awaitingResume && waiting + running + failed.length === 0;
  if (root.hidden) return;
  root.append(heading(`Queue: ${queueId}`), status(`${waiting} waiting, ${running} running, ${count(['done'])} done, ${failed.length} failed.`));
  const resume = button('Resume', true);
  resume.addEventListener('click', () => {
    lookup.automation.resumeQueue(queueId);
    sync();
  });
  // Stop: what waits is cancelled (a call already sent finishes).
  const stop = button('Stop');
  stop.addEventListener('click', () => {
    lookup.automation.stopQueue(queueId);
    sync();
  });
  const controls = (...first: HTMLButtonElement[]) => actions(...first, ...(waiting > 0 ? [stop] : []));
  // Paused for something only the user can do (sign in, allow, deal with what the service said, or resume after
  // reopening): a notice here, by the queue.
  if (queue.paused && queue.pauseReason === 'response') {
    root.append(needsYouNotice(lookup, `queue\0${queueId}\0response`, paragraph(`Paused: ${queue.pauseMessage ?? 'the service asked to wait.'} Resume once it is dealt with.`), controls(resume)));
  } else if (queue.paused && (queue.pauseReason === 'not_authenticated' || queue.pauseReason === 'not_authorized' || queue.pauseReason === 'no_profile')) {
    root.append(needsYouNotice(lookup, `queue\0${queueId}\0${queue.pauseReason}`, paragraph(PAUSE_REASONS[queue.pauseReason] ?? `Paused (${queue.pauseReason}).`), controls(resume)));
  } else if (queue.paused) {
    root.append(paragraph(PAUSE_REASONS[queue.pauseReason ?? 'paused'] ?? `Paused (${queue.pauseReason}).`), controls(resume));
  } else if (queue.awaitingResume) {
    root.append(needsYouNotice(lookup, `queue\0${queueId}\0reopened`, paragraph('Work from before this file was opened waits until you resume it.'), controls(resume)));
  } else if (waiting + running > 0) {
    const pause = button('Pause');
    pause.addEventListener('click', () => {
      lookup.automation.pauseQueue(queueId);
      sync();
    });
    root.append(controls(pause));
  }
  // Every entry not finished, in the order they run, then those that failed: each can be run next (on its own, while
  // the queue is paused), cancelled, or retried.
  const listed = [
    ...queue.entries.filter((entry) => entry.status === 'running'),
    ...queue.entries.filter((entry) => entry.status === 'queued' || entry.status === 'waiting-retry'),
    ...failed,
  ];
  if (!listed.length) return;
  const held = queue.paused || queue.awaitingResume;
  // Not ul/li: the reader styles those inside a document block as prose lists.
  const list = document.createElement('div');
  list.setAttribute('role', 'list');
  list.className = 'hvy-web-queue-entries';
  for (const entry of listed) {
    const item = document.createElement('div');
    item.setAttribute('role', 'listitem');
    item.className = 'hvy-web-queue-entry';
    const act = (label: string, run: () => void, primary = false) => {
      const control = button(label, primary);
      control.setAttribute('aria-label', `${label}: ${entry.label ?? entry.key}`);
      control.addEventListener('click', () => {
        run();
        sync();
      });
      return control;
    };
    const controls = entry.status === 'running'
      ? []
      : entry.status === 'failed'
        ? [act('Retry', () => lookup.automation.retryQueueEntry(queueId, entry.key)), act('Dismiss', () => lookup.automation.cancelQueueEntry(queueId, entry.key))]
        : [act(held ? 'Run now' : 'Run next', () => lookup.automation.runQueueEntryNext(queueId, entry.key)), act('Cancel', () => lookup.automation.cancelQueueEntry(queueId, entry.key))];
    item.append(
      paragraph(entry.label ?? entry.key, 'hvy-web-automation-entry'),
      paragraph(QUEUE_ENTRY_STATUS[entry.status], 'hvy-web-page-hint'),
      ...(entry.lastError ? [paragraph(entry.lastError, entry.status === 'failed' ? 'hvy-web-error' : 'hvy-web-page-hint')] : []),
      ...(controls.length ? [actions(...controls)] : []),
    );
    list.append(item);
  }
  root.append(list);
});

/** Minutes as the largest whole unit: 360 is 6 hours, 90 is 90 minutes. */
function frequencyParts(minutes: number): [number, 'minutes' | 'hours' | 'days'] {
  if (minutes % 1440 === 0) return [minutes / 1440, 'days'];
  if (minutes % 60 === 0) return [minutes / 60, 'hours'];
  return [minutes, 'minutes'];
}

const FREQUENCY_UNITS = { minutes: 1, hours: 60, days: 1440 } as const;

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** The days in that order, as Date numbers them (0 is Sunday). */
const WEEKDAY_NUMBERS = [1, 2, 3, 4, 5, 6, 0];

/** Whether two timings are the same: the same interval, or the same time on the same days. */
function sameTiming(left: ScheduleTiming, right: ScheduleTiming): boolean {
  if ('every' in left) return 'every' in right && left.every === right.every;
  return 'at' in right && left.at === right.at && [...left.days].sort().join() === [...right.days].sort().join();
}

/**
 * When a job runs: "every [6] [hours]", or "at [2:00 AM]" on the days ticked (none ticked: every day). Told the timing
 * whenever it changes; an interval is never under the minimum. With a `fallback` (a page's checks, the collection's
 * default), it shows the default's value until given its own, and a value the same as the default is the default:
 * told as none of its own (undefined), so it follows the default as that changes.
 */
/** `typing`: told of the number as it's typed, before it's left (a draft, such as the schedule block's, to keep up with). */
export function timingInput(name: string, own: ScheduleTiming | undefined, onChange: (timing: ScheduleTiming | undefined) => void, options: { fallback?: ScheduleTiming; typing?: (timing: ScheduleTiming | undefined) => void } = {}): HTMLElement {
  const { fallback } = options;
  const timing = (own ?? fallback) as ScheduleTiming;
  const settled = (next: ScheduleTiming) => (fallback && sameTiming(next, fallback) ? undefined : next);
  const tell = (next: ScheduleTiming) => onChange(settled(next));
  const row = document.createElement('span');
  row.className = 'hvy-web-schedule-frequency';
  const mode = document.createElement('select');
  mode.className = 'hvy-galaxy-select';
  mode.setAttribute('aria-label', `${name}: every or at`);
  for (const value of ['every', 'at']) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = value;
    option.selected = value === ('every' in timing ? 'every' : 'at');
    mode.append(option);
  }
  // Switched, it starts from the default when that's of the kind chosen; else from a common choice: every 6 hours, or
  // daily at 2:00 AM.
  mode.addEventListener('change', () => {
    const every = mode.value === 'every';
    tell(fallback && every === ('every' in fallback) ? fallback : every ? { every: 360 } : { at: '02:00', days: [] });
  });
  row.append(mode);
  if ('every' in timing) {
    const [count, unit] = frequencyParts(timing.every);
    const value = textInput(`${name}-every`, String(count));
    value.type = 'number';
    value.min = '1';
    value.className = 'hvy-galaxy-input hvy-web-schedule-every';
    value.setAttribute('aria-label', `${name}: how often`);
    const units = document.createElement('select');
    units.className = 'hvy-galaxy-select';
    units.setAttribute('aria-label', `${name}: unit`);
    for (const option of Object.keys(FREQUENCY_UNITS)) {
      const element = document.createElement('option');
      element.value = option;
      element.textContent = option;
      element.selected = option === unit;
      units.append(element);
    }
    const typed = (): ScheduleTiming | null => {
      const next = Number(value.value);
      return Number.isFinite(next) && next > 0 ? { every: Math.max(SCHEDULE_MIN_MINUTES, next * FREQUENCY_UNITS[units.value as keyof typeof FREQUENCY_UNITS]) } : null;
    };
    const changed = () => {
      const next = typed();
      if (next) tell(next);
    };
    value.addEventListener('change', changed);
    if (options.typing) {
      const typing = options.typing;
      value.addEventListener('input', () => {
        const next = typed();
        if (next) typing(settled(next));
      });
    }
    units.addEventListener('change', changed);
    row.append(value, units);
    return row;
  }
  const at = textInput(`${name}-at`, timing.at);
  at.type = 'time';
  at.className = 'hvy-galaxy-input hvy-web-schedule-time';
  at.setAttribute('aria-label', `${name}: time of day`);
  const days = new Set(timing.days);
  const changed = () => {
    if (at.value) tell({ at: at.value, days: [...days] });
  };
  at.addEventListener('change', changed);
  row.append(at);
  // Each day's checkbox before its name; none ticked runs it every day.
  const picker = document.createElement('span');
  picker.className = 'hvy-web-schedule-days';
  picker.title = 'None ticked: every day.';
  WEEKDAY_LABELS.forEach((label, index) => {
    const day = WEEKDAY_NUMBERS[index];
    picker.append(checkboxRow(label, days.has(day), (checked) => {
      if (checked) days.add(day);
      else days.delete(day);
      changed();
    }));
  });
  row.append(picker);
  return row;
}

/**
 * A schedule block (docs/job-search/12-scheduled-jobs.md): its jobs, each turned on or off with how often it runs, and
 * how long Galaxy waits after the user stops using it. Changes are held here until Apply, and Cancel drops them; until
 * then each job's status says what is in effect. What the user chooses is Galaxy's, by the file's path (app settings),
 * not the document's: a document saved nowhere yet has nowhere to keep it.
 */
const scheduleView: HvyPluginFactory = (ctx) => {
  // What the user changed here and hasn't applied: their choices and the wait, edited. Null with nothing changed.
  let draft: Pick<ScheduledDocument, 'choices' | 'idleMinutes'> | null = null;
  return reader(ctx, (root, lookup, sync) => {
    const result = readScheduleBlockConfig(blockSettings(ctx.block));
    if (!result.ok) {
      root.append(paragraph(result.errors.join(' '), 'hvy-web-error'));
      return;
    }
    root.classList.add('hvy-web-schedule');
    const header = document.createElement('div');
    header.className = 'hvy-web-schedule-header';
    header.append(heading('Scheduled jobs'));
    root.append(header);
    // Galaxy keys a document's automation by its file reference (webAutomation/app.ts), which its schedule is kept by.
    const path = lookup.documentPath() as FileKey;
    if (!path) {
      root.append(paragraph('Save this document to turn its jobs on.', 'hvy-web-page-hint'));
      return;
    }
    // What is in effect (or every job off: a document is kept in app settings only once its jobs are set up), and what
    // the controls show: that, with the changes not applied yet.
    const name = runtimeDocumentById(path)?.name ?? '';
    const saved = scheduledFor(scheduledDocuments(), path, name, result.value);
    const shown: ScheduledDocument = draft ? { ...saved, ...draft } : saved;
    // What is in effect, in the header: the job that runs next, its last turn and its next.
    const status = scheduleStatusText(saved, Date.now(), scheduledJobWaitsIn(path));
    if (status) header.append(paragraph(status, 'hvy-web-page-hint hvy-web-schedule-status'));
    // `typing`: a number as it's typed: the draft keeps up, and Cancel and Apply with it, without redrawing the field
    // being typed in (redrawn once it's left), so Apply is ready to click when the typing ends.
    const edit = (next: (document: ScheduledDocument) => ScheduledDocument, typing = false) => {
      const changed = next(draft ? { ...saved, ...draft } : saved);
      const unchanged = JSON.stringify(changed.choices) === JSON.stringify(saved.choices) && changed.idleMinutes === saved.idleMinutes;
      draft = unchanged ? null : { choices: changed.choices, idleMinutes: changed.idleMinutes };
      if (!typing) {
        sync();
        return;
      }
      cancel.disabled = !draft;
      apply.disabled = !draft;
      pending.hidden = !draft;
    };
    const list = document.createElement('div');
    list.setAttribute('role', 'list');
    list.className = 'hvy-web-schedule-jobs';
    for (const job of result.value.jobs) {
      const item = document.createElement('div');
      item.setAttribute('role', 'listitem');
      item.className = 'hvy-web-schedule-job';
      const on = checkboxRow(job.name, shown.choices[job.id]?.on === true, (checked) => edit((document) => withJobOn(document, job.id, checked)));
      const frequency = timingInput(job.name, jobTiming(shown, job.id), (timing) => timing && edit((document) => withJobTiming(document, job.id, timing)), {
        typing: (timing) => timing && edit((document) => withJobTiming(document, job.id, timing), true),
      });
      // Run now: triggered at once, without waiting for idle, as if its button were pressed.
      const run = button('Run now');
      run.classList.add('hvy-web-schedule-run');
      run.setAttribute('aria-label', `Run ${job.name} now`);
      run.addEventListener('click', () => {
        run.disabled = true;
        void runScheduledJobNow(path, job.id).finally(sync);
      });
      const paused = result.value.paused[job.id] ?? result.value.paused['*'];
      item.append(
        on,
        frequency,
        run,
        ...(paused ? [paragraph(`Paused: ${paused}`, 'hvy-web-error hvy-web-schedule-turn')] : []),
      );
      list.append(item);
    }
    root.append(list);
    const idle = textInput('schedule-idle', String(shown.idleMinutes));
    idle.type = 'number';
    idle.min = '1';
    idle.className = 'hvy-galaxy-input hvy-web-schedule-every';
    idle.title = 'A job starts only once you haven’t typed, clicked, or scrolled in Galaxy for this long.';
    const idleTyped = (typing: boolean) => {
      const minutes = Math.round(Number(idle.value));
      if (Number.isFinite(minutes) && minutes >= 1) edit((document) => ({ ...document, idleMinutes: minutes }), typing);
    };
    idle.addEventListener('input', () => idleTyped(true));
    idle.addEventListener('change', () => idleTyped(false));
    const before = document.createElement('span');
    before.textContent = 'Wait until idle';
    const after = document.createElement('span');
    after.textContent = 'min';
    const wait = document.createElement('label');
    wait.className = 'hvy-web-schedule-frequency hvy-web-schedule-idle';
    wait.append(before, idle, after);
    // Apply keeps the changes (onto what is in effect now: a job's turn may have been recorded meanwhile); Cancel drops them.
    const pending = paragraph('Not applied yet', 'hvy-web-page-hint hvy-web-schedule-pending');
    const cancel = button('Cancel');
    cancel.disabled = !draft;
    cancel.addEventListener('click', () => {
      draft = null;
      sync();
    });
    const apply = button('Apply', true);
    apply.disabled = !draft;
    apply.addEventListener('click', () => {
      const applied = draft;
      if (!applied) return;
      // Each job turned on, or whose frequency changed, counts its schedule from now: it runs a frequency later.
      updateScheduledDocuments((documents) => withScheduleChange(documents, path, name, result.value, (document) => withChangesApplied(document, applied, Date.now())));
      draft = null;
      sync();
    });
    // The document's wait (for all its jobs) on the same line as Cancel and Apply.
    const footer = actions(cancel, apply);
    footer.classList.add('hvy-web-schedule-actions');
    pending.hidden = !draft;
    footer.prepend(pending);
    footer.prepend(wait);
    root.append(footer);
  });
};

/** Where an entry in the queue reader's list is. */
const QUEUE_ENTRY_STATUS: Record<QueueEntry['status'], string> = {
  running: 'Running…',
  queued: 'Waiting its turn',
  'waiting-retry': 'Waiting to try again',
  failed: 'Failed',
  done: 'Done',
  cancelled: 'Cancelled',
};

// In the editor, each block's configuration is edited above its reader (which already edits what it can: pages, limits,
// a profile); the Web API block's editor replaces its reader.
const collectionReader: HvyPluginFactory = (ctx) => (ctx.mode === 'editor' ? stacked(collectionSettingsEditor(ctx), collectionView(ctx)) : collectionView(ctx));
const queueReader: HvyPluginFactory = (ctx) => (ctx.mode === 'editor' ? stacked(queueEditor(ctx), queueView(ctx)) : queueView(ctx));
const profileContextReader: HvyPluginFactory = (ctx) => (ctx.mode === 'editor' ? stacked(profileContextEditor(ctx), profileContextView(ctx)) : profileContextView(ctx));
// Its jobs and scripts are edited in plugin.txt; the reader is the same in the editor.
const scheduleReader: HvyPluginFactory = scheduleView;

const plugins = createWebAutomationPlugins({
  webApi: webApiReader,
  collection: collectionReader,
  queue: queueReader,
  profileContext: profileContextReader,
  schedule: scheduleReader,
});
// By id, so adding a plugin never shifts which one an export is (each is registered by its export's name).
const pluginById = (id: string): HvyPlugin => plugins.find((plugin) => plugin.id === id)!;
export const webApiPlugin = pluginById(WEB_API_PLUGIN_ID);
export const webCollectionPlugin = pluginById(WEB_COLLECTION_PLUGIN_ID);
export const queuePlugin = pluginById(QUEUE_PLUGIN_ID);
export const profileContextPlugin = pluginById(WEB_PROFILE_CONTEXT_PLUGIN_ID);
export const similarityPlugin = pluginById(SIMILARITY_PLUGIN_ID);
export const schedulePlugin = pluginById(SCHEDULE_PLUGIN_ID);
