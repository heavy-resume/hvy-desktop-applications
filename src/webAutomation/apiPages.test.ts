import { describe, expect, it } from 'vitest';
import { createMockFlow } from '../test/webAutomation/flow';
import { ANALYSIS_ORIGIN, mockAnalysisService } from '../test/webAutomation/analysisService';
import { ATS_ORIGIN, listingCollection } from '../test/webAutomation/sites';
import type { MockPage } from '../test/webAutomation/mockHost';
import type { WebApiPages } from './settings';

// The page a site's API calls are made from: a quiet one it serves (its favicon, then its robots.txt), checked as it
// loads, or else the page its capability names. Remembered by origin, so later calls go straight to it.
function flowWith(pages: Record<string, MockPage>, remembered?: WebApiPages, apiPageUrl?: string) {
  const flow = createMockFlow({
    api: () => {
      const api = mockAnalysisService();
      return { ...api, capability: { ...api.capability, ...(apiPageUrl ? { apiPageUrl } : {}) }, site: { ...api.site, pages: { ...api.site.pages, ...pages } } };
    },
  });
  if (remembered) flow.settings.update((settings) => ({ ...settings, apiPages: remembered }));
  return flow;
}

async function call(flow: ReturnType<typeof flowWith>) {
  flow.bindProfiles(listingCollection([`${ATS_ORIGIN}/acme/jobs`]));
  flow.approve();
  await flow.signIn();
  await flow.completeLogin();
  return flow.callEndpoint('profile');
}

/** The pages of the service a worker loaded, in order: the sign-in window's (user window) are its own. */
function apiLoads(flow: ReturnType<typeof flowWith>): string[] {
  const host = new URL(ANALYSIS_ORIGIN).host;
  return flow.print().split('\n')
    .filter((line) => line.includes('[host] w') && line.includes(` → ${host}`))
    .map((line) => line.split(` → ${host}`)[1].trim());
}

describe('web API page', () => {
  it('calls from the site\'s favicon when it serves one, and remembers it', async () => {
    const flow = flowWith({ '/favicon.ico': { contentType: 'image/x-icon' } });
    expect(await call(flow)).toMatchObject({ status: 200 });
    expect(apiLoads(flow)).toEqual(['/favicon.ico']);
    expect(flow.settings.get().apiPages).toEqual({ [ANALYSIS_ORIGIN]: { url: `${ANALYSIS_ORIGIN}/favicon.ico`, quiet: true } });
  });

  it('passes over a favicon that answers with HTML (its 404 page) for robots.txt', async () => {
    const flow = flowWith({ '/robots.txt': { contentType: 'text/plain' } });
    expect(await call(flow)).toMatchObject({ status: 200 });
    expect(apiLoads(flow)).toEqual(['/favicon.ico', '/robots.txt']);
    expect(flow.settings.get().apiPages[ANALYSIS_ORIGIN]).toEqual({ url: `${ANALYSIS_ORIGIN}/robots.txt`, quiet: true });
  });

  it('with neither, calls from the page named, and remembers the icon it names on the site to try first next time', async () => {
    const flow = flowWith({ '/': { icon: '/static/icon.png' } });
    expect(await call(flow)).toMatchObject({ status: 200 });
    expect(apiLoads(flow)).toEqual(['/favicon.ico', '/robots.txt', '/']);
    expect(flow.settings.get().apiPages[ANALYSIS_ORIGIN]).toEqual({ url: `${ANALYSIS_ORIGIN}/static/icon.png`, quiet: true });
  });

  it('with neither and no icon on the site, remembers the page named, and goes straight to it', async () => {
    const flow = flowWith({ '/': { icon: 'https://cdn.elsewhere.test/icon.png' } });
    await call(flow);
    expect(flow.settings.get().apiPages[ANALYSIS_ORIGIN]).toEqual({ url: `${ANALYSIS_ORIGIN}/`, quiet: false });

    const again = flowWith({}, flow.settings.get().apiPages);
    await call(again);
    expect(apiLoads(again)).toEqual(['/']);
  });

  it('goes straight to the page it remembers, still checked: one no longer quiet is forgotten, and the others tried', async () => {
    const remembered = { [ANALYSIS_ORIGIN]: { url: `${ANALYSIS_ORIGIN}/static/icon.png`, quiet: true } };
    const still = flowWith({ '/static/icon.png': { contentType: 'image/png' }, '/favicon.ico': { contentType: 'image/x-icon' } }, remembered);
    await call(still);
    expect(apiLoads(still)).toEqual(['/static/icon.png']);

    const gone = flowWith({ '/favicon.ico': { contentType: 'image/x-icon' } }, remembered);
    await call(gone);
    expect(apiLoads(gone)).toEqual(['/static/icon.png', '/favicon.ico']);
    expect(gone.settings.get().apiPages[ANALYSIS_ORIGIN]).toEqual({ url: `${ANALYSIS_ORIGIN}/favicon.ico`, quiet: true });
  });

  it('a capability naming its API page is called from that page alone', async () => {
    const flow = flowWith({ '/favicon.ico': { contentType: 'image/x-icon' } }, undefined, `${ANALYSIS_ORIGIN}/login`);
    expect(await call(flow)).toMatchObject({ status: 200 });
    expect(apiLoads(flow)).toEqual(['/login']);
    expect(flow.settings.get().apiPages).toEqual({});
  });
});
