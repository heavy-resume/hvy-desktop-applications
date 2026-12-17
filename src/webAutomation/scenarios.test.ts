import { afterEach, describe, expect, it } from 'vitest';
import { createHvyCliSession, executeHvyCliCommand } from '../../../heavy-file-format/src/cli-core';
import { deserializeDocument, serializeDocument } from '../../../heavy-file-format/src/serialization';
import { createCliItemStore } from './cliItemStore';
import { createRecordSink, DEFAULT_RECORD_SINK_CONFIG } from './recordSink';
import type { CollectedRecord } from './records';
import { LISTING_STORE_CONFIG } from '../test/webAutomation/listingDocument';
import { ANALYSIS_ORIGIN, analysisServiceCapability, analysisServiceManifest, mockAnalysisService, SECOND_ACCOUNT_SESSION, SOURCE_DOCUMENT_PHRASE } from '../test/webAutomation/analysisService';
import { buildSearchDocument } from '../test/webAutomation/listingDocument';
import { readWebAutomationBlocks } from './documentBlocks';
import { blockSettings, settingsText, storedSettings } from './blockSettings';
import { loadPublishedService, PUBLISHED_SERVICES_OFF, publishedServices } from './serviceManifests';
import { readWebApiBlockConfig, WEB_API_PLUGIN_ID, WEB_COLLECTION_PLUGIN_ID } from './configs';
import { createMockFlow, DOCUMENT_PATH, EVALUATE_QUEUE, mockQueueBlocks, STATUS_QUEUE, type MockFlow } from '../test/webAutomation/flow';
import { ignoredProfileContexts } from './profileContexts';
import { SESSION_CHECK_TIMEOUT_MS } from './session';
import { readSiteSetupText, siteSetupText } from './siteSetups';
import type { SitePatternDefinition } from './sitePatterns';
import {
  ATS_ORIGIN,
  atsDetailPattern,
  atsListingPattern,
  atsListingWithFramePattern,
  listingCollection,
  LISTING_FIELDS,
  CAREERS_ORIGIN,
  INITRODE_HOSTED_ORIGIN,
  INITRODE_ORIGIN,
  SIDE_PANE_ORIGIN,
  sidePaneDetailPattern,
  sidePaneListingPattern,
  talentSuiteDetailPattern,
  talentSuiteListingPattern,
  VANDELAY_ORIGIN,
  OTHER_ATS_ORIGIN,
  otherAtsDetailPattern,
  otherAtsListingPattern,
  UNKNOWN_ORIGIN,
} from '../test/webAutomation/sites';

const ACME = `${ATS_ORIGIN}/acme/jobs`;
const acmeJob = (slug: string) => `${ATS_ORIGIN}/acme/jobs/${slug}`;

let flow: MockFlow | null = null;

afterEach((context) => {
  if (context.task.result?.state === 'fail' && flow) console.log(`Timeline:\n${flow.print()}`);
  flow = null;
  publishedServices.enabled = false;
});

async function signedInFlow(collection = listingCollection([ACME])): Promise<MockFlow> {
  flow = createMockFlow();
  flow.bindProfiles(collection);
  flow.approve();
  await flow.signIn();
  await flow.completeLogin();
  return flow;
}

describe('mock integration: job search flow', () => {
  it('1. happy path: sign in, collect two pages, evaluate, write results back', async () => {
    flow = createMockFlow();
    const boards = listingCollection([ACME]);
    flow.bindProfiles(boards);
    flow.approve();

    expect((await flow.probe()).status).toBe('signed-out');
    await flow.signIn();
    expect(flow.host.isUserWindowVisible('service')).toBe(true);
    await flow.completeLogin();
    const session = flow.automation.getState().sessions[0];
    expect(session).toMatchObject({ status: 'signed-in' });
    expect(flow.host.isUserWindowVisible('service')).toBe(false);

    const run = await flow.collect(boards);
    expect(run).toMatchObject({ status: 'done', page: 2, collected: 5, problems: 0 });
    const cards = flow.items.list();
    expect(cards.map((card) => card.key).sort()).toEqual(['data-1', 'eng-1', 'eng-2', 'eng-3', 'pm-1'].map(acmeJob).sort());
    expect(flow.item(acmeJob('eng-1'))).toMatchObject({ state: 'ok', provenance: { patternId: 'ats-detail' }, fields: { company: 'Acme', title: 'Senior Engineer' } });
    // Both list pages are read before any job's page, and the run never goes back to a list.
    const timeline = flow.print();
    expect(timeline.indexOf('start-1: page 2, 5 found, 0 already listed')).toBeLessThan(timeline.indexOf('record ok'));
    expect(timeline).not.toContain('← back');
    // Pagination is asked for the page it goes to, which page numbers click.
    expect(timeline).toContain('click next-page for page 2');
    expect(run.startPages['start-1']).toMatchObject({ status: 'done', pages: 2, found: 5, known: 0, toCollect: 5, read: 5, collected: 5, problems: 0, current: null });

    await flow.evaluate([acmeJob('eng-1'), acmeJob('eng-2'), acmeJob('pm-1')]);
    expect(flow.item(acmeJob('eng-1'))?.fields).toMatchObject({ evaluation: 'ready', rating: 'strong' });
    expect(flow.item(acmeJob('eng-2'))?.fields).toMatchObject({ evaluation: 'ready', rating: 'partial' });
    // The service's stored source document is opened when each call runs, and never copied into the queue.
    expect(flow.service.lastSourceText).toContain(SOURCE_DOCUMENT_PHRASE);
    expect(flow.print()).toContain('fetch file storage.mock-storage.test/bucket/source-1');
    expect(flow.listQueue(EVALUATE_QUEUE).every((entry) => !('sourceText' in (entry.input as Record<string, unknown>)))).toBe(true);
    expect(flow.item(acmeJob('pm-1'))?.fields.resultUrl).toMatch(/\/analyses\/analysis-\d$/);
  });

  it('2. re-run: known postings are skipped and user-owned fields survive', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);
    flow!.items.put({ ...flow!.item(acmeJob('eng-1'))!, fields: { ...flow!.item(acmeJob('eng-1'))!.fields, status: 'applied', notes: 'Recruiter call Friday' } });

    const rerun = await flow!.collect(boards);
    expect(rerun).toMatchObject({ status: 'done', collected: 0, skipped: 5 });
    expect(flow!.item(acmeJob('eng-1'))?.fields).toMatchObject({ status: 'applied', notes: 'Recruiter call Friday' });
    const secondRun = flow!.print().split('run-2 started')[1];
    expect(secondRun).not.toContain('→ boards.mock-ats.test/acme/jobs/eng-1');
    expect(secondRun).toContain('skip known https://boards.mock-ats.test/acme/jobs/eng-1');
  });

  it('2b. an item whose page doesn\'t load is that item\'s problem, on its record; the run reads the rest, and Read on it alone says so the same way', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    flow!.host.failNavigation('/acme/jobs/eng-2', 'The page did not finish loading.');
    const run = await flow!.collect(boards);
    expect(run).toMatchObject({ status: 'done', collected: 4, problems: 1 });
    expect(flow!.item(acmeJob('eng-2'))).toMatchObject({ problem: 'Its page didn’t load: The page did not finish loading.' });
    expect(flow!.item(acmeJob('eng-3'))?.fields).toMatchObject({ company: 'Acme' });

    const read = await flow!.extract(boards, acmeJob('eng-2'));
    expect(read).toMatchObject({ status: 'done', error: null, problems: 1 });
    expect(flow!.item(acmeJob('eng-2'))).toMatchObject({ problem: 'Its page didn’t load: The page did not finish loading.' });
  });

  it('3. pattern reuse: a second company on the same ATS needs no setup', async () => {
    const boards = listingCollection([`${ATS_ORIGIN}/globex/jobs`]);
    await signedInFlow(boards);
    const run = await flow!.collect(boards);
    expect(run).toMatchObject({ status: 'done', collected: 2 });
    expect(flow!.item(`${ATS_ORIGIN}/globex/jobs/eng-1`)).toMatchObject({ provenance: { patternId: 'ats-detail' }, fields: { company: 'Globex' } });
  });

  it('4. no pattern: a start page nothing reads is the start page\'s problem, not an item', async () => {
    const boards = listingCollection([`${UNKNOWN_ORIGIN}/openings/7`]);
    await signedInFlow(boards);
    const run = await flow!.collect(boards);
    expect(run).toMatchObject({ status: 'done', collected: 0, problems: 1, startPageProblems: { 'start-1': 'No site setup reads this page (jobs.unknown.test).' } });
    // The summary's "with problems" lists it, and why.
    expect(run.problemPages).toEqual([{ kind: 'start-page', url: `${UNKNOWN_ORIGIN}/openings/7`, title: null, problem: 'No site setup reads this page (jobs.unknown.test).' }]);
    expect(flow!.item(`${UNKNOWN_ORIGIN}/openings/7`)).toBeNull();
  });

  it('4b. a list setup that doesn\'t match: the start page read as one job\'s page is its problem, and no job is written', async () => {
    // The rows set up with one example picked are one page's record, not a list: the list page has no list pattern, and
    // reading it as one job's page finds the first row and no description.
    const { linkFieldId: _link, paginationCommandId: _next, ...rows } = atsListingPattern;
    const boards = listingCollection([ACME], {
      patterns: [{ ...rows, role: 'detail' }, atsDetailPattern],
      fields: LISTING_FIELDS.map((field) => (field.id === 'description' ? { ...field, required: true } : field)),
    });
    await signedInFlow(boards);
    const run = await flow!.collect(boards);
    expect(run).toMatchObject({ status: 'done', collected: 0, problems: 1 });
    const problem = 'It didn’t match its site setup’s list, so it was read as one item’s page: "Description" is missing.';
    expect(run.problemPages).toEqual([{ kind: 'start-page', url: ACME, title: null, problem }]);
    expect(run.startPageProblems).toEqual({ 'start-1': problem });
    expect(flow!.item(ACME)).toBeNull();
  });

  it('4c. where records go isn\'t ready, or a write fails: the run fails with why', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    const written: string[] = [];
    const unopened = await flow!.collect(boards, undefined, {
      open: async () => { throw new Error('Table "jobs" has no column "url" for field "url".'); },
      onRecord: (record) => written.push(record.key),
    });
    // Nothing is read when the records would have nowhere to go.
    expect(unopened).toMatchObject({ status: 'failed', error: 'Table "jobs" has no column "url" for field "url".', page: 0, collected: 0 });
    expect(written).toEqual([]);

    const failedWrite = await flow!.collect(boards, undefined, {
      onRecord: (record) => written.push(record.key),
      close: async () => { throw new Error('The database is locked.'); },
    });
    expect(failedWrite).toMatchObject({ status: 'failed', error: 'The database is locked.', collected: 5 });
    // Each of the five, listed and then read.
    expect(written).toHaveLength(10);
    expect(new Set(written).size).toBe(5);
  });

  it('5. challenge: the run pauses for attention, the user solves it, and the run resumes', async () => {
    const boards = listingCollection([`${ATS_ORIGIN}/initech/jobs`]);
    await signedInFlow(boards);
    const paused = await flow!.collect(boards);
    expect(paused).toMatchObject({ status: 'needs-attention', attention: { reason: 'challenge' } });

    await flow!.showAttention(paused.runId);
    expect(flow!.host.isWorkerVisible(paused.attention!.workerId)).toBe(true);
    flow!.solveChallenge(ATS_ORIGIN);
    const resumed = await flow!.resumeAttention(paused.runId);
    expect(resumed).toMatchObject({ status: 'done', collected: 1, attention: null });
    expect(flow!.host.isWorkerVisible(paused.attention!.workerId)).toBe(false);

    // The clearance lives in the shared profile session, so a later run is not challenged.
    const again = await flow!.collect(listingCollection([`${ATS_ORIGIN}/initech/jobs`]));
    expect(again.status).toBe('done');
  });

  it('5c. challenge, opened as a person sees it: the page in its own window in the run\'s profile, then the worker loads it again', async () => {
    const boards = listingCollection([`${ATS_ORIGIN}/initech/jobs`]);
    await signedInFlow(boards);
    const paused = await flow!.collect(boards);
    expect(paused).toMatchObject({ status: 'needs-attention', attention: { reason: 'challenge' } });

    // UI: "Open page": the page opens in the profile's own window, not the worker's, which stays hidden.
    await flow!.openAttentionPage(paused.runId);
    expect(flow!.host.isUserWindowVisible(paused.profileId)).toBe(true);
    expect(flow!.host.isWorkerVisible(paused.attention!.workerId)).toBe(false);
    flow!.solveChallenge(ATS_ORIGIN);
    // UI: "Resume": the worker loads the page again (it shares the profile, so it is cleared too) and carries on.
    const resumed = await flow!.resumeAttention(paused.runId);
    expect(resumed).toMatchObject({ status: 'done', collected: 1, attention: null });
    const loads = (window: RegExp) => flow!.timeline.filter((line) => window.test(line) && line.endsWith('→ boards.mock-ats.test/initech/jobs')).length;
    expect(loads(/\[host\] user window /)).toBe(1);
    expect(loads(/\[host\] w\d+ /)).toBe(2);
  });

  it('5a. a sign-in screen or human check shown as an ordinary page: the run asks a person, then carries on', async () => {
    const boards = listingCollection([`${ATS_ORIGIN}/wonka/jobs`]);
    await signedInFlow(boards);
    const paused = await flow!.collect(boards);
    expect(paused).toMatchObject({ status: 'needs-attention', attention: { reason: 'unexpected-page', url: `${ATS_ORIGIN}/wonka/jobs/eng-1?utm_source=board` } });
    expect(paused.startPages['start-1']).toMatchObject({ status: 'collecting', read: 0, toCollect: 2 });

    flow!.solveChallenge(ATS_ORIGIN);
    const resumed = await flow!.resumeAttention(paused.runId);
    // Signed in once, the profile's session reads the other job too.
    expect(resumed).toMatchObject({ status: 'done', collected: 2, problems: 0, attention: null });
  });

  it('5a. an item\'s page that only looks different, let go to add it as an example: reported with its site setup, and the run carries on', async () => {
    const boards = listingCollection([`${ATS_ORIGIN}/wonka/jobs`], { patterns: [] });
    await signedInFlow(boards);
    const siteId = 'wonka-ats';
    const setup = flow!.addSiteSetups(boards, { id: siteId, name: 'Mock ATS', patterns: [{ ...atsListingPattern, siteId }, { ...atsDetailPattern, siteId }] });
    const paused = await flow!.collect(setup);
    expect(paused).toMatchObject({ status: 'needs-attention', attention: { reason: 'unexpected-page', siteId } });
    const url = paused.attention!.url;
    // UI: "Add as example": the run reports the page without loading it again, and goes on to the next, which asks too.
    const next = await flow!.skipAttention(paused.runId);
    expect(next).toMatchObject({ status: 'needs-attention', problems: 1, attention: { reason: 'unexpected-page', siteId } });
    expect(next.attention!.url).not.toBe(url);
    expect(next.problemPages).toEqual([expect.objectContaining({ kind: 'item', url, siteId, problem: 'It didn’t look as its site setup expects.' })]);
    expect(await flow!.skipAttention(paused.runId)).toMatchObject({ status: 'done', problems: 2, attention: null });
  });

  it('5b. start pages: one disabled is skipped by collecting everything, and still collects on its own', async () => {
    const globex = `${ATS_ORIGIN}/globex/jobs`;
    const base = listingCollection([ACME, globex]);
    const boards = { ...base, startPages: base.startPages.map((page) => (page.url === globex ? { ...page, disabled: true as const } : page)) };
    await signedInFlow(boards);
    const all = await flow!.collect(boards);
    expect(Object.keys(all.startPages)).toEqual(['start-1']);
    expect(all.startPages['start-1']).toMatchObject({ status: 'done', collected: 5 });
    expect(flow!.item(`${globex}/eng-1`)).toBeNull();

    const one = await flow!.collect(boards, [globex]);
    expect(Object.keys(one.startPages)).toEqual(['start-2']);
    expect(one.startPages['start-2']).toMatchObject({ status: 'done', pages: 1 });
    expect(flow!.item(`${globex}/eng-1`)).toMatchObject({ fields: { company: 'Globex' } });
  });

  it('6. SPA listing: the list is read before its items, so a listing that going back would not restore is never needed again', async () => {
    const boards = listingCollection([`${ATS_ORIGIN}/hooli/jobs`]);
    await signedInFlow(boards);
    const run = await flow!.collect(boards);
    expect(run).toMatchObject({ status: 'done', collected: 2 });
    expect(flow!.print()).not.toContain('← back');
  });

  it('7. quota: a 429 retries with backoff and never creates a second report', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);
    flow!.service.rateLimitNextCreates = 1;

    await flow!.evaluate([acmeJob('eng-1')]);
    expect(flow!.item(acmeJob('eng-1'))?.fields).toMatchObject({ evaluation: 'ready', rating: 'strong' });
    expect(flow!.service.createCalls).toBe(2);
    expect(flow!.service.analyses.size).toBe(1);
    expect(flow!.print()).toMatch(/retry .*eng-1 in \d+s/);
  });

  it('7b. out of credits: the service\'s response rule pauses the queue with what it said, each report waits rather than failing, and Resume goes on once topped up', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);
    flow!.service.outOfCredits = true;

    await flow!.evaluate([acmeJob('eng-1'), acmeJob('eng-2')]);
    expect(flow!.automation.getState().queues[EVALUATE_QUEUE]).toMatchObject({ paused: true, pauseReason: 'response', pauseMessage: 'Not enough credits for this analysis.' });
    expect(flow!.listQueue(EVALUATE_QUEUE).map((entry) => entry.status)).toEqual(['queued', 'queued']);
    // Told once: the other report was not sent to be refused too.
    expect(flow!.service.createCalls).toBe(1);

    flow!.service.outOfCredits = false;
    flow!.automation.resumeQueue(EVALUATE_QUEUE);
    await flow!.settle();
    expect(flow!.item(acmeJob('eng-1'))?.fields.evaluation).toBe('ready');
    expect(flow!.item(acmeJob('eng-2'))?.fields.evaluation).toBe('ready');

    // Out again, and the user gives up on the rest: Stop cancels what waits, and the queue is no longer paused.
    flow!.service.outOfCredits = true;
    await flow!.evaluate([acmeJob('eng-3'), acmeJob('data-1')]);
    expect(flow!.automation.getState().queues[EVALUATE_QUEUE]).toMatchObject({ paused: true, pauseReason: 'response' });
    flow!.automation.stopQueue(EVALUATE_QUEUE);
    await flow!.settle();
    expect(flow!.automation.getState().queues[EVALUATE_QUEUE]).toMatchObject({ paused: false, pauseReason: null, pauseMessage: null });
    expect(flow!.listQueue(EVALUATE_QUEUE).filter((entry) => entry.status === 'queued')).toEqual([]);
    expect(flow!.item(acmeJob('eng-3'))?.fields.evaluation).toBeUndefined();
  });

  it('7c. background work: busy from the first report queued until the last result is handled, once; a queue paused for the user isn\'t, until Resume', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);
    const changes: boolean[] = [];
    flow!.automation.onBusyChange((busy) => changes.push(busy));

    await flow!.evaluate([acmeJob('eng-1'), acmeJob('eng-2')]);
    expect(changes).toEqual([true, false]);
    expect(flow!.item(acmeJob('eng-2'))?.fields.evaluation).toBe('ready');

    // Out of credits: the queue pauses with its report still waiting, and nothing comes until the user acts.
    flow!.service.outOfCredits = true;
    await flow!.evaluate([acmeJob('pm-1')]);
    expect(flow!.automation.getState().queues[EVALUATE_QUEUE]).toMatchObject({ paused: true });
    expect(flow!.automation.isBusy()).toBe(false);
    expect(changes).toEqual([true, false, true, false]);

    flow!.service.outOfCredits = false;
    flow!.automation.resumeQueue(EVALUATE_QUEUE);
    expect(flow!.automation.isBusy()).toBe(true);
    await flow!.settle();
    expect(flow!.item(acmeJob('pm-1'))?.fields.evaluation).toBe('ready');
    expect(changes).toEqual([true, false, true, false, true, false]);
  });

  it('7d. why a background tab keeps its mount (main.ts): destroyed, its plugin approvals go with it, and a queue resumed later is refused', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);

    // Out of credits: the queue pauses for the user, so the document has no background work. Its automation stays open
    // (the tab's session holds the document) while the mount it answers to is destroyed.
    flow!.service.outOfCredits = true;
    await flow!.evaluate([acmeJob('pm-1')]);
    expect(flow!.automation.isBusy()).toBe(false);
    flow!.destroyMount();

    // Resumed with no one switching to the tab (Background activity's Resume, signing in again): the file still allows
    // Web API, but the destroyed mount's approvals are gone.
    flow!.service.outOfCredits = false;
    flow!.automation.resumeQueue(EVALUATE_QUEUE);
    await flow!.settle();
    expect(flow!.automation.getState().queues[EVALUATE_QUEUE]).toMatchObject({ paused: true, pauseReason: 'not_authorized' });
  });

  it('8. sign-out mid-queue: the queue pauses, and signing in again resumes it', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);
    flow!.expireSession();

    await flow!.evaluate([acmeJob('eng-1'), acmeJob('eng-2')]);
    expect(flow!.automation.getState().queues[EVALUATE_QUEUE]).toMatchObject({ paused: true, pauseReason: 'not_authenticated' });
    expect(flow!.automation.getState().sessions[0].status).toBe('signed-out');
    expect(flow!.item(acmeJob('eng-1'))?.fields.evaluation).toBeUndefined();

    await flow!.signIn();
    await flow!.completeLogin();
    await flow!.settle();
    expect(flow!.print()).toContain(`${EVALUATE_QUEUE}: signed in again, resuming`);
    expect(flow!.item(acmeJob('eng-1'))?.fields.evaluation).toBe('ready');
    expect(flow!.item(acmeJob('eng-2'))?.fields.evaluation).toBe('ready');
  });

  it('8b. service not allowed mid-queue: the queue pauses, and allowing it resumes it; one the user paused waits for Resume', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);
    flow!.revokeService();

    await flow!.evaluate([acmeJob('eng-1')]);
    expect(flow!.automation.getState().queues[EVALUATE_QUEUE]).toMatchObject({ paused: true, pauseReason: 'not_authorized' });
    expect(flow!.item(acmeJob('eng-1'))?.fields.evaluation).toBeUndefined();

    flow!.approve();
    await flow!.settle();
    expect(flow!.print()).toContain(`${EVALUATE_QUEUE}: analysis allowed, resuming`);
    expect(flow!.item(acmeJob('eng-1'))?.fields.evaluation).toBe('ready');

    // Paused by the user: allowing the service again leaves it paused.
    flow!.automation.pauseQueue(EVALUATE_QUEUE);
    flow!.approve();
    await flow!.settle();
    expect(flow!.automation.getState().queues[EVALUATE_QUEUE]).toMatchObject({ paused: true, pauseReason: 'paused' });
  });

  it('9a. why a background tab keeps its mount (main.ts): without it, switching back reads the file saved mid-run, and a paused queue waits for Resume', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);
    const release = flow!.host.holdRequests('/api/analyses');
    await flow!.evaluate([acmeJob('eng-1'), acmeJob('eng-2')], { settle: false });
    await flow!.clock.runUntil(() => flow!.listQueue(EVALUATE_QUEUE)[0]?.status === 'running');
    // A scheduled job's checkpoint: its tab saved while the work runs, entries and all.
    flow!.save();
    // The document's script pauses its queues (as FINRA's stop() does); paused, they're no background work, so the app
    // lets the tab's mount go, and the call already sent finishes.
    flow!.automation.pauseQueue(EVALUATE_QUEUE);
    flow!.automation.pauseQueue(STATUS_QUEUE);
    release();
    await flow!.clock.runUntil(() => flow!.listQueue(EVALUATE_QUEUE)[0]?.status === 'done');
    expect(flow!.automation.isBusy()).toBe(false);
    const before = flow!.automation.getState().queues[EVALUATE_QUEUE];

    // Its mount let go, switching to the tab (a due job, on wake) reads it again from its file; the app still holds its queue.
    flow!.closeDocument();
    flow!.openDocument();
    // The pause is the file's (none, as saved mid-run), and the work it saved waits for Resume: "Needs you".
    expect(before).toMatchObject({ paused: true, pauseReason: 'paused', awaitingResume: false });
    expect(flow!.automation.getState().queues[EVALUATE_QUEUE]).toMatchObject({ paused: false, awaitingResume: true });
  });

  it('9. reload: queued work persists and nothing runs until Resume', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);
    await flow!.evaluate([acmeJob('eng-1'), acmeJob('eng-2'), acmeJob('pm-1')], { settle: false });
    flow!.reload();

    await flow!.settle();
    await flow!.advance(10 * 60_000);
    const analysesBeforeResume = flow!.service.analyses.size;
    expect(flow!.automation.getState().queues[EVALUATE_QUEUE]).toMatchObject({ awaitingResume: true });
    expect(flow!.item(acmeJob('eng-2'))?.fields.evaluation).toBeUndefined();

    await flow!.resumeQueue(EVALUATE_QUEUE);
    for (const slug of ['eng-1', 'eng-2', 'pm-1']) expect(flow!.item(acmeJob(slug))?.fields.evaluation).toBe('ready');
    // The interrupted first entry re-sends the same idempotency key, so no report is duplicated.
    expect(flow!.service.analyses.size).toBe(3);
    expect(analysesBeforeResume).toBeLessThanOrEqual(1);
  });

  it('10. concurrency: API calls never wait for a run, two pages share a site and a third waits, different origins run in parallel', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);

    flow!.automation.startCollection(boards, flow!.sink);
    const startedAt = flow!.clock.now();
    let probed = false;
    void flow!.probe().then(() => {
      probed = true;
    });
    await flow!.clock.runUntil(() => probed);
    expect(flow!.clock.now() - startedAt).toBeLessThan(1_000);
    expect(flow!.automation.getState().runs[0].status).toBe('running');
    await flow!.settle();

    // Two workers on one site at once (their loads there take turns: scheduler.test.ts); a third page there waits.
    const sameOrigin = listingCollection([`${ATS_ORIGIN}/globex/jobs`, `${ATS_ORIGIN}/hooli/jobs`, `${ATS_ORIGIN}/wonka/jobs`]);
    flow!.approve();
    await flow!.collect(sameOrigin);
    const shared = flow!.print().split('run-2 started')[1];
    const starts = [...shared.matchAll(/start: Listings: boards\.mock-ats\.test/g)].map((match) => match.index!);
    const firstFinish = shared.indexOf('finish: Listings: boards.mock-ats.test');
    expect(starts).toHaveLength(3);
    expect(starts[1]).toBeLessThan(firstFinish);
    expect(starts[2]).toBeGreaterThan(firstFinish);

    const twoOrigins = listingCollection([`${ATS_ORIGIN}/globex/jobs`, `${OTHER_ATS_ORIGIN}/umbrella/jobs`], { patterns: [otherAtsListingPattern, otherAtsDetailPattern] });
    flow!.approve();
    await flow!.collect(twoOrigins);
    const parallel = flow!.print().split('run-3 started')[1];
    expect(parallel.indexOf('start: Listings: jobs.other-ats.test')).toBeGreaterThan(-1);
    expect(parallel.indexOf('start: Listings: jobs.other-ats.test')).toBeLessThan(parallel.indexOf('finish: Listings'));
    expect(flow!.item(`${OTHER_ATS_ORIGIN}/umbrella/jobs/eng-1`)?.state).toBe('ok');
  });

  it('11. authorization: web plugins are allowed per file, the service is approved at sign-in, and a changed configuration names what changed', async () => {
    flow = createMockFlow();
    const boards = listingCollection([ACME]);
    flow.bindProfiles(boards);
    expect(flow.pluginAuthorization(WEB_COLLECTION_PLUGIN_ID)).toBe('prompt');
    expect(flow.pluginAuthorization(WEB_API_PLUGIN_ID)).toBe('prompt');
    expect(() => flow!.automation.startCollection(boards, flow!.sink)).toThrow(/Allow Web Collection in this file/);
    await expect(flow.probe()).rejects.toMatchObject({ code: 'not_authorized' });
    expect(flow.host.workerIds()).toEqual([]);

    // Allowing the plugin is not enough for a service: what the document does with your account is approved at sign-in.
    flow.authorizePlugin(WEB_API_PLUGIN_ID);
    expect(flow.reviewWebApi()).toMatchObject({ reason: 'first-use' });
    await expect(flow.probe()).rejects.toMatchObject({ code: 'not_authorized' });

    flow.approve();
    expect(flow.pluginAuthorization(WEB_COLLECTION_PLUGIN_ID)).toBe('enabled');
    expect(flow.reviewWebApi()).toMatchObject({ reason: 'authorized' });
    const widened = { ...analysisServiceCapability, endpoints: [...analysisServiceCapability.endpoints, { ...analysisServiceCapability.endpoints[0], id: 'delete-account', method: 'DELETE' as const }] };
    expect(flow.reviewWebApi(widened)).toEqual({ capabilityId: 'analysis', reason: 'capability-changed', changedCategories: ['endpoints'] });

    // The explorer's settings (sites, patterns, following links) only shape what it reads, so changing them asks nothing.
    const run = flow.automation.startCollection({ ...boards, followLinksToOtherSites: true }, flow.sink);
    expect(await flow.stop(run.runId)).toMatchObject({ status: 'stopped' });
  });

  it('12. single posting and stop: one URL is extracted directly, and a stopped run ends cleanly', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    const single = await flow!.extract(boards, `${ATS_ORIGIN}/acme/jobs/eng-1?utm_campaign=mail#apply`);
    expect(single).toMatchObject({ status: 'done', collected: 1 });
    expect(flow!.item(`${ATS_ORIGIN}/acme/jobs/eng-1`)?.provenance.patternId).toBe('ats-detail');

    const challenged = listingCollection([`${ATS_ORIGIN}/initech/jobs`]);
    flow!.approve();
    const paused = await flow!.collect(challenged);
    expect(paused.status).toBe('needs-attention');
    expect(await flow!.stop(paused.runId)).toMatchObject({ status: 'stopped', collected: 0 });
  });

  it('12b. stop while a page is still loading: the run stops at once, not when the page is done', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    const slow = flow!.host.holdNavigation('/acme/jobs/eng-1');
    const run = flow!.automation.startCollection(boards, flow!.sink);
    let loading = false;
    void slow.reached.then(() => { loading = true; });
    await flow!.clock.runUntil(() => loading);
    expect(loading).toBe(true);
    expect(await flow!.stop(run.runId)).toMatchObject({ status: 'stopped' });
    slow.release();
  });

  it('14. side pane: cards open beside the listing, with no navigation to undo', async () => {
    const board = listingCollection([`${SIDE_PANE_ORIGIN}/search`], { patterns: [sidePaneListingPattern, sidePaneDetailPattern] });
    await signedInFlow(board);
    const run = await flow!.collect(board);
    expect(run).toMatchObject({ status: 'done', collected: 2 });
    expect(flow!.item(`${SIDE_PANE_ORIGIN}/view/2`)).toMatchObject({ provenance: { patternId: 'pane-detail' }, fields: { title: 'ML Engineer', company: 'Sidepane Inc' } });
    expect(flow!.print()).toContain('click open-card on card-1');
    expect(flow!.print()).not.toContain('← back');
  });

  it('14b. click through: a site set up to be browsed has each item opened from its list page by a click, before the next page', async () => {
    const opener = { selected: { shape: 'card' } };
    const browsed = (id: string, listing: SitePatternDefinition, detail: SitePatternDefinition) => ({
      id, name: id, browse: true as const,
      patterns: [{ ...listing, siteId: id, matcher: { pattern: { opener }, commands: {} } }, { ...detail, siteId: id }],
    });
    // Listed only: a browsed site's items are read anyway, as its list is.
    const boards = listingCollection([ACME], { patterns: [], readItemPages: false });
    await signedInFlow(boards);
    const setup = flow!.addSiteSetups(boards, browsed('acme-ats', atsListingPattern, atsDetailPattern));
    const run = await flow!.collect(setup);
    expect(run).toMatchObject({ status: 'done', collected: 5, problems: 0 });
    expect(flow!.item(`${ATS_ORIGIN}/acme/jobs/eng-3?utm_source=board`)).toMatchObject({ state: 'ok', fields: { title: 'Frontend Engineer', company: 'Acme' } });
    const timeline = flow!.print();
    expect(timeline).toContain('click open-item-by-click on acme-eng-1');
    expect(timeline).toContain('← back to boards.mock-ats.test/acme/jobs');
    // Back on the list, it is read only as far as the next item's row, not scrolled for every row.
    expect(timeline).toContain('read the first 2 rows of boards.mock-ats.test/acme/jobs');
    // The first page's items are all read before Next.
    expect(timeline.indexOf('click open-item-by-click on acme-pm-1')).toBeLessThan(timeline.indexOf('click next-page'));
    expect(timeline.indexOf('click next-page')).toBeLessThan(timeline.indexOf('click open-item-by-click on acme-eng-3'));

    // A list that isn't there after going back stops the start page there: its problem, the rest still listed.
    const hooli = listingCollection([`${ATS_ORIGIN}/hooli/jobs`], { patterns: [] });
    await signedInFlow(hooli);
    const hooliSetup = flow!.addSiteSetups(hooli, browsed('hooli-ats', atsListingPattern, atsDetailPattern));
    const stopped = await flow!.collect(hooliSetup);
    expect(stopped).toMatchObject({ collected: 1, problems: 1 });
    expect(Object.values(stopped.startPageProblems)).toEqual(['The list wasn’t there after going back from Engineer I.']);
    expect(flow!.item(`${ATS_ORIGIN}/hooli/jobs/eng-2?utm_source=board`)).toMatchObject({ state: 'listed' });

    // A board that opens the item beside its list: each read where it opened, with nothing to go back from. Its item
    // page was set up at another address than the list's, and the pane shows the first item before any click.
    const pane = listingCollection([`${SIDE_PANE_ORIGIN}/search`], { patterns: [] });
    await signedInFlow(pane);
    const { itemCommandId: _itemCommandId, ...cards } = sidePaneListingPattern;
    const elsewhere = { ...sidePaneDetailPattern, appliesTo: [{ target: 'page' as const, host: 'www.sidepane.test', path: '/view/*' }] };
    const paneSetup = flow!.addSiteSetups(pane, browsed('pane', cards, elsewhere));
    expect(await flow!.collect(paneSetup)).toMatchObject({ status: 'done', collected: 2, problems: 0 });
    expect(flow!.item(`${SIDE_PANE_ORIGIN}/view/1`)).toMatchObject({ fields: { title: 'Data Scientist' } });
    expect(flow!.item(`${SIDE_PANE_ORIGIN}/view/2`)).toMatchObject({ fields: { title: 'ML Engineer' } });
    expect(flow!.print()).not.toContain('← back');
  });

  it('15. embedded ATS: a careers page iframe is opened on its own and collected with the ATS patterns', async () => {
    const careers = listingCollection([`${CAREERS_ORIGIN}/careers`], { patterns: [atsListingWithFramePattern, atsDetailPattern] });
    await signedInFlow(careers);
    const run = await flow!.collect(careers);
    expect(run).toMatchObject({ status: 'done', collected: 5 });
    expect(flow!.print()).toContain(`opening frame on its own: ${ATS_ORIGIN}/acme/jobs`);
  });

  it('16. white-labeled platform: fingerprints match on any host; following links off-site is an explorer setting', async () => {
    const platform = listingCollection([`${INITRODE_ORIGIN}/Portal/Jobs.aspx`, `${VANDELAY_ORIGIN}/Portal/Jobs.aspx`], {
      patterns: [talentSuiteListingPattern, talentSuiteDetailPattern],
    });
    await signedInFlow(platform);
    const contained = await flow!.collect(platform);
    expect(contained).toMatchObject({ status: 'done', collected: 2 });
    expect(flow!.item(`${VANDELAY_ORIGIN}/Portal/Job.aspx?id=21`)).toMatchObject({ provenance: { patternId: 'talentsuite-detail' }, fields: { company: 'Vandelay' } });
    expect(flow!.print()).toContain(`skip out of scope ${INITRODE_HOSTED_ORIGIN}/Portal/Job.aspx?id=11`);

    const following = { ...platform, followLinksToOtherSites: true };
    const followed = await flow!.collect(following);
    expect(followed).toMatchObject({ status: 'done', collected: 1, skipped: 2 });
    expect(flow!.item(`${INITRODE_HOSTED_ORIGIN}/Portal/Job.aspx?id=11`)).toMatchObject({ provenance: { patternId: 'talentsuite-detail' }, fields: { company: 'Initrode' } });
  });

  it('18. account change: the service approval is for the profile and configuration, so another account signs in without review', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    expect((await flow!.callEndpoint('profile')).status).toBe(200);

    // UI: "Sign in" as someone else, which the user does knowingly in the site's own login form.
    await flow!.signOut();
    await flow!.signIn();
    await flow!.completeLogin(SECOND_ACCOUNT_SESSION);
    expect(flow!.automation.getState().sessions[0]).toMatchObject({ status: 'signed-in' });
    expect((await flow!.callEndpoint('session')).body).toEqual({ account: { id: 'a-2', name: 'Sam Other' } });
    expect(flow!.reviewWebApi()).toMatchObject({ reason: 'authorized' });
    expect((await flow!.callEndpoint('profile')).status).toBe(200);
  });

  it('19c. setup opens a picked row\'s item as a run does: the list page, then the row\'s link from it', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    const link = `${ATS_ORIGIN}/acme/jobs/eng-2?utm_source=board`;
    const opened = await flow!.openListedItem(ACME, link);
    expect(opened.url).toBe(link);
    const loads = flow!.print().split('\n').filter((line) => line.includes(' → '));
    expect(loads.slice(-2).map((line) => line.split(' → ')[1])).toEqual([expect.stringContaining('/acme/jobs'), expect.stringContaining('/acme/jobs/eng-2')]);
  });

  it('19f. setup Test: fetches the list as a run would, stopped after two items read from their pages, keeping nothing; a page that needs a person is reported, not waited on', async () => {
    const boards = listingCollection([ACME], { patterns: [] });
    await signedInFlow(boards);
    const setup = flow!.addSiteSetups(boards, { id: 'acme-ats', name: 'Mock ATS', patterns: [{ ...atsListingPattern, siteId: 'acme-ats' }, { ...atsDetailPattern, siteId: 'acme-ats' }] });
    const startedAt = flow!.clock.now();
    const read = await flow!.testSetup(setup, ACME, 2);
    // Every row is new to a Test, so the list is read only as far as the two it takes.
    expect(flow!.print()).toMatch(/read the first 2 rows of /);
    expect(read.records.map((record) => record.url.startsWith(`${ATS_ORIGIN}/acme/jobs/`))).toEqual([true, true]);
    // Paced as a run is (the list, then each job, a pause apart): what it reads is what a fetch would.
    expect(flow!.clock.now() - startedAt).toBeGreaterThanOrEqual(1_000);
    expect(read.records.every((record) => record.state === 'ok' && record.values.company === 'Acme' && record.values.title)).toBe(true);
    // Nothing went into the collection's output.
    expect(flow!.items.list()).toEqual([]);
    // A collection whose runs leave item pages for later (read by Visit and read) is still tested on them.
    const listOnly = await flow!.testSetup({ ...setup, readItemPages: false }, ACME, 2);
    expect(listOnly.records.map((record) => [record.state, record.values.company])).toEqual([['ok', 'Acme'], ['ok', 'Acme']]);

    // Wonka's job pages want a sign-in first: with no one to ask, each is reported as its setup didn't expect.
    const wonka = `${ATS_ORIGIN}/wonka/jobs`;
    const wonkaSetup = flow!.addSiteSetups(listingCollection([wonka], { patterns: [] }), { id: 'wonka-ats', name: 'Mock ATS', patterns: [{ ...atsListingPattern, siteId: 'wonka-ats' }, { ...atsDetailPattern, siteId: 'wonka-ats' }] });
    const unread = await flow!.testSetup(wonkaSetup, wonka, 2);
    expect(unread.run).toMatchObject({ status: 'done', problems: 2 });
    expect(unread.records.map((record) => record.problem)).toEqual(['It didn’t look as its site setup expects.', 'It didn’t look as its site setup expects.']);
  });

  it('14c. rows without a link: a click-through site tells them apart by the fields its rows show, records each where its click went, and skips those it has without clicking', async () => {
    const opener = { selected: { shape: 'card' } };
    // The list's rows show no link: its page's script opens each on a click.
    const { linkFieldId: _linkFieldId, ...unlinked } = atsListingPattern;
    const rows = { ...unlinked, fields: unlinked.fields.filter((field) => field.kind !== 'link') };
    const boards = listingCollection([ACME], { patterns: [] });
    await signedInFlow(boards);
    const setup = flow!.addSiteSetups(boards, {
      id: 'acme-ats', name: 'acme-ats', browse: true, rowKey: ['title'],
      patterns: [{ ...rows, siteId: 'acme-ats', matcher: { pattern: { opener }, commands: {} } }, { ...atsDetailPattern, siteId: 'acme-ats' }],
    });
    expect(await flow!.collect(setup)).toMatchObject({ status: 'done', collected: 5, problems: 0 });
    // Keyed by its row's title; its address is where clicking it went.
    expect(flow!.items.get('Frontend Engineer')).toMatchObject({ state: 'ok', url: `${ATS_ORIGIN}/acme/jobs/eng-3`, fields: { company: 'Acme' } });
    expect(flow!.print()).toContain('click open-item-by-click on acme-eng-3');

    // Run again: every row is one it has, known by its title, so none is clicked.
    const again = await flow!.collect(setup);
    expect(again).toMatchObject({ status: 'done', collected: 0, skipped: 5 });
    expect(flow!.print().split('run-2 started')[1]).not.toContain('open-item-by-click');

    // Setup's Test clicks through too, as the run does: each item where its click went, keyed by its row.
    const { records } = await flow!.testSetup(setup, ACME, 2);
    expect(records.map((record) => [record.key, record.url, record.state, record.values.company])).toEqual([
      ['Senior Engineer', `${ATS_ORIGIN}/acme/jobs/eng-1`, 'ok', 'Acme'],
      ['Platform Engineer', `${ATS_ORIGIN}/acme/jobs/eng-2`, 'ok', 'Acme'],
    ]);
  });

  it('14d. getting to the list: a start page whose list shows only once searched for is searched as recorded, and its ready checks say it is there; one that still doesn\'t pass asks you, naming it', async () => {
    const stark = `${ATS_ORIGIN}/stark/jobs`;
    // Its setup's steps to get there (the search, typed as recorded) and what shows it is there.
    const search = { id: 'search', name: 'Get to the list', scope: 'page', prepare: true, steps: [] };
    const gotTo = (expectedValue: string) => listingCollection([stark], {
      patterns: [{
        ...atsListingPattern,
        prepareCommandId: 'search',
        anchors: [{ id: 'search-field', name: 'Search', expectedValue }],
        matcher: { pattern: {}, commands: { search } },
      }, atsDetailPattern],
    });
    await signedInFlow(gotTo('Software engineer'));
    expect(await flow!.collect(gotTo('Software engineer'))).toMatchObject({ status: 'done', collected: 2, problems: 0 });
    expect(flow!.print()).toContain('search: typed “Software engineer”');

    // The site changed, so its steps no longer get the list its ready check expects: the run asks, naming it. Got
    // there by hand, it reads.
    const changed = gotTo('Senior engineer');
    const waiting = await flow!.collect(changed);
    expect(waiting).toMatchObject({
      status: 'needs-attention',
      attention: { reason: 'list-not-there', detail: 'The ready check value changed: Search.' },
    });
    flow!.typeOnPage(waiting.attention!.workerId, 'Senior engineer');
    expect(await flow!.resumeAttention(waiting.runId)).toMatchObject({ status: 'done', attention: null });

    // Setup opens an example item from it by a click as a run would: the list got there first, its row then found.
    const opener = { selected: { shape: 'card' } };
    const listed = { ...gotTo('Software engineer').patterns[0], matcher: { pattern: { opener }, commands: { search } } };
    expect(await flow!.openListedItemByClick(stark, listed, { title: 'Software Engineer', link: '/stark/jobs/eng-1?utm_source=board' })).toEqual({ url: `${ATS_ORIGIN}/stark/jobs/eng-1` });
  });

  it('14e. clicking through a list that must be got to: each item opened on its own page is left by Back at once (its page not searched for the list), and the list, loaded again without its search, is got to again', async () => {
    const stark = `${ATS_ORIGIN}/stark/jobs`;
    const search = { id: 'search', name: 'Get to the list', scope: 'page', prepare: true, steps: [] };
    const opener = { selected: { shape: 'card' } };
    const { linkFieldId: _linkFieldId, ...unlinked } = atsListingPattern;
    const rows = {
      ...unlinked,
      siteId: 'stark-ats',
      fields: unlinked.fields.filter((field) => field.kind !== 'link'),
      prepareCommandId: 'search',
      anchors: [{ id: 'search-field', name: 'Search', expectedValue: 'Software engineer' }],
      matcher: { pattern: { opener }, commands: { search } },
    };
    const boards = listingCollection([stark], { patterns: [] });
    await signedInFlow(boards);
    const setup = flow!.addSiteSetups(boards, { id: 'stark-ats', name: 'stark-ats', browse: true, rowKey: ['title'], patterns: [rows, { ...atsDetailPattern, siteId: 'stark-ats' }] });
    const { records } = await flow!.testSetup(setup, stark, 2);
    expect(records.map((record) => record.url)).toEqual([`${ATS_ORIGIN}/stark/jobs/eng-1`, `${ATS_ORIGIN}/stark/jobs/eng-2`]);
    const log = flow!.print();
    // Typed on opening the list, then again after Back from each item.
    expect(log.split('search: typed “Software engineer”').length - 1).toBe(3);
    expect(log).not.toMatch(/read the first \d+ rows of boards\.mock-ats\.test\/stark\/jobs\/eng/);
    expect(log).not.toContain('wasn’t there after going back');
  });

  it('14f. clicking through a list whose rows open their item in a new tab: each is read in a window of its own, then closed, the list left as it is', async () => {
    const piper = `${ATS_ORIGIN}/piper/jobs`;
    const opener = { selected: { shape: 'card' } };
    const { linkFieldId: _linkFieldId, ...unlinked } = atsListingPattern;
    const rows = { ...unlinked, siteId: 'piper-ats', fields: unlinked.fields.filter((field) => field.kind !== 'link'), matcher: { pattern: { opener }, commands: {} } };
    const boards = listingCollection([piper], { patterns: [] });
    await signedInFlow(boards);
    const setup = flow!.addSiteSetups(boards, { id: 'piper-ats', name: 'piper-ats', browse: true, rowKey: ['title'], patterns: [rows, { ...atsDetailPattern, siteId: 'piper-ats' }] });
    expect(await flow!.collect(setup)).toMatchObject({ status: 'done', collected: 2, problems: 0 });
    expect(flow!.items.get('Staff Engineer')).toMatchObject({ state: 'ok', url: `${ATS_ORIGIN}/piper/jobs/eng-2`, fields: { company: 'Piper' } });
    const log = flow!.print();
    expect(log).toMatch(/opened boards\.mock-ats\.test\/piper\/jobs\/eng-1 in w\d+/);
    expect(log).not.toContain('← back');
    // Each window a new tab opened in is closed once its item is read.
    const tabs = [...log.matchAll(/opened \S+ in (w\d+)/g)].map((match) => match[1]);
    expect(tabs).toHaveLength(2);
    expect(flow!.host.workerIds().filter((id) => tabs.includes(id))).toEqual([]);

    // Setup opening an example item: where its new tab loaded.
    expect(await flow!.openListedItemByClick(piper, rows, { title: 'Engineer', link: '/piper/jobs/eng-1?utm_source=board' })).toEqual({ url: `${ATS_ORIGIN}/piper/jobs/eng-1` });
  });

  it('14g. setup Test on a click-through list with a row listed twice finds as many items as asked, the second row skipped', async () => {
    const dupli = `${ATS_ORIGIN}/dupli/jobs`;
    const opener = { selected: { shape: 'card' } };
    const { linkFieldId: _linkFieldId, ...unlinked } = atsListingPattern;
    const rows = { ...unlinked, siteId: 'dupli-ats', fields: unlinked.fields.filter((field) => field.kind !== 'link'), matcher: { pattern: { opener }, commands: {} } };
    const boards = listingCollection([dupli], { patterns: [] });
    await signedInFlow(boards);
    const setup = flow!.addSiteSetups(boards, { id: 'dupli-ats', name: 'dupli-ats', browse: true, rowKey: ['title'], patterns: [rows, { ...atsDetailPattern, siteId: 'dupli-ats' }] });
    const { records, run } = await flow!.testSetup(setup, dupli, 2);
    expect(run.problemPages).toEqual([]);
    expect(records.map((record) => record.key)).toEqual(['Engineer', 'Staff Engineer']);
  });

  it('50. each page a run read without a problem is marked checked, in the collection block, and the document is unsaved; a page it couldn\'t read is not', async () => {
    const boards = listingCollection([ACME, `${UNKNOWN_ORIGIN}/openings/7`]);
    const api = mockAnalysisService();
    let changed = 0;
    flow = createMockFlow({ document: { build: () => buildSearchDocument({ webApi: structuredClone(api.capability), queues: mockQueueBlocks(api), collection: structuredClone(boards) }), changed: () => { changed += 1; } } });
    flow.bindProfiles(boards);
    flow.approve();
    await flow.signIn();
    await flow.completeLogin();
    await flow.collect(boards);
    const pages = () => readWebAutomationBlocks(flow!.document).collections[0].config.collection.startPages;
    expect(pages().map((page) => [page.url, page.checkedAt ?? null])).toEqual([
      [ACME, new Date(flow.clock.now()).toISOString()],
      [`${UNKNOWN_ORIGIN}/openings/7`, null],
    ]);
    expect(changed).toBeGreaterThan(0);
  });

  it('51. a scheduled job\'s document: the runs it starts let a page that needs someone go, and what its scripts started is counted until it ends', async () => {
    const challenged = listingCollection([`${ATS_ORIGIN}/initech/jobs`, ACME]);
    await signedInFlow(challenged);
    flow!.setUnattended(true);
    const before = flow!.automation.activity();
    const run = flow!.automation.tracked(() => flow!.collect(challenged));
    expect(flow!.automation.activity().outstanding).toBe(before.outstanding + 1);
    // Initech asks for a check that you're human: no one is there, so it is let go, and the run goes on.
    expect(await run).toMatchObject({ status: 'done', attention: null });
    expect(flow!.print()).toMatch(/let \S+initech\S* go: challenge, with no one to ask/);
    expect(flow!.automation.activity()).toMatchObject({ outstanding: before.outstanding });
    expect(flow!.automation.activity().lastActivityAt).toBeGreaterThanOrEqual(before.lastActivityAt);
    // The user took the tab over: a run asks them again.
    flow!.setUnattended(false);
    expect(await flow!.collect(challenged)).toMatchObject({ status: 'needs-attention', attention: { reason: 'challenge' } });
  });

  it('19d. setup opens a row whose opener has no link by clicking it in the row; a click that goes nowhere in 3 seconds opened nothing', async () => {
    const opener = { selected: { shape: 'card' } };
    const withOpener = (pattern: SitePatternDefinition) => ({ ...pattern, matcher: { pattern: { opener }, commands: {} } });
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    const opened = await flow!.openListedItemByClick(ACME, withOpener(atsListingPattern), { title: 'Platform Engineer', link: '/acme/jobs/eng-2?utm_source=board' });
    expect(opened).toEqual({ url: `${ATS_ORIGIN}/acme/jobs/eng-2` });
    expect(flow!.print()).toContain('click open-item-by-click on acme-eng-2');

    // A side-pane board's click shows the item beside the list: the address stays, so it opened nothing.
    const startedAt = flow!.clock.now();
    expect(await flow!.openListedItemByClick(`${SIDE_PANE_ORIGIN}/search`, withOpener(sidePaneListingPattern), { title: 'ML Engineer', link: '/view/2' })).toBeNull();
    expect(flow!.clock.now() - startedAt).toBeGreaterThanOrEqual(3_000);
  });

  it('19e. an item a site setup\'s list shows is read with that setup\'s item page, whatever its address, and so is one read again by itself', async () => {
    // The item page's address rules cover only the one item it was set up on: as a board whose job addresses each have
    // their own folder (/job/<title>/<id>), where an item page's folder is one job's.
    const narrow: SitePatternDefinition = { ...atsDetailPattern, siteId: 'acme-ats', appliesTo: [{ target: 'page', host: 'boards.mock-ats.test', path: '/acme/jobs/eng-1' }] };
    const listing: SitePatternDefinition = { ...atsListingPattern, siteId: 'acme-ats' };
    const boards = listingCollection([ACME], { patterns: [] });
    await signedInFlow(boards);
    const setup = flow!.addSiteSetups(boards, { id: 'acme-ats', name: 'Mock ATS', patterns: [listing, narrow] });
    const run = await flow!.collect(setup);
    expect(run).toMatchObject({ status: 'done', problems: 0 });
    expect(flow!.item(`${ATS_ORIGIN}/acme/jobs/eng-2?utm_source=board`)).toMatchObject({ state: 'ok', provenance: { patternId: 'ats-detail', siteId: 'acme-ats' }, fields: { title: 'Platform Engineer', company: 'Acme' } });

    // Listed only, then read by itself (as a document's "Visit and read job"), given no setup: its record says which.
    const listedOnly = { ...setup, readItemPages: false as const };
    await signedInFlow(listedOnly);
    flow!.addSiteSetups(listedOnly, { id: 'acme-ats', name: 'Mock ATS', patterns: [listing, narrow] });
    await flow!.collect(listedOnly);
    const listed = `${ATS_ORIGIN}/acme/jobs/eng-3?utm_source=board`;
    expect(flow!.item(listed)).toMatchObject({ state: 'listed', provenance: { patternId: 'ats-listing', siteId: 'acme-ats' } });
    expect(await flow!.extract(listedOnly, listed)).toMatchObject({ status: 'done', problems: 0 });
    expect(flow!.item(listed)).toMatchObject({ state: 'ok', provenance: { siteId: 'acme-ats' }, fields: { title: 'Frontend Engineer' } });
  });

  it('19b. an item its site setup didn\'t read is listed with that setup, to add it there as another example', async () => {
    const boards = listingCollection([ACME], { patterns: [] });
    await signedInFlow(boards);
    // The setup reads the list, but has no item page yet: every item is a problem of that setup.
    const listOnly = flow!.addSiteSetups(boards, { id: 'acme-ats', name: 'Mock ATS', patterns: [{ ...atsListingPattern, siteId: 'acme-ats' }] });
    const run = await flow!.collect(listOnly);
    expect(run.problemPages.length).toBeGreaterThan(0);
    expect(run.problemPages.every((page) => page.kind === 'item' && page.siteId === 'acme-ats')).toBe(true);
  });

  it('19. site setups in the block: pasted setups apply on re-run, but fingerprints never widen where a run may go', async () => {
    const mixed = listingCollection([`${UNKNOWN_ORIGIN}/openings/7`, `${SIDE_PANE_ORIGIN}/search`, `${INITRODE_ORIGIN}/Portal/Jobs.aspx`]);
    await signedInFlow(mixed);
    const before = await flow!.collect(mixed);
    expect(before).toMatchObject({ status: 'done', collected: 0, problems: 3 });
    // Each problem the summary counts is listed with why.
    expect(before.problemPages).toHaveLength(3);
    expect(before.problemPages.every((page) => page.problem.length > 0)).toBe(true);

    const pasted = readSiteSetupText(siteSetupText([
      { id: 'pane', name: 'Side pane board', from: { name: 'Publisher', version: 1 }, patterns: [sidePaneListingPattern, sidePaneDetailPattern] },
      { id: 'talent-suite', name: 'TalentSuite', patterns: [talentSuiteListingPattern, talentSuiteDetailPattern] },
    ]))!;
    const after = await flow!.collect(flow!.addSiteSetups(mixed, ...pasted));
    expect(after).toMatchObject({ status: 'done', collected: 2 });
    expect(flow!.item(`${SIDE_PANE_ORIGIN}/view/1`)).toMatchObject({ state: 'ok', provenance: { patternId: 'pane-detail' } });
    expect(flow!.print()).toContain(`skip out of scope ${INITRODE_HOSTED_ORIGIN}/Portal/Job.aspx?id=11`);
    expect(after.startPageProblems).toEqual({ 'start-1': 'No site setup reads this page (jobs.unknown.test).' });
  });

  it('20. test on another site: a pattern is checked on a second customer before relying on it', async () => {
    flow = createMockFlow();
    expect(await flow.testPattern(talentSuiteListingPattern, `${VANDELAY_ORIGIN}/Portal/Jobs.aspx`)).toMatchObject({
      scopeMatched: null, fingerprintMatched: true, confidence: 0.87, records: 2, passes: true,
    });
    expect(await flow.testPattern(atsListingWithFramePattern, `${VANDELAY_ORIGIN}/Portal/Jobs.aspx`)).toMatchObject({
      scopeMatched: false, fingerprintMatched: null, passes: false,
    });
    expect(await flow.testPattern(atsListingPattern, `${ATS_ORIGIN}/initech/jobs`)).toMatchObject({ passes: false, attention: 'challenge' });
  });

  it('21. record sinks and keys: a refresh sink revisits pages but only rewrites the fields it owns; field keys dedupe without URLs', async () => {
    flow = createMockFlow({ sink: { onExisting: 'refresh', keepGoodOnFailure: true, ownedFields: ['title', 'company', 'location', 'description', 'url'] } });
    const globex = listingCollection([`${ATS_ORIGIN}/globex/jobs`]);
    flow.bindProfiles(globex);
    flow.approve();
    await flow.collect(globex);
    const key = `${ATS_ORIGIN}/globex/jobs/eng-1`;
    flow.items.put({ ...flow.item(key)!, fields: { ...flow.item(key)!.fields, status: 'saved' } });
    const again = await flow.collect(globex);
    expect(again).toMatchObject({ collected: 2, skipped: 0 });
    expect(flow.item(key)?.fields).toMatchObject({ title: 'Backend Engineer', company: 'Globex', status: 'saved' });

    const byTitle = listingCollection([`${ATS_ORIGIN}/hooli/jobs`], { key: { kind: 'field', field: 'title' } });
    const keyed = createMockFlow();
    keyed.bindProfiles(byTitle);
    keyed.approve();
    await keyed.collect(byTitle);
    expect(keyed.items.list().map((item) => item.key).sort()).toEqual(['Engineer I', 'Engineer II']);
    expect(await keyed.collect(byTitle)).toMatchObject({ collected: 0, skipped: 2 });
  });

  it('22. into a real HVY document: items are template instances that sort by result and survive a reload', async () => {
    flow = createMockFlow({ document: { store: LISTING_STORE_CONFIG } });
    const boards = listingCollection([ACME]);
    flow.bindProfiles(boards);
    flow.approve();
    await flow.signIn();
    await flow.completeLogin();
    await flow.collect(boards);
    await flow.evaluate([acmeJob('eng-1'), acmeJob('eng-2')]);

    const saved = serializeDocument(flow.document!);
    const reloaded = deserializeDocument(saved, '.hvy');
    const store = createCliItemStore(reloaded, LISTING_STORE_CONFIG);
    expect(store.list()).toHaveLength(5);
    expect(store.get(acmeJob('eng-1'))?.fields).toMatchObject({
      title: 'Senior Engineer', company: 'Acme', location: 'Remote', rating: 'strong', evaluation: 'ready', reason: 'Strong overlap.',
    });
    expect(store.get(acmeJob('pm-1'))?.fields.rating).toBeUndefined();
    expect(saved).toContain('"sortKeys":{"Rating":"strong"}');
    expect(saved).toContain('"groupKeys":{"Evaluation":"ready"}');
    expect(saved).toContain(`[Senior Engineer](${acmeJob('eng-1')}?utm_source=board)`);
    const lint = await executeHvyCliCommand(reloaded, createHvyCliSession(), 'hvy lint');
    expect(lint.output).toContain('No lint issues');
  });

  it('13. direct calls and queue controls: endpoint call, pause, cancel, fail, retry, sign out', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);

    const files = await flow!.callEndpoint('profile');
    expect(files.body).toMatchObject({ defaultSourceId: 'source-1' });
    await expect(flow!.callEndpoint('profile', { unexpected: true })).rejects.toMatchObject({ code: 'invalid_request' });

    flow!.pauseQueue(EVALUATE_QUEUE);
    await flow!.evaluate([acmeJob('eng-1'), acmeJob('eng-2')]);
    flow!.cancelQueueEntry(EVALUATE_QUEUE, acmeJob('eng-2'));
    expect(flow!.listQueue(EVALUATE_QUEUE).map((entry) => entry.status)).toEqual(['queued', 'cancelled']);

    flow!.service.rateLimitNextCreates = 99;
    await flow!.resumeQueue(EVALUATE_QUEUE);
    expect(flow!.listQueue(EVALUATE_QUEUE)[0]).toMatchObject({ status: 'failed', attempts: 4 });
    expect(flow!.item(acmeJob('eng-1'))?.fields.evaluation).toBe('failed');
    expect(flow!.item(acmeJob('eng-2'))?.fields.evaluation).toBeUndefined();

    flow!.service.rateLimitNextCreates = 0;
    await flow!.retryQueueEntry(EVALUATE_QUEUE, acmeJob('eng-1'));
    expect(flow!.item(acmeJob('eng-1'))?.fields.evaluation).toBe('ready');

    await flow!.signOut();
    expect(flow!.automation.getState().sessions[0].status).toBe('signed-out');
    expect((await flow!.probe()).status).toBe('signed-out');
  });

  it('24. saved, then closed mid-call: the call finishes, its result waits, and arrives when the document opens again', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);
    const release = flow!.host.holdRequests('/api/analyses');
    await flow!.evaluate([acmeJob('eng-1')], { settle: false });
    await flow!.clock.runUntil(() => flow!.listQueue(EVALUATE_QUEUE)[0]?.status === 'running');

    // UI: File > Save, then the document closed while the call is in flight.
    flow!.save();
    flow!.closeDocument();
    release();
    await flow!.settle();
    expect(flow!.service.analyses.size).toBe(1);
    expect(flow!.listQueue(EVALUATE_QUEUE)[0]).toMatchObject({ status: 'done', delivered: false });
    expect(flow!.item(acmeJob('eng-1'))?.fields.evaluation).toBeUndefined();

    // UI: document opened again; its load script registers on_result and the held result is delivered.
    flow!.openDocument();
    await flow!.settle();
    expect(flow!.item(acmeJob('eng-1'))?.fields.evaluation).toBe('ready');
    expect(flow!.service.analyses.size).toBe(1);
  });

  it('25. saved mid-call, then the app restarts: the saved entry is resent with the same idempotency key after Resume', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);
    const release = flow!.host.holdRequests('/api/analyses');
    await flow!.evaluate([acmeJob('eng-1')], { settle: false });
    await flow!.clock.runUntil(() => flow!.listQueue(EVALUATE_QUEUE)[0]?.status === 'running');
    const { idempotencyKey } = flow!.listQueue(EVALUATE_QUEUE)[0];

    // UI: File > Save. The queue block keeps the running entry and its key.
    expect(flow!.save()).toContain(idempotencyKey);
    flow!.restartApp();
    // The old app's request still reaches the service, but its response is lost with the app.
    release();
    expect(flow!.listQueue(EVALUATE_QUEUE)[0]).toMatchObject({ status: 'queued', idempotencyKey });
    expect(flow!.automation.getState().queues[EVALUATE_QUEUE]).toMatchObject({ awaitingResume: true });

    await flow!.resumeQueue(EVALUATE_QUEUE);
    expect(flow!.item(acmeJob('eng-1'))?.fields.evaluation).toBe('ready');
    // The call the old app sent and the resent one share a key, so the service made one analysis.
    expect(flow!.service.analyses.size).toBe(1);
    expect([...flow!.service.analysesByKey.keys()]).toEqual([idempotencyKey]);
  });

  it('26. served source: the stored document is opened, checked, decrypted in memory, and sent with its revision', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);
    await flow!.evaluate([acmeJob('eng-1')]);

    expect(flow!.item(acmeJob('eng-1'))?.fields.evaluation).toBe('ready');
    expect(flow!.service.sourceOpens).toBe(1);
    expect(flow!.service.lastSourceText).toContain(SOURCE_DOCUMENT_PHRASE);
    expect(flow!.service.lastSourceRevision).toMatch(/^[0-9a-f]{64}$/);
    expect(flow!.print()).toContain('fetch file storage.mock-storage.test/bucket/source-1');
    expect(flow!.print()).toContain('(no credentials)');
  });

  it('27. served source: a URL outside the read origins is never fetched, and altered bytes are rejected', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);

    flow!.service.servedUrlOverride = 'http://192.168.1.1/admin';
    await flow!.evaluate([acmeJob('eng-1')]);
    expect(flow!.listQueue(EVALUATE_QUEUE)[0]).toMatchObject({ status: 'failed', lastError: expect.stringMatching(/not a secure origin/) });
    flow!.service.servedUrlOverride = 'https://elsewhere.test/bucket/source-1';
    await flow!.retryQueueEntry(EVALUATE_QUEUE, acmeJob('eng-1'));
    expect(flow!.listQueue(EVALUATE_QUEUE)[0]).toMatchObject({ status: 'failed', lastError: expect.stringMatching(/does not list as a read origin/) });
    expect(flow!.print()).not.toContain('fetch file ');

    flow!.service.servedUrlOverride = null;
    flow!.service.corruptStoredSource = true;
    await flow!.retryQueueEntry(EVALUATE_QUEUE, acmeJob('eng-1'));
    expect(flow!.listQueue(EVALUATE_QUEUE)[0]).toMatchObject({ status: 'failed', lastError: expect.stringMatching(/does not match the hash/) });
    expect(flow!.service.createCalls).toBe(0);
  });

  it('28. plugin authorization: kept per file across reopening and an app restart', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    flow!.reload();
    expect(flow!.pluginAuthorization(WEB_COLLECTION_PLUGIN_ID)).toBe('enabled');
    expect(flow!.pluginAuthorization(WEB_API_PLUGIN_ID)).toBe('enabled');

    flow!.restartApp();
    expect(flow!.pluginAuthorization(WEB_COLLECTION_PLUGIN_ID)).toBe('enabled');
  });

  it('29. revoking a service approval: calls stop and queued work waits for review, while the plugin stays allowed', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);
    expect(flow!.settings.get().authorizations[DOCUMENT_PATH]?.analysis).toMatchObject({ name: 'Mock Analysis', profileId: 'service' });

    flow!.revokeService();
    expect(flow!.settings.get().authorizations[DOCUMENT_PATH]).toBeUndefined();
    expect(flow!.reviewWebApi()).toMatchObject({ reason: 'first-use' });
    await expect(flow!.callEndpoint('profile')).rejects.toMatchObject({ code: 'not_authorized' });
    await flow!.evaluate([acmeJob('eng-1')]);
    expect(flow!.automation.getState().queues[EVALUATE_QUEUE]).toMatchObject({ paused: true, pauseReason: 'not_authorized' });
    expect(flow!.service.createCalls).toBe(0);
    expect(flow!.pluginAuthorization(WEB_API_PLUGIN_ID)).toBe('enabled');

    // UI: the "Sign in" modal asks again; allowing it lets the waiting work continue.
    flow!.approve();
    await flow!.resumeQueue(EVALUATE_QUEUE);
    expect(flow!.item(acmeJob('eng-1'))?.fields.evaluation).toBe('ready');
  });

  it('31. a script hears when the account signs in or out, and a handler with the same key replaces the earlier one', async () => {
    flow = createMockFlow();
    flow.bindProfiles(listingCollection([ACME]));
    flow.approve();
    const replaced: string[] = [];
    const heard: string[] = [];
    flow.automation.onSessionChange(flow.api.capability, 'resume-list', (state) => replaced.push(state.status));
    flow.automation.onSessionChange(flow.api.capability, 'resume-list', (state) => heard.push(state.status));

    await flow.signIn();
    await flow.completeLogin();
    await flow.signOut();
    expect(heard).toEqual(['pending-login', 'signed-in', 'signed-out']);
    expect(replaced).toEqual([]);

    // Closing the document drops its scripts' handlers.
    flow.closeDocument();
    await flow.signIn();
    expect(heard).toHaveLength(3);
  });

  it('31c. who is signed in is not part of the sign-in check: a script that shows it asks the service', async () => {
    flow = createMockFlow();
    flow.bindProfiles(listingCollection([ACME]));
    flow.approve();
    const heard: string[] = [];
    flow.automation.onSessionChange(flow.api.capability, 'account-line', (state) => heard.push(state.status));
    await flow.signIn();
    await flow.completeLogin();
    expect(heard).toEqual(['pending-login', 'signed-in']);
    expect(flow.automation.getState().sessions[0]).not.toHaveProperty('accountName');
    // A document script that shows the name, on hearing "signed-in", calls the service's own account endpoint.
    expect((await flow.callEndpoint('session')).body).toEqual({ account: { id: 'a-1', name: 'Pat Example' } });
  });

  it('31a. a profile still signed in from an earlier run is heard on its first account check', async () => {
    flow = createMockFlow();
    flow.bindProfiles(listingCollection([ACME]));
    flow.approve();
    await flow.signIn();
    await flow.completeLogin();
    // The profile keeps its cookies across the restart (as a persistent browser profile does); the saved account
    // summary is gone.
    flow.restartApp();
    flow.settings.update((settings) => ({ ...settings, accounts: {} }));
    const heard: string[] = [];
    flow.automation.onSessionChange(flow.api.capability, 'resume-list', (state) => heard.push(state.status));
    expect(heard).toEqual([]);
    await flow.probe();
    expect(heard).toEqual(['signed-in']);
  });

  it('31b. a script that registers after the account check still hears that it is signed in', async () => {
    flow = createMockFlow();
    flow.bindProfiles(listingCollection([ACME]));
    flow.approve();
    await flow.signIn();
    await flow.completeLogin();
    const heard: string[] = [];
    flow.automation.onSessionChange(flow.api.capability, 'resume-list', (state) => heard.push(state.status));
    expect(heard).toEqual(['signed-in']);
  });

  it('31d. an account signed in on an earlier run stays signed in without a check, until a call is refused', async () => {
    flow = createMockFlow();
    flow.bindProfiles(listingCollection([ACME]));
    flow.approve();
    await flow.signIn();
    await flow.completeLogin();
    flow.restartApp();
    const restarted = flow.print().length;
    // The block reads this state: signed in, so it does not check the account.
    expect(flow.automation.getState().sessions).toMatchObject([{ status: 'signed-in', error: null }]);
    const heard: string[] = [];
    flow.automation.onSessionChange(flow.api.capability, 'resume-list', (state) => heard.push(state.status));
    // A script checking anyway hears nothing new, so it loads the account's data once.
    await flow.probe();
    expect(heard).toEqual(['signed-in']);
    expect(flow.print().slice(restarted).match(/GET \/api\/session/g)).toHaveLength(1);

    // The session ends at the site; the next call says so, and the block offers to sign in.
    flow.expireSession();
    await expect(flow.callEndpoint('profile')).rejects.toMatchObject({ code: 'not_authenticated' });
    expect(heard).toEqual(['signed-in', 'signed-out']);
    expect(flow.automation.getState().sessions).toMatchObject([{ status: 'signed-out' }]);
  });

  it('32.a delayed entry waits its turn, and its context comes back with the result without reaching the service', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);
    const job = flow!.item(acmeJob('eng-1'))!;
    const results: unknown[] = [];
    flow!.automation.onQueueResult(EVALUATE_QUEUE, (result) => { results.push(result); });
    // Told when its call starts, not when it is enqueued: a delayed entry is waiting until then.
    const started: string[] = [];
    flow!.automation.onQueueStart(EVALUATE_QUEUE, ({ key }) => started.push(key));
    const startedAt = flow!.clock.now();
    flow!.automation.enqueue(EVALUATE_QUEUE, job.key, flow!.api.createInput(job), { delayMs: 8_000, context: { polls: 2 } });

    await flow!.advance(7_000);
    expect(flow!.service.createCalls).toBe(0);
    expect(started).toEqual([]);
    await flow!.settle();
    expect(flow!.clock.now() - startedAt).toBeGreaterThanOrEqual(8_000);
    // The endpoint refuses unknown inputs, so a completed call also shows the context was not sent.
    expect(results).toMatchObject([{ key: job.key, status: 'done', context: { polls: 2 } }]);
    expect(started).toEqual([job.key]);
  });

  it('32b. a load script that collects results (on_drained) is given them together, once the queue is drained, and only once', async () => {
    // The document's load script registers on_drained for the evaluate queue, as a real one would, in place of the
    // flow's stand-in on_result.
    flow = createMockFlow({ document: { load: () => undefined } });
    const boards = listingCollection([ACME]);
    flow.bindProfiles(boards);
    flow.approve();
    await flow.signIn();
    await flow.completeLogin();
    await flow.collect(boards);
    const rounds: string[][] = [];
    flow.automation.onQueuesDrained([EVALUATE_QUEUE], async (results) => {
      rounds.push(results.map((result) => `${result.key} ${result.status}`));
      return true;
    });
    const jobs = [acmeJob('eng-1'), acmeJob('eng-2')].map((url) => flow!.item(url)!);
    for (const job of jobs) flow.automation.enqueue(EVALUATE_QUEUE, job.key, flow.api.createInput(job));

    await flow.settle();
    expect(rounds).toEqual([jobs.map((job) => `${job.key} done`)]);
    // Taken: none is handed over again.
    expect(flow.listQueue(EVALUATE_QUEUE).every((entry) => entry.delivered)).toBe(true);
  });

  it('30. quitting without saving: the queue comes back as of the last save, which keeps no delivered results', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);
    await flow!.evaluate([acmeJob('eng-1')]);
    expect(flow!.listQueue(EVALUATE_QUEUE)[0]).toMatchObject({ status: 'done', delivered: true });

    // UI: File > Save. A delivered result is already in the item, so the queue block keeps nothing.
    expect(flow!.save()).not.toContain('"state"');
    await flow!.evaluate([acmeJob('eng-2')], { settle: false });
    expect(flow!.listQueue(EVALUATE_QUEUE)).toHaveLength(2);

    // The app quits before the document is saved again: the second entry is lost with it.
    flow!.restartApp();
    expect(flow!.listQueue(EVALUATE_QUEUE)).toEqual([]);
    expect(flow!.automation.getState().queues[EVALUATE_QUEUE]).toMatchObject({ awaitingResume: false });
  });
  it('33. browser profiles: a web profile context sets its section or container\'s, the file\'s covers the rest, and a name this machine lacks is chosen again', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    // The file's profile is Boards; the service's block sits in a container whose web profile context names Service
    // (a home page's work mail, say).
    expect(flow!.automation.profileOf(boards.capabilityId)).toEqual({ id: 'boards', name: 'Boards' });
    expect(flow!.automation.profileOf(flow!.api.capability.capabilityId)).toEqual({ id: 'service', name: 'Service' });
    // Both are in the saved file, so they reopen with it.
    expect(flow!.save()).toMatch(/metadata:\n\s+galaxy:\n\s+web_profile: Boards/);
    flow!.restartApp();
    expect(flow!.automation.profileOf(flow!.api.capability.capabilityId)).toEqual({ id: 'service', name: 'Service' });

    const container = () => flow!.document.sections.flatMap((section) => section.blocks).find((block) => block.schema.id === 'service-profile')!;
    const context = () => container().schema.containerBlocks!.find((block) => block.schema.id === 'profile')!;
    // A second context beside it sets nothing, and lint says so.
    const second = structuredClone(context());
    second.schema.id = 'second-profile';
    second.schema.pluginConfig = { ...second.schema.pluginConfig, profile: 'Boards' };
    container().schema.containerBlocks!.push(second);
    expect(ignoredProfileContexts(flow!.document)).toEqual([second]);
    expect(flow!.automation.profileOf(flow!.api.capability.capabilityId)).toEqual({ id: 'service', name: 'Service' });
    expect((await executeHvyCliCommand(flow!.document, createHvyCliSession(), 'hvy lint')).output).toContain('Another web profile context comes first');
    container().schema.containerBlocks!.splice(container().schema.containerBlocks!.indexOf(second), 1);

    // UI: the context's "Change profile…", Boards: the service follows it, and is asked about again there.
    flow!.chooseContextProfile('Boards');
    expect(flow!.automation.profileOf(flow!.api.capability.capabilityId)).toEqual({ id: 'boards', name: 'Boards' });
    expect(flow!.reviewWebApi()).toMatchObject({ reason: 'profile-changed' });
    flow!.chooseContextProfile('Service');

    // A copy from another machine names a profile this one has no profile called: nothing runs until one is chosen.
    context().schema.pluginConfig = { ...context().schema.pluginConfig, profile: 'Work' };
    expect(flow!.automation.profileOf(flow!.api.capability.capabilityId)).toBeNull();
    await expect(flow!.probe()).rejects.toThrow(/Choose a browser profile for "Mock Analysis"/);

    // The context removed: the block uses the file's profile, and the service is asked about again before it is used
    // there.
    container().schema.containerBlocks!.splice(container().schema.containerBlocks!.indexOf(context()), 1);
    expect(flow!.automation.profileOf(flow!.api.capability.capabilityId)).toEqual({ id: 'boards', name: 'Boards' });
    expect(flow!.reviewWebApi()).toMatchObject({ reason: 'profile-changed' });
  });
  it('34. limits: each page reads up to its own limits, or the default limits when it sets none', async () => {
    const globex = `${ATS_ORIGIN}/globex/jobs`;
    // Defaults: one list page and one new job from each page. Acme sets its own: two pages, four new jobs.
    const boards = listingCollection([ACME, globex], { maxPages: 1, maxItems: 1 });
    const limited = { ...boards, startPages: boards.startPages.map((page) => (page.url === ACME ? { ...page, maxPages: 2, maxItems: 4 } : page)) };
    await signedInFlow(limited);
    const run = await flow!.collect(limited);
    // Found counts what was taken: the new job past the limit is left for the next run, not counted as found.
    expect(run.startPages['start-1']).toMatchObject({ pages: 2, found: 4, toCollect: 4, collected: 4 });
    expect(run.startPages['start-2']).toMatchObject({ pages: 1, found: 1, toCollect: 1, collected: 1 });
    // The limit counts every job taken from the list, those already listed included: run again over the same lists, it
    // takes the same jobs, all known, and adds nothing (not Acme's fifth job, past its limit of four).
    const again = await flow!.collect(limited);
    expect(again).toMatchObject({ status: 'done', collected: 0, skipped: 5 });
    expect(again.startPages['start-1']).toMatchObject({ pages: 2, found: 4, known: 4, toCollect: 0 });
    expect(again.startPages['start-2']).toMatchObject({ pages: 1, found: 1, known: 1, toCollect: 0 });
    expect(flow!.item(acmeJob('data-1'))).toBeNull();
  });
  it('35. two pages on one site both need you: the run asks about one, then the other, and neither is lost', async () => {
    const boards = listingCollection([`${ATS_ORIGIN}/initech/jobs`, `${ATS_ORIGIN}/cyberdyne/jobs`]);
    await signedInFlow(boards);
    // Two workers are on the site at once, and both are challenged.
    const first = await flow!.collect(boards);
    expect(first).toMatchObject({ status: 'needs-attention', attention: { reason: 'challenge' } });
    // While the user hasn't got to it, the other worker's turn at the site comes and it is challenged too; it waits to
    // ask until the first is dealt with.
    await flow!.advance(10_000);
    expect(flow!.print()).toMatch(/→ boards\.mock-ats\.test\/cyberdyne\/jobs/);
    expect(flow!.automation.getState().runs[0].attention?.url).toBe(first.attention!.url);
    flow!.solveChallenge(ATS_ORIGIN);
    const second = await flow!.resumeAttention(first.runId);
    expect(second).toMatchObject({ status: 'needs-attention', attention: { reason: 'challenge' } });
    expect(second.attention!.url).not.toBe(first.attention!.url);
    const done = await flow!.resumeAttention(first.runId);
    expect(done).toMatchObject({ status: 'done', collected: 2, attention: null });
  });
  it('36. a list page of items already listed ends a page that stops there; one that keeps going reads on', async () => {
    // Acme lists three jobs, then two more on its second page. A first run reads only the first page.
    await signedInFlow(listingCollection([ACME], { maxPages: 1 }));
    await flow!.collect(listingCollection([ACME], { maxPages: 1 }));
    // Its first page is now all known: stopping there leaves the second page unread.
    const stopping = await flow!.collect(listingCollection([ACME], { stopAtKnownPage: true }));
    expect(stopping.startPages['start-1']).toMatchObject({ pages: 1, known: 3, collected: 0 });
    expect(flow!.print()).toContain('start-1: every item on page 1 is already listed, so the rest are too');
    // The page's own choice wins over the default: it keeps going, and reads the second page.
    const base = listingCollection([ACME], { stopAtKnownPage: true });
    const keepsGoing = { ...base, startPages: base.startPages.map((page) => ({ ...page, stopAtKnownPage: false })) };
    const read = await flow!.collect(keepsGoing);
    expect(read.startPages['start-1']).toMatchObject({ pages: 2, known: 3, collected: 2 });
  });
  it('37. the queue\'s entries: one runs now while the rest stay paused, and a failed one is dismissed', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);
    flow!.pauseQueue(EVALUATE_QUEUE);
    await flow!.evaluate([acmeJob('eng-1'), acmeJob('eng-2'), acmeJob('eng-3')]);

    // UI: "Run now" on the last: it runs on its own, and the queue stays paused.
    await flow!.runQueueEntryNext(EVALUATE_QUEUE, acmeJob('eng-3'));
    expect(flow!.item(acmeJob('eng-3'))?.fields.evaluation).toBe('ready');
    expect(flow!.automation.getState().queues[EVALUATE_QUEUE]).toMatchObject({ paused: true });
    expect(flow!.listQueue(EVALUATE_QUEUE).filter((entry) => entry.status === 'queued').map((entry) => entry.key)).toEqual([acmeJob('eng-1'), acmeJob('eng-2')].map((url) => flow!.item(url)!.key));

    // UI: "Resume". The service turns the first away every time, so it fails; UI: its "Dismiss".
    flow!.service.rateLimitNextCreates = 99;
    await flow!.resumeQueue(EVALUATE_QUEUE);
    expect(flow!.listQueue(EVALUATE_QUEUE).find((entry) => entry.key === flow!.item(acmeJob('eng-1'))!.key)).toMatchObject({ status: 'failed' });
    flow!.cancelQueueEntry(EVALUATE_QUEUE, acmeJob('eng-1'));
    expect(flow!.listQueue(EVALUATE_QUEUE).find((entry) => entry.key === flow!.item(acmeJob('eng-1'))!.key)).toMatchObject({ status: 'cancelled' });
  });
  it('38. queued work for a service with no browser profile chosen waits for one instead of failing', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    await flow!.collect(boards);
    // The service's context names a profile this machine has no profile called.
    flow!.chooseContextProfile('Work');
    await flow!.evaluate([acmeJob('eng-1')]);
    expect(flow!.automation.getState().queues[EVALUATE_QUEUE]).toMatchObject({ paused: true, pauseReason: 'no_profile' });
    expect(flow!.listQueue(EVALUATE_QUEUE)[0]).toMatchObject({ status: 'queued', attempts: 0 });

    // UI: the context's "Change profile…", then the queue's "Resume".
    flow!.chooseContextProfile('Service');
    await flow!.resumeQueue(EVALUATE_QUEUE);
    expect(flow!.item(acmeJob('eng-1'))?.fields.evaluation).toBe('ready');
  });
  it('39. an account check that gets no answer ends in an error, never waiting past its deadline, and can be checked again', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    // After a restart nothing is known about the account; the service does not answer.
    flow!.restartApp();
    flow!.settings.update((settings) => ({ ...settings, accounts: {} }));
    const release = flow!.host.holdRequests('/api/session');
    const startedAt = flow!.clock.now();
    let checked: { status: string; error: string | null } | null = null;
    void flow!.probe().then((state) => {
      checked = state;
    });
    await flow!.clock.runUntil(() => checked !== null);
    expect(flow!.clock.now() - startedAt).toBeLessThanOrEqual(SESSION_CHECK_TIMEOUT_MS);
    // The request's own limit answers first here; the deadline covers waits before it (its turn, the page loading).
    expect(checked).toMatchObject({ status: 'unknown', error: '"Session" timed out after 15s.' });

    // UI: "Check again", once the service answers.
    release();
    expect(await flow!.probe()).toMatchObject({ status: 'signed-in', error: null });
  });
  it('40. an account check stuck before its request (its worker never ready) ends in an error at its deadline', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    flow!.restartApp();
    flow!.settings.update((settings) => ({ ...settings, accounts: {} }));
    // The new app's first worker window never finishes opening.
    flow!.host.createWorker = () => new Promise<string>(() => undefined);
    const startedAt = flow!.clock.now();
    let checked: { status: string; error: string | null } | null = null;
    void flow!.probe().then((state) => {
      checked = state;
    });
    await flow!.clock.runUntil(() => checked !== null);
    expect(flow!.clock.now() - startedAt).toBe(SESSION_CHECK_TIMEOUT_MS);
    expect(checked).toMatchObject({ status: 'unknown', error: 'Couldn’t reach Mock Analysis: no answer within 45s.' });
  });
  it('41. a link to a site the document\'s web plugins use opens in Galaxy\'s browser window, in their profile', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    // The flow's collection is not in the document; only its web API block is.
    const report = `${new URL(flow!.api.capability.pageUrl).origin}/analyses/1`;
    expect(flow!.openLink(report)).toBe(true);
    await flow!.settle();
    expect(flow!.host.isUserWindowVisible('service')).toBe(true);
    expect(flow!.print()).toContain('user window (service) → ');
    // Anywhere else opens in the default browser, as before.
    expect(flow!.openLink('https://elsewhere.test/page')).toBe(false);
  });
  it('42. a service that publishes what documents may do: the block asks for permissions, and gets only their endpoints', async () => {
    publishedServices.enabled = true;
    // The document names the service and one of its permissions; the service's published file says what that allows.
    flow = createMockFlow({
      document: { build: () => buildSearchDocument({ webApi: { capabilityId: 'analysis', service: ANALYSIS_ORIGIN, permissions: ['analyses'] }, queues: mockQueueBlocks(mockAnalysisService()) }) },
    });
    const fetchFile = (url: string, limits: { maxBytes: number }) => flow!.host.fetchFile(url, limits);
    await loadPublishedService(ANALYSIS_ORIGIN, fetchFile, true);
    const capability = () => readWebAutomationBlocks(flow!.document).webApis[0].config.capability!;
    expect(capability().endpoints.map((endpoint) => endpoint.id).sort()).toEqual(['create-analysis', 'get-analysis', 'logout', 'open-source', 'session']);
    expect(capability().published).toEqual({ permissions: [{ id: 'analyses', description: 'Analyze texts against your stored documents', changesData: true }] });

    flow.bindProfiles(listingCollection([ACME]), capability());
    flow.approve(capability());
    await flow.signIn(capability());
    await flow.completeLogin();
    expect(flow.automation.getState().sessions[0]).toMatchObject({ status: 'signed-in' });
    // Not one of the permissions it asked for: the block has no such endpoint.
    await expect(flow.callEndpoint('profile', {}, capability())).rejects.toThrow(/has no endpoint "profile"/);

    // The service changes an endpoint within the granted permission: it owns that, so nothing is asked again.
    const endpoints = flow.service.published.endpoints as Array<Record<string, unknown>>;
    flow.service.published = { ...flow.service.published, endpoints: endpoints.map((endpoint) => (endpoint.id === 'get-analysis' ? { ...endpoint, description: 'Reads an analysis.' } : endpoint)) };
    await loadPublishedService(ANALYSIS_ORIGIN, fetchFile, true);
    expect(flow.reviewWebApi(capability())).toMatchObject({ reason: 'authorized' });

    // The document asks for another permission: approved again, naming what changed.
    const block = readWebAutomationBlocks(flow.document).webApis[0].block;
    block.text = settingsText({ ...storedSettings(block), permissions: ['analyses', 'account'] });
    expect(flow.reviewWebApi(capability())).toMatchObject({ reason: 'capability-changed', changedCategories: ['permissions'] });

    // A permission the service does not offer is refused, naming it.
    block.text = settingsText({ ...storedSettings(block), permissions: ['analyses', 'billing'] });
    expect(readWebApiBlockConfig(blockSettings(block))).toEqual({ ok: false, errors: ['app.mock-analysis.test’s published file offers no permission "billing".'] });
  });
  it('43. a service\'s published file that could not be read: the block says why, and reads it on Try again', async () => {
    publishedServices.enabled = true;
    flow = createMockFlow({
      document: { build: () => buildSearchDocument({ webApi: { capabilityId: 'analysis', service: ANALYSIS_ORIGIN, permissions: ['analyses'] }, queues: mockQueueBlocks(mockAnalysisService()) }) },
    });
    // The service serves something that is not its published file.
    flow.service.published = ['not', 'an', 'object'] as unknown as Record<string, unknown>;
    expect(await flow.automation.fetchPublishedService(ANALYSIS_ORIGIN, true)).toEqual({ status: 'failed', error: 'Its published file is not a JSON object.' });
    // The block says why.
    expect(readWebApiBlockConfig({ schemaVersion: 1, capabilityId: 'analysis', service: ANALYSIS_ORIGIN, permissions: ['analyses'] })).toEqual({
      ok: false,
      errors: ['Couldn’t read app.mock-analysis.test’s published file: Its published file is not a JSON object.'],
    });

    // The service fixes it; UI: "Try again".
    flow.service.published = analysisServiceManifest();
    expect(await flow.automation.fetchPublishedService(ANALYSIS_ORIGIN, true)).toMatchObject({ status: 'loaded' });
    expect(readWebAutomationBlocks(flow.document).webApis[0].config.capability?.published?.permissions.map((permission) => permission.id)).toEqual(['analyses']);
    expect(flow.print()).toContain('read app.mock-analysis.test’s published file');
  });
  it('44. services\' published files turned off: a block that names a service is refused, and nothing is fetched', async () => {
    flow = createMockFlow({
      document: { build: () => buildSearchDocument({ webApi: { capabilityId: 'analysis', service: ANALYSIS_ORIGIN, permissions: ['analyses'] }, queues: mockQueueBlocks(mockAnalysisService()) }) },
    });
    await flow.settle();
    expect(readWebApiBlockConfig({ schemaVersion: 1, capabilityId: 'analysis', service: ANALYSIS_ORIGIN, permissions: ['analyses'] })).toEqual({ ok: false, errors: [PUBLISHED_SERVICES_OFF] });
    expect(readWebAutomationBlocks(flow.document).webApis).toEqual([]);
    // Opening the document asked the service for nothing.
    expect(flow.print()).not.toContain('published file');
  });

  it('45. a script that shows a collection\'s output hears the key of each record the output writes, and a handler with the same key replaces the earlier one', async () => {
    const boards = listingCollection([ACME]);
    const api = mockAnalysisService();
    flow = createMockFlow({
      document: {
        build: () => buildSearchDocument({
          webApi: structuredClone(api.capability),
          collection: { ...structuredClone(boards), output: { store: LISTING_STORE_CONFIG, policy: { onExisting: 'keep', keepGoodOnFailure: true } } },
          queues: mockQueueBlocks(api),
        }),
        store: LISTING_STORE_CONFIG,
      },
    });
    flow.bindProfiles(boards);
    flow.approve();
    const replaced: string[] = [];
    const heard: string[] = [];
    flow.automation.onRecordsWritten(boards.capabilityId, 'job-list', ({ keys }) => replaced.push(...keys));
    flow.automation.onRecordsWritten(boards.capabilityId, 'job-list', ({ keys }) => heard.push(...keys));
    await flow.collect(boards, undefined, flow.output(boards.capabilityId));
    expect(replaced).toEqual([]);
    expect(heard.length).toBeGreaterThan(0);
    // Each record written is heard: a job listed, then read, twice.
    expect([...new Set(heard)].sort()).toEqual(flow.items.list().map((item) => item.key).sort());
  });
  it('46. each new item is in the document as soon as its list shows it, listed, and then its page is read', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    const written: CollectedRecord[] = [];
    const sink = createRecordSink(flow!.items, DEFAULT_RECORD_SINK_CONFIG);
    const run = await flow!.collect(boards, undefined, { onRecord: (record) => { written.push(record); sink.onRecord(record); }, isKnown: sink.isKnown });
    expect(run).toMatchObject({ status: 'done', listed: 0 });
    // Every item listed before any page was read: the list is read first, and each item written as it is found.
    const firstRead = written.findIndex((record) => record.state === 'ok');
    expect(written.slice(0, firstRead).every((record) => record.state === 'listed')).toBe(true);
    expect(written.filter((record) => record.state === 'listed').map((record) => record.key).sort()).toEqual(written.filter((record) => record.state === 'ok').map((record) => record.key).sort());
    expect(flow!.items.list().every((item) => item.state === 'ok')).toBe(true);
  });

  it('47. a collection that reads only lists: its items are listed, and reading them later keeps what their lists showed, each said as it starts', async () => {
    const boards = listingCollection([ACME], { readItemPages: false, startPages: [{ id: 'acme', url: ACME, values: { company: 'Acme' } }] });
    await signedInFlow(boards);
    const run = await flow!.collect(boards);
    expect(run).toMatchObject({ status: 'done', collected: 0, problems: 0 });
    expect(run.listed).toBeGreaterThan(0);
    expect(run.startPages.acme).toMatchObject({ listed: run.listed, toCollect: 0 });
    const listed = flow!.items.list();
    expect(listed.map((item) => item.state)).toEqual(listed.map(() => 'listed'));
    expect(listed[0].fields).toMatchObject({ company: 'Acme', title: expect.any(String) });
    expect(listed[0].fields.description).toBeUndefined();

    // Read when asked for, in the order asked, with what each list showed: the page adds to it. The consumer is told as
    // each page starts being read, before its record is written.
    const sink = createRecordSink(flow!.items, DEFAULT_RECORD_SINK_CONFIG);
    const told: string[] = [];
    const asked = [...listed].reverse();
    const read = flow!.automation.extractItems(boards, asked.map((item) => ({ url: item.url, values: item.fields })), {
      ...sink,
      reading: (key) => told.push(`reading ${key}`),
      onRecord: (record) => {
        told.push(`written ${record.key}`);
        sink.onRecord(record);
      },
    });
    await flow!.settle();
    expect(told).toEqual(asked.flatMap((item) => [`reading ${item.key}`, `written ${item.key}`]));
    expect(await read.done).toMatchObject({ status: 'done', collected: listed.length, problems: 0 });
    for (const item of flow!.items.list()) {
      expect(item.state).toBe('ok');
      expect(item.fields).toMatchObject({ company: 'Acme', title: listed.find((before) => before.key === item.key)!.fields.title, description: expect.any(String) });
    }

    // Listed again by the next run, they stay as their pages were read.
    await flow!.collect(boards);
    expect(flow!.items.list().every((item) => item.state === 'ok')).toBe(true);
  });

  it('48. Retry: an item that couldn\'t be read keeps what its list showed, and is read again once its setup reads it', async () => {
    const boards = listingCollection([ACME], { patterns: [], startPages: [{ id: 'acme', url: ACME, values: { company: 'Acme' } }] });
    await signedInFlow(boards);
    const listOnly = flow!.addSiteSetups(boards, { id: 'acme-ats', name: 'Mock ATS', patterns: [{ ...atsListingPattern, siteId: 'acme-ats' }] });
    const failed = await flow!.collect(listOnly);
    expect(failed.problemPages.length).toBeGreaterThan(0);
    expect(failed.problemPages[0]).toMatchObject({ kind: 'item', siteId: 'acme-ats', values: { company: 'Acme', title: expect.any(String) } });

    // Its setup now reads item pages (an example added), and the problems are read again.
    const fixed = flow!.addSiteSetups(listOnly, { id: 'acme-ats', name: 'Mock ATS', patterns: [{ ...atsListingPattern, siteId: 'acme-ats' }, { ...atsDetailPattern, siteId: 'acme-ats' }] });
    const retried = flow!.automation.extractItems(fixed, failed.problemPages.map(({ url, values, siteId }) => ({ url, values, siteId })), createRecordSink(flow!.items, DEFAULT_RECORD_SINK_CONFIG));
    await flow!.settle();
    expect(await retried.done).toMatchObject({ status: 'done', collected: failed.problemPages.length, problems: 0 });
    expect(flow!.items.list().every((item) => item.state === 'ok' && item.fields.company === 'Acme')).toBe(true);
  });
  it('48b. what is being read on items\' own pages is Galaxy\'s: one open, the rest waiting; nothing once the run ends', async () => {
    const boards = listingCollection([`${ATS_ORIGIN}/wonka/jobs`], { patterns: [], readItemPages: false });
    await signedInFlow(boards);
    const siteId = 'wonka-ats';
    const setup = flow!.addSiteSetups(boards, { id: siteId, name: 'Mock ATS', patterns: [{ ...atsListingPattern, siteId }, { ...atsDetailPattern, siteId }] });
    const listed = await flow!.collect(setup);
    expect(listed.listedItems).toHaveLength(2);
    expect(flow!.inProgress(setup.capabilityId)).toEqual({ waiting: [], reading: [] });
    // Its pages read (Wonka's ask a person first): the first is open, waiting for them, and the second waits its turn.
    const run = flow!.automation.extractItems(setup, listed.listedItems, createRecordSink(flow!.items, DEFAULT_RECORD_SINK_CONFIG));
    await flow!.settle();
    const keys = listed.listedItems.map((item) => flow!.items.list().find((record) => record.url === item.url)!.key);
    expect(flow!.inProgress(setup.capabilityId)).toEqual({ waiting: [keys[1]], reading: [keys[0]] });
    // Stopped, nothing is read any more.
    flow!.automation.stopCollection(run.runId);
    await run.done;
    expect(flow!.inProgress(setup.capabilityId)).toEqual({ waiting: [], reading: [] });
  });

  it('49. pages the output says to leave unread: those items stay listed, counted apart, and are read when asked for', async () => {
    const boards = listingCollection([ACME]);
    await signedInFlow(boards);
    const sink = createRecordSink(flow!.items, DEFAULT_RECORD_SINK_CONFIG);
    // The output leaves unread the page of each item whose list title it was told to skip.
    const skipped = (key: string) => /Product Manager/i.test(String(flow!.items.get(key)?.fields.title ?? ''));
    const run = await flow!.collect(boards, undefined, { ...sink, onRecord: (record) => { sink.onRecord(record); }, readsPage: (key) => !skipped(key) });
    const items = flow!.items.list();
    const unread = items.filter((item) => skipped(item.key));
    expect(unread.length).toBeGreaterThan(0);
    expect(run).toMatchObject({ status: 'done', leftUnread: unread.length, listed: 0, collected: items.length - unread.length, problems: 0 });
    expect(run.listedItems).toEqual([]);
    expect(unread.every((item) => item.state === 'listed')).toBe(true);
    expect(items.filter((item) => !skipped(item.key)).every((item) => item.state === 'ok')).toBe(true);

    // Asked for, its page is read.
    const read = flow!.automation.extractItems(boards, [{ url: unread[0].url }], sink);
    await flow!.settle();
    expect(await read.done).toMatchObject({ collected: 1 });
    expect(flow!.items.get(unread[0].key)?.state).toBe('ok');
  });
});
