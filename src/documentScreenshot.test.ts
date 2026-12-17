import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebMcpBrokerRequest } from './backend';

// A document view 600px tall at the top of a 1000px window, scrolled within a 3000px document, with no zoom.
function fakeScroller() {
  const section = {
    getBoundingClientRect: () => ({ top: 100 + 1500 - scroller.scrollTop, height: 200 }),
  };
  const scroller = {
    scrollTop: 0,
    clientHeight: 600,
    clientWidth: 780,
    scrollHeight: 3000,
    getBoundingClientRect: () => ({ top: 100, bottom: 700, left: 20, width: 800, height: 600 }),
    querySelectorAll: () => [],
    querySelector: (selector: string) => (selector.includes('"setup"') ? section : null),
  };
  return scroller;
}

const scrollerRef = vi.hoisted(() => ({ current: null as ReturnType<typeof fakeScroller> | null }));
const backendMocks = vi.hoisted(() => ({
  captureWindowRect: vi.fn(async (rect: { width: number; height: number }) => ({ data: 'png', width: rect.width * 2, height: rect.height * 2 })),
  saveMcpSettings: vi.fn(async (settings: unknown) => settings),
}));
const mainMocks = vi.hoisted(() => ({
  mountRoot: null,
  getMountScrollElement: vi.fn(() => scrollerRef.current),
  rerender: vi.fn(),
}));

vi.hoisted(() => {
  vi.stubGlobal('window', { requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0) });
  vi.stubGlobal('document', { fonts: { ready: Promise.resolve() } });
  vi.stubGlobal('CSS', { escape: (value: string) => value });
});
vi.mock('./backend', async (importOriginal) => ({ ...await importOriginal<typeof import('./backend')>(), ...backendMocks }));
vi.mock('./main', () => mainMocks);

const { answerScreenshotPermission, handleDocumentScreenshotRequest } = await import('./documentScreenshot');
const { state } = await import('./state');

const navigateToTarget = vi.fn();
const request: WebMcpBrokerRequest = {
  requestId: '1',
  operation: 'screenshot',
  integrationAccess: 'off',
  path: '/workspace/Plan.hvy',
};

describe('document screenshots', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    scrollerRef.current = fakeScroller();
    state.screenshotPermissionDocumentName = null;
    state.mcpSettings = { ...state.mcpSettings, screenshotAccess: 'ask' };
    state.document = {
      source: { path: '/workspace/Plan.hvy', name: 'Plan.hvy' },
      mounted: { mount: { navigateToTarget } },
    } as unknown as typeof state.document;
  });

  it('asks the user, then captures what is on screen', async () => {
    const result = handleDocumentScreenshotRequest(request);
    expect(state.screenshotPermissionDocumentName).toBe('Plan.hvy');
    answerScreenshotPermission('once');
    await expect(result).resolves.toEqual({ data: 'png', width: 1560, height: 1200, y: 0, regionHeight: 600, documentHeight: 3000 });
    expect(backendMocks.captureWindowRect).toHaveBeenCalledWith({ x: 20, y: 100, width: 780, height: 600 });
    expect(state.screenshotPermissionDocumentName).toBeNull();
    expect(backendMocks.saveMcpSettings).not.toHaveBeenCalled();
  });

  it('scrolls the user view to y and leaves it there', async () => {
    state.mcpSettings = { ...state.mcpSettings, screenshotAccess: 'allow' };
    await expect(handleDocumentScreenshotRequest({ ...request, target: { y: 1200, height: 300 } }))
      .resolves.toMatchObject({ y: 1200, regionHeight: 300 });
    expect(scrollerRef.current?.scrollTop).toBe(1200);
    expect(backendMocks.captureWindowRect).toHaveBeenCalledWith({ x: 20, y: 100, width: 780, height: 300 });
  });

  it('scrolls a section to the top of the view by id', async () => {
    state.mcpSettings = { ...state.mcpSettings, screenshotAccess: 'allow' };
    await expect(handleDocumentScreenshotRequest({ ...request, target: { id: 'setup' } }))
      .resolves.toMatchObject({ y: 1500, regionHeight: 200 });
    expect(scrollerRef.current?.scrollTop).toBe(1500);
    expect(navigateToTarget).not.toHaveBeenCalled();
  });

  it('reports an id that is not in the document', async () => {
    state.mcpSettings = { ...state.mcpSettings, screenshotAccess: 'allow' };
    await expect(handleDocumentScreenshotRequest({ ...request, target: { id: 'nope' } })).rejects.toThrow('No section or component has the id "nope"');
    expect(navigateToTarget).toHaveBeenCalledWith('nope');
  });

  it('only captures the document the user is looking at', async () => {
    await expect(handleDocumentScreenshotRequest({ ...request, path: '/workspace/Other.hvy' })).rejects.toThrow('that is /workspace/Plan.hvy');
    expect(state.screenshotPermissionDocumentName).toBeNull();
    state.document = null;
    await expect(handleDocumentScreenshotRequest(request)).rejects.toThrow('no document open');
  });

  it('does not capture when denied', async () => {
    const result = handleDocumentScreenshotRequest(request);
    answerScreenshotPermission('deny');
    await expect(result).rejects.toThrow('did not allow');
    expect(backendMocks.captureWindowRect).not.toHaveBeenCalled();
  });

  it('saves Always and stops asking', async () => {
    const result = handleDocumentScreenshotRequest(request);
    answerScreenshotPermission('always');
    await result;
    expect(backendMocks.saveMcpSettings).toHaveBeenCalledWith(expect.objectContaining({ screenshotAccess: 'allow' }));
    await vi.waitFor(() => expect(state.mcpSettings.screenshotAccess).toBe('allow'));
    await handleDocumentScreenshotRequest(request);
    expect(backendMocks.captureWindowRect).toHaveBeenCalledTimes(2);
  });

  it('shares one prompt between requests made while it is open', async () => {
    const first = handleDocumentScreenshotRequest(request);
    const second = handleDocumentScreenshotRequest(request);
    answerScreenshotPermission('once');
    await Promise.all([first, second]);
    expect(backendMocks.captureWindowRect).toHaveBeenCalledTimes(2);
    expect(mainMocks.rerender).toHaveBeenCalledTimes(2);
  });

  it('refuses without asking when screenshots are off', async () => {
    state.mcpSettings = { ...state.mcpSettings, screenshotAccess: 'off' };
    await expect(handleDocumentScreenshotRequest(request)).rejects.toThrow('off in MCP Settings');
    expect(state.screenshotPermissionDocumentName).toBeNull();
  });

  it('denies a prompt nobody answers', async () => {
    vi.useFakeTimers();
    try {
      const result = handleDocumentScreenshotRequest(request);
      vi.advanceTimersByTime(45_000);
      await expect(result).rejects.toThrow('did not allow');
    } finally {
      vi.useRealTimers();
    }
  });
});
