import { captureWindowRect, saveMcpSettings, type DocumentScreenshot, type DocumentScreenshotTarget, type WebMcpBrokerRequest } from './backend';
import { getMountScrollElement, mountRoot, rerender } from './main';
import { state } from './state';

// An agent's document_screenshot call, forwarded by the MCP broker. It captures the document the user is looking at,
// from the user's window: the user allows it in a modal unless MCP Settings already allow screenshots, and a target
// scrolls the user's view there, where it stays.

export type ScreenshotPermissionAnswer = 'once' | 'always' | 'deny';

/** An unanswered prompt is denied before the broker's own 65 second limit ends the agent's call. */
const PERMISSION_TIMEOUT_MS = 45_000;

let pendingPermission: { promise: Promise<boolean>; answer: (answer: ScreenshotPermissionAnswer) => void } | null = null;

/** Requests arriving while the prompt is open share its answer. */
function askScreenshotPermission(name: string): Promise<boolean> {
  if (pendingPermission) return pendingPermission.promise;
  let answer: (answer: ScreenshotPermissionAnswer) => void = () => undefined;
  const promise = new Promise<boolean>((resolve) => {
    const timeout = setTimeout(() => answer('deny'), PERMISSION_TIMEOUT_MS);
    answer = (value) => {
      clearTimeout(timeout);
      pendingPermission = null;
      state.screenshotPermissionDocumentName = null;
      rerender({ preserveMountedDocument: true });
      if (value === 'always') void allowScreenshotsAlways();
      resolve(value !== 'deny');
    };
  });
  pendingPermission = { promise, answer };
  state.screenshotPermissionDocumentName = name;
  rerender({ preserveMountedDocument: true });
  return promise;
}

async function allowScreenshotsAlways(): Promise<void> {
  state.mcpSettings = await saveMcpSettings({ ...state.mcpSettings, screenshotAccess: 'allow' });
}

export function answerScreenshotPermission(answer: ScreenshotPermissionAnswer): void {
  pendingPermission?.answer(answer);
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Window pixels per scroller pixel: the app and document zoom, as layout reports them. */
function scale(scroller: HTMLElement): number {
  return scroller.clientHeight > 0 ? scroller.getBoundingClientRect().height / scroller.clientHeight : 1;
}

/** Waits for fonts and images, and for the view to stop growing as it renders the sections it scrolled to. */
async function settle(scroller: HTMLElement): Promise<void> {
  await document.fonts.ready;
  let lastHeight = -1;
  let stableChecks = 0;
  for (let attempt = 0; attempt < 30 && stableChecks < 3; attempt += 1) {
    await nextFrame();
    await nextFrame();
    const imagesLoading = [...scroller.querySelectorAll('img')].some((image) => !image.complete);
    stableChecks = !imagesLoading && scroller.scrollHeight === lastHeight ? stableChecks + 1 : 0;
    lastHeight = scroller.scrollHeight;
    if (stableChecks < 3) await delay(100);
  }
}

function targetElement(scroller: HTMLElement, id: string): HTMLElement | null {
  const escaped = CSS.escape(id);
  return scroller.querySelector<HTMLElement>(`[id="${escaped}"], [data-component-id="${escaped}"]`);
}

/** Scrolls the user's view to the target and returns the part of it on screen, in window pixels. */
async function scrollToTarget(target: DocumentScreenshotTarget): Promise<{ scroller: HTMLElement; top: number; height: number }> {
  let scroller = getMountScrollElement(mountRoot);
  if (!scroller) throw new Error('The open document has no scrollable view.');
  if (target.id) {
    if (!targetElement(scroller, target.id)) state.document?.mounted?.mount.navigateToTarget(target.id);
    await settle(scroller);
    scroller = getMountScrollElement(mountRoot) ?? scroller;
    const element = targetElement(scroller, target.id);
    if (!element) throw new Error(`No section or component has the id "${target.id}".`);
    const offset = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scroller.scrollTop += offset / scale(scroller);
    await settle(scroller);
    const bounds = element.getBoundingClientRect();
    const viewTop = scroller.getBoundingClientRect().top;
    return { scroller, top: Math.max(viewTop, bounds.top), height: Math.ceil(bounds.height) };
  }
  if (target.y !== undefined) {
    scroller.scrollTop = Math.max(0, target.y) / scale(scroller);
    await settle(scroller);
  }
  const viewTop = scroller.getBoundingClientRect().top;
  const scrolledY = scroller.scrollTop * scale(scroller);
  const offset = target.y === undefined ? 0 : Math.max(0, target.y - scrolledY);
  return { scroller, top: viewTop + offset, height: target.height ?? Number.POSITIVE_INFINITY };
}

export async function handleDocumentScreenshotRequest(request: WebMcpBrokerRequest): Promise<DocumentScreenshot> {
  const path = String(request.path ?? '');
  const openDocument = state.document;
  if (state.mcpSettings.screenshotAccess === 'off') throw new Error('Screenshots are off in MCP Settings.');
  if (!openDocument?.mounted) throw new Error('The user has no document open.');
  if (openDocument.source.path !== path) {
    throw new Error(`Only the document the user is looking at can be captured; that is ${openDocument.source.path || openDocument.source.name}.`);
  }
  if (state.mcpSettings.screenshotAccess !== 'allow' && !await askScreenshotPermission(openDocument.source.name)) {
    throw new Error('The user did not allow the screenshot.');
  }
  const { scroller, top, height } = await scrollToTarget(request.target ?? {});
  // The permission prompt is gone by now; the frame after its removal is drawn before capturing.
  await nextFrame();
  await nextFrame();
  const view = scroller.getBoundingClientRect();
  const width = Math.min(view.width, scroller.clientWidth * scale(scroller));
  const regionHeight = Math.max(1, Math.floor(Math.min(height, view.bottom - top)));
  const capture = await captureWindowRect({ x: view.left, y: top, width, height: regionHeight });
  return {
    ...capture,
    y: Math.round(top - view.top + scroller.scrollTop * scale(scroller)),
    regionHeight,
    documentHeight: Math.ceil(scroller.scrollHeight * scale(scroller)),
  };
}
