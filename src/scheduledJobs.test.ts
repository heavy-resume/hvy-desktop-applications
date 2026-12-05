import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mainMocks = vi.hoisted(() => ({
  documentSessions: new Map<string, { documentId: string; versionId: string; source: { path: string } }>(),
  rerender: vi.fn(),
  saveCurrentDocument: vi.fn(async () => undefined),
  closeCurrentDocument: vi.fn(async () => undefined),
  checkpointDocument: vi.fn(async () => true),
  selectDocumentTab: vi.fn(),
}));
const automation = vi.hoisted(() => {
  const opened = {
    setUnattended: vi.fn(),
    pluginAuthorization: () => 'enabled',
    // Whether the job's document has background work left (entryPoints.ts isBusy).
    busy: false,
    automation: { isBusy: () => opened.busy, getState: () => ({ queues: {}, runs: [] }) },
  };
  return opened;
});
// The job's document's mount: its load scripts done once whenLoaded resolves.
const mount = vi.hoisted(() => ({ whenLoaded: async () => undefined as void }));
// Whether Galaxy is keeping the computer from idle sleep (backend.ts setKeepAwake).
const keepAwake = vi.hoisted(() => vi.fn(async (_on: boolean) => undefined));
const scripting = vi.hoisted(() => ({ runUserScript: vi.fn(async () => ({ ok: true })) }));
const schedule = vi.hoisted(() => ({
  blockId: 'schedule',
  config: { jobs: [{ id: 'fetch', name: 'Fetch', script: 'fetch_due' }], paused: {}, scripts: { fetch_due: '' }, scriptLibraries: [] },
}));

vi.mock('./main', () => mainMocks);
// The awake clock (awakeClock.ts): the time since the test began, less what a test spends asleep.
const awake = vi.hoisted(() => ({ asleepMs: 0 }));
vi.mock('./awakeClock', () => ({ startAwakeClock: () => undefined, awakeNow: () => Date.now() - awake.asleepMs }));
vi.mock('./ui/screenCover', () => ({ behindScreenCover: (task: () => Promise<unknown>) => task() }));
vi.mock('./backend', async (importOriginal) => ({ ...await importOriginal<typeof import('./backend')>(), saveAppSettings: vi.fn(async (settings: unknown) => settings), setKeepAwake: keepAwake }));
vi.mock('./webAutomation/app', () => ({ documentAutomationFor: () => automation }));
vi.mock('./webAutomation/documentBlocks', () => ({ readWebAutomationBlocks: () => ({ schedules: [schedule] }) }));
vi.mock('../../heavy-file-format/src/plugins/scripting/wrapper', () => scripting);

import { startScheduledJobs } from './scheduledJobs';
import { resetRuntimeDocuments, runtimeDocumentForFile, updateRuntimeDocumentFile } from './runtimeDocuments';
import { state } from './state';
import { runScheduledJobNow } from './webAutomation/scheduleStore';

describe('scheduled jobs', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { addEventListener: vi.fn(), setInterval: vi.fn(), setTimeout: globalThis.setTimeout });
    resetRuntimeDocuments();
    mainMocks.documentSessions.clear();
    state.document = null;
    state.scheduledJobRuns = {};
    automation.busy = false;
    mount.whenLoaded = async () => undefined;
    scripting.runUserScript.mockClear();
    mainMocks.saveCurrentDocument.mockClear();
    mainMocks.closeCurrentDocument.mockClear();
    mainMocks.checkpointDocument.mockClear();
    startScheduledJobs();
    keepAwake.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('saves and closes the tab it opened even when its file was renamed while the job ran', async () => {
    const file = runtimeDocumentForFile({ path: '/workspace/jobs.hvy', name: 'jobs.hvy', extension: '.hvy' });
    state.appSettings = { ...state.appSettings, scheduledDocuments: { [file.documentId]: { name: 'jobs.hvy', idleMinutes: 5, jobs: [], choices: {}, scheduledFrom: {}, lastResults: {} } } };
    // Opening the job's document makes it the open document, as the app does.
    mainMocks.selectDocumentTab.mockImplementation(async () => {
      state.document = { documentId: file.documentId, versionId: file.workingVersionId, source: file, dirty: false, mounted: { document: {}, mount } } as never;
    });

    await runScheduledJobNow(file.documentId, 'fetch');
    expect(state.scheduledJobRuns[file.documentId]).toEqual({ job: 'Fetch' });

    updateRuntimeDocumentFile(file, { path: '/workspace/notes/jobs.hvy', name: 'jobs.hvy', extension: '.hvy' });
    await vi.advanceTimersByTimeAsync(6 * 60_000);

    expect(mainMocks.saveCurrentDocument).toHaveBeenCalled();
    expect(mainMocks.closeCurrentDocument).toHaveBeenCalledWith({ discard: true });
    expect(state.scheduledJobRuns).toEqual({});
  });

  it('runs the job\'s script once its document has loaded, not while its load scripts still run', async () => {
    const file = runtimeDocumentForFile({ path: '/workspace/finra.hvy', name: 'finra.hvy', extension: '.hvy' });
    state.appSettings = { ...state.appSettings, scheduledDocuments: { [file.documentId]: { name: 'finra.hvy', idleMinutes: 5, jobs: [], choices: {}, scheduledFrom: {}, lastResults: {} } } };
    mainMocks.selectDocumentTab.mockReset();
    mainMocks.selectDocumentTab.mockImplementation(async () => {
      state.document = { documentId: file.documentId, versionId: file.workingVersionId, source: file, dirty: false, mounted: { document: {}, mount } } as never;
    });
    let loaded: () => void = () => undefined;
    mount.whenLoaded = () => new Promise<void>((resolve) => { loaded = resolve; });

    const run = runScheduledJobNow(file.documentId, 'fetch');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mainMocks.selectDocumentTab).toHaveBeenCalled();
    expect(scripting.runUserScript).not.toHaveBeenCalled();

    loaded();
    await run;
    expect(scripting.runUserScript).toHaveBeenCalledTimes(1);
  });

  it('keeps the tab it opened while its document has background work, however quiet, and saves and closes it once that ends', async () => {
    const file = runtimeDocumentForFile({ path: '/workspace/finra.hvy', name: 'finra.hvy', extension: '.hvy' });
    state.appSettings = { ...state.appSettings, scheduledDocuments: { [file.documentId]: { name: 'finra.hvy', idleMinutes: 5, jobs: [], choices: {}, scheduledFrom: {}, lastResults: {} } } };
    mainMocks.selectDocumentTab.mockReset();
    mainMocks.selectDocumentTab.mockImplementation(async () => {
      state.document = { documentId: file.documentId, versionId: file.workingVersionId, source: file, dirty: false, mounted: { document: {}, mount } } as never;
    });

    // Its download waits for a queue slot: nothing happens in it for most of an hour, but its work isn't done.
    automation.busy = true;
    await runScheduledJobNow(file.documentId, 'fetch');
    await vi.advanceTimersByTimeAsync(50 * 60_000);
    expect(mainMocks.saveCurrentDocument).not.toHaveBeenCalled();
    expect(state.scheduledJobRuns[file.documentId]).toEqual({ job: 'Fetch' });

    automation.busy = false;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(mainMocks.saveCurrentDocument).toHaveBeenCalled();
    expect(mainMocks.closeCurrentDocument).toHaveBeenCalledWith({ discard: true });
    expect(state.scheduledJobRuns).toEqual({});
  });

  it('marks a job whose work never ends after an hour awake, not counting the time the computer slept', async () => {
    const file = runtimeDocumentForFile({ path: '/workspace/finra.hvy', name: 'finra.hvy', extension: '.hvy' });
    state.appSettings = { ...state.appSettings, scheduledDocuments: { [file.documentId]: { name: 'finra.hvy', idleMinutes: 5, jobs: [], choices: {}, scheduledFrom: {}, lastResults: {} } } };
    mainMocks.selectDocumentTab.mockReset();
    mainMocks.selectDocumentTab.mockImplementation(async () => {
      state.document = { documentId: file.documentId, versionId: file.workingVersionId, source: file, dirty: false, mounted: { document: {}, mount } } as never;
    });
    automation.busy = true;
    await runScheduledJobNow(file.documentId, 'fetch');

    // Four hours asleep, woken for a minute every 15 (as Friday evening): about 16 minutes awake.
    for (let wake = 0; wake < 16; wake += 1) {
      await vi.advanceTimersByTimeAsync(60_000);
      vi.setSystemTime(Date.now() + 14 * 60_000);
      awake.asleepMs += 14 * 60_000;
    }
    expect(state.scheduledJobRuns[file.documentId]).toEqual({ job: 'Fetch' });

    await vi.advanceTimersByTimeAsync(45 * 60_000);
    expect(state.scheduledJobRuns[file.documentId]).toEqual({ job: 'Fetch', problem: 'what it started didn’t finish' });
    expect(mainMocks.saveCurrentDocument).not.toHaveBeenCalled();
  });

  it('writes the tab it opened to its file each minute awake while its work runs, not counting time asleep', async () => {
    const file = runtimeDocumentForFile({ path: '/workspace/finra.hvy', name: 'finra.hvy', extension: '.hvy' });
    state.appSettings = { ...state.appSettings, scheduledDocuments: { [file.documentId]: { name: 'finra.hvy', idleMinutes: 5, jobs: [], choices: {}, scheduledFrom: {}, lastResults: {} } } };
    mainMocks.selectDocumentTab.mockReset();
    mainMocks.selectDocumentTab.mockImplementation(async () => {
      state.document = { documentId: file.documentId, versionId: file.workingVersionId, source: file, dirty: false, mounted: { document: {}, mount } } as never;
    });
    automation.busy = true;
    await runScheduledJobNow(file.documentId, 'fetch');

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(mainMocks.checkpointDocument.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(mainMocks.checkpointDocument).toHaveBeenCalledWith(file.workingVersionId);

    // Asleep for an hour: no checkpoints for time without the CPU.
    const before = mainMocks.checkpointDocument.mock.calls.length;
    vi.setSystemTime(Date.now() + 60 * 60_000);
    awake.asleepMs += 60 * 60_000;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(mainMocks.checkpointDocument.mock.calls.length - before).toBeLessThanOrEqual(1);

    automation.busy = false;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(mainMocks.saveCurrentDocument).toHaveBeenCalled();
  });

  it('starts one of two jobs due at once, holding the lock while it decides and starts, and Run now waits for it', async () => {
    const files = ['/workspace/a.hvy', '/workspace/b.hvy'].map((path) => runtimeDocumentForFile({ path, name: path.split('/').pop()!, extension: '.hvy' }));
    // Both due, a's the longer overdue.
    const scheduled = (name: string, from: number) => ({ name, idleMinutes: 0, jobs: [{ id: 'fetch', name: 'Fetch', timing: { every: 60 } }], choices: { fetch: { on: true } }, scheduledFrom: { fetch: from }, lastResults: {} });
    state.appSettings = { ...state.appSettings, scheduledJobsAtOnce: 1, scheduledDocuments: Object.fromEntries(files.map((file, index) => [file.documentId, scheduled(file.name, index * 60_000)])) };
    // Opening a job's document takes a while: the lock is held all that time.
    let opened: () => void = () => undefined;
    mainMocks.selectDocumentTab.mockReset();
    mainMocks.selectDocumentTab.mockImplementation((path: string) => new Promise<void>((resolve) => {
      opened = () => {
        const file = files.find((candidate) => candidate.path === path || candidate.workingVersionId === path)!;
        state.document = { documentId: file.documentId, versionId: file.workingVersionId, source: file, dirty: false, mounted: { document: {}, mount } } as never;
        resolve();
      };
    }));
    const tick = vi.mocked(window.setInterval).mock.calls.at(-1)![0] as () => void;

    tick();
    tick();
    let ranNow = false;
    void runScheduledJobNow(files[1].documentId, 'fetch').then(() => {
      ranNow = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(mainMocks.selectDocumentTab).toHaveBeenCalledTimes(1);
    expect(ranNow).toBe(false);

    opened();
    await vi.advanceTimersByTimeAsync(0);
    // The first job is busy, so the next due one waits; Run now, pressed meanwhile, goes once the lock is free.
    expect(Object.keys(state.scheduledJobRuns)).toEqual([files[0].documentId]);
    expect(mainMocks.selectDocumentTab).toHaveBeenCalledTimes(2);
    opened();
    await vi.advanceTimersByTimeAsync(0);
    // Then back to the tab that was open.
    opened();
    await vi.advanceTimersByTimeAsync(0);
    expect(ranNow).toBe(true);
    expect(Object.keys(state.scheduledJobRuns)).toEqual([files[0].documentId, files[1].documentId]);
  });

  it('keeps a due job waiting while the user works, however long, and starts it once they are idle', async () => {
    const file = runtimeDocumentForFile({ path: '/workspace/waits.hvy', name: 'waits.hvy', extension: '.hvy' });
    state.appSettings = { ...state.appSettings, scheduledJobsAtOnce: 1, scheduledDocuments: { [file.documentId]: { name: 'waits.hvy', idleMinutes: 5, jobs: [{ id: 'fetch', name: 'Fetch', timing: { every: 60 } }], choices: { fetch: { on: true } }, scheduledFrom: { fetch: 0 }, lastResults: {} } } };
    mainMocks.selectDocumentTab.mockReset();
    mainMocks.selectDocumentTab.mockImplementation(async () => {
      state.document = { documentId: file.documentId, versionId: file.workingVersionId, source: file, dirty: false, mounted: { document: {}, mount } } as never;
    });
    const tick = vi.mocked(window.setInterval).mock.calls.at(-1)![0] as () => void;
    const input = vi.mocked(window.addEventListener).mock.calls.find(([type]) => type === 'keydown')![1] as () => void;

    // Two hours of the user typing every minute: it waits, and nothing is recorded as skipped.
    for (let minute = 0; minute < 120; minute += 1) {
      input();
      tick();
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(state.scheduledJobWaits).toEqual({ [`${file.documentId}\u0000fetch`]: 'you to be idle' });
    expect(state.appSettings.scheduledDocuments[file.documentId].lastResults).toEqual({});

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.appSettings.scheduledDocuments[file.documentId].lastResults.fetch?.outcome).toBe('triggered');
    expect(state.scheduledJobWaits).toEqual({});
  });

  it('saves and closes the tab it opened as soon as its work ends, while the user works in another tab, keeping the computer awake until then', async () => {
    const file = runtimeDocumentForFile({ path: '/workspace/finra.hvy', name: 'finra.hvy', extension: '.hvy' });
    // The user works in another tab.
    const notes = runtimeDocumentForFile({ path: '/workspace/notes.hvy', name: 'notes.hvy', extension: '.hvy' });
    state.appSettings = { ...state.appSettings, scheduledJobsAtOnce: 1, scheduledDocuments: { [file.documentId]: { name: 'finra.hvy', idleMinutes: 5, jobs: [], choices: {}, scheduledFrom: {}, lastResults: {} } } };
    const open = (opened: typeof file) => {
      state.document = { documentId: opened.documentId, versionId: opened.workingVersionId, source: opened, dirty: false, mounted: { document: {}, mount } } as never;
    };
    open(notes);
    mainMocks.selectDocumentTab.mockReset();
    mainMocks.selectDocumentTab.mockImplementation(async (path: string) => {
      if (path === notes.workingVersionId) return open(notes);
      // Opened as a tab, which stays open in the background.
      mainMocks.documentSessions.set(file.workingVersionId, { documentId: file.documentId, versionId: file.workingVersionId, source: file });
      open(file);
    });
    const input = vi.mocked(window.addEventListener).mock.calls.find(([type]) => type === 'keydown')![1] as () => void;

    automation.busy = true;
    await runScheduledJobNow(file.documentId, 'fetch');
    expect(keepAwake.mock.calls).toEqual([[true]]);

    input();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mainMocks.saveCurrentDocument).not.toHaveBeenCalled();

    // Its work ends while the user is typing.
    automation.busy = false;
    input();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(mainMocks.saveCurrentDocument).toHaveBeenCalled();
    expect(mainMocks.closeCurrentDocument).toHaveBeenCalledWith({ discard: true });
    expect(state.scheduledJobRuns).toEqual({});
    expect(keepAwake.mock.calls).toEqual([[true], [false]]);
  });

  it('lets go of a keep-awake held from before the page reloaded when it starts', () => {
    keepAwake.mockClear();
    startScheduledJobs();
    expect(keepAwake.mock.calls).toEqual([[false]]);
  });
});
