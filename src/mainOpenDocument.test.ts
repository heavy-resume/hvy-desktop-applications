import { beforeEach, describe, expect, it, vi } from 'vitest';

// Opening documents (main.ts). A background tab's kept mount: switching away from a document whose web automation is open keeps its mount,
// and switching back puts that same mount back, without reading the file again. Its queues live on in the app, paused or
// idle, and answer to that mount's scripts and plugin approvals (scenarios 7d and 9a show what happens without it).

/** Just enough of an element for the document pane: the mount is a stand-in, so nothing is drawn into it. */
function fakeElement(): HTMLElement {
  const element = {
    id: 'document-host',
    className: 'document-host',
    style: { setProperty: vi.fn(), removeProperty: vi.fn() },
    classList: { toggle: vi.fn(), add: vi.fn(), remove: vi.fn(), contains: () => false },
    replaceWith: vi.fn(),
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    contains: () => false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  return element as unknown as HTMLElement;
}

const mocks = vi.hoisted(() => ({
  automationOpen: new Set<object>(),
  readFile: vi.fn(),
  mounts: [] as Array<{ document: object; destroy: ReturnType<typeof vi.fn> }>,
}));

vi.mock('./styles.css', () => ({}));
vi.mock('./webAutomation/app', () => ({
  hasWebAutomation: (document: object) => mocks.automationOpen.has(document),
  releaseWebAutomation: vi.fn(),
  setAutomationChangeMarker: vi.fn(),
  setOpenDocumentCheck: vi.fn(),
}));
vi.mock('./hvy', () => ({
  deserializeHvy: vi.fn(async () => ({ sections: [], meta: {} })),
  mountHvyDocument: vi.fn(async (_root: HTMLElement, document: object) => {
    const mount = { destroy: vi.fn(), detach: vi.fn(), attach: vi.fn(), getChatState: () => null };
    mocks.mounts.push({ document, destroy: mount.destroy });
    return { document, mount };
  }),
  isMountedDocumentDirty: () => false,
  getMountedRecoveryState: () => null,
  applyMountedRecoveryState: vi.fn(),
  markMountedDocumentSaved: vi.fn(),
  powerScriptDescriptors: () => [],
}));
vi.mock('./backend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./backend')>()),
  readDocumentFile: mocks.readFile,
  saveAppSettings: vi.fn(async (settings: unknown) => settings),
  saveDocumentColorPreference: vi.fn(async () => ({})),
  saveDocumentModePreference: vi.fn(async () => ({})),
}));
vi.mock('./ui', () => ({
  render: () => main.mountRoot,
  renderAllAroundDocument: vi.fn(),
  renderModals: vi.fn(),
}));
vi.mock('./ui/toast', () => ({ showToast: vi.fn() }));
vi.mock('./mainHandlers', () => ({ createHandlers: () => ({}) }));
vi.mock('./mainStartup', () => ({ applyAppColorTheme: vi.fn(), boot: vi.fn(async () => undefined), refreshRecents: vi.fn(async () => undefined) }));
vi.mock('./mainDocumentFileMonitor', () => ({ startDocumentFileMonitor: vi.fn() }));
vi.mock('./mainWorkspaceUtils', () => ({ syncFileMenuState: vi.fn() }));
vi.mock('./embeddingIndex', () => ({ attachMatchingSidecarEmbeddingIndex: vi.fn(async () => false), writePreparedDocumentEmbeddingSidecar: vi.fn() }));
vi.mock('./documentHistory', () => ({ initializeDocumentHistory: vi.fn() }));
vi.mock('./documentViewState', () => ({ captureDocumentViewState: () => null, restoreDocumentViewState: vi.fn(async () => undefined) }));
vi.mock('./templateExamplePersistence', () => ({ updateOpenedTemplateExample: vi.fn(async () => false) }));
vi.mock('./mainWorkspaceFilter', () => ({
  createWorkspaceFilterSnapshotForDocument: vi.fn(async () => null),
  normalizeFilePath: (path: string) => path,
  workspaceFileAiAccess: () => ({ archived: false, locked: false, hiddenFromAI: false, readOnly: false, encryptedAIAllowed: false }),
}));

const main = await import('./main');
const { rememberParsedBytes } = await import('./documentFileChanges');
const { deserializeHvy } = await import('./hvy');
const { selectDocumentTab } = await import('./mainDocumentSave');
const { state } = await import('./state');

function file(name: string) {
  return { path: `/workspace/${name}`, name, extension: '.hvy' as const, bytes: new Uint8Array([1]) };
}

describe('background tabs', () => {
  beforeEach(() => {
    vi.stubGlobal('document', { documentElement: fakeElement(), body: fakeElement(), createElement: () => fakeElement(), querySelector: () => null, querySelectorAll: () => [], addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('window', { requestAnimationFrame: () => 0, cancelAnimationFrame: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn() });
    vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} });
    mocks.automationOpen.clear();
    mocks.mounts.length = 0;
    mocks.readFile.mockImplementation(async (path: string) => file(path.split('/').pop()!));
    main.setMountRoot(fakeElement());
    state.document = null;
  });

  it('keeps a tab\'s mount while its web automation is open, though its queues are idle or paused, and puts it back without reading the file', async () => {
    await main.openDocument(file('finra.hvy'));
    const finra = state.document!;
    const mounted = finra.mounted!;
    // Its queues paused (the script's stop(), or waiting on the user): no background work, but its automation is open.
    mocks.automationOpen.add(mounted.document);

    await main.openDocument(file('other.hvy'));
    expect(mocks.mounts[0].destroy).not.toHaveBeenCalled();
    expect(main.hasParkedMount(finra.versionId)).toBe(true);

    mocks.readFile.mockClear();
    await selectDocumentTab(finra.versionId);
    expect(state.document?.mounted).toBe(mounted);
    expect(mocks.readFile).not.toHaveBeenCalled();
    expect(mocks.mounts[0].destroy).not.toHaveBeenCalled();
  });

  it('lets a tab\'s mount go when its document has no web automation', async () => {
    await main.openDocument(file('notes.hvy'));
    const notes = state.document!;

    await main.openDocument(file('other.hvy'));
    expect(mocks.mounts[0].destroy).toHaveBeenCalled();
    expect(main.hasParkedMount(notes.versionId)).toBe(false);
  });
});

describe('opening a file the workspace filter parsed', () => {
  beforeEach(() => {
    vi.stubGlobal('document', { documentElement: fakeElement(), body: fakeElement(), createElement: () => fakeElement(), querySelector: () => null, querySelectorAll: () => [], addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('window', { requestAnimationFrame: () => 0, cancelAnimationFrame: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn() });
    vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} });
    vi.mocked(deserializeHvy).mockClear();
    main.workspaceFilterDocumentCache.clear();
    main.setMountRoot(fakeElement());
    state.document = null;
  });

  it('uses the filter\'s parse while the file holds what it parsed', async () => {
    const parsed = { sections: [], meta: {} };
    await rememberParsedBytes(parsed, new Uint8Array([1]));
    main.workspaceFilterDocumentCache.set('/workspace/finra.hvy', parsed as never);

    await main.openDocument(file('finra.hvy'));
    expect(state.document?.mounted?.document).toBe(parsed);
    expect(deserializeHvy).not.toHaveBeenCalled();
  });

  it('parses the file again once it changed on disk since (an agent\'s edit over MCP)', async () => {
    const parsed = { sections: [], meta: {} };
    await rememberParsedBytes(parsed, new Uint8Array([1]));
    main.workspaceFilterDocumentCache.set('/workspace/finra.hvy', parsed as never);

    await main.openDocument({ ...file('finra.hvy'), bytes: new Uint8Array([2]) });
    expect(state.document?.mounted?.document).not.toBe(parsed);
    expect(deserializeHvy).toHaveBeenCalledTimes(1);
  });
});
