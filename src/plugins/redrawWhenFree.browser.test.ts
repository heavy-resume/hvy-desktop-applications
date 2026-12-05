import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';

let browser: Browser;
let page: Page;
let server: ViteDevServer;

// A block as the web plugins draw one: a field whose change (on leaving it) redraws the whole block, and a button; and
// the redraws automation events bring, from outside, at any moment.
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  server = await createServer({ logLevel: 'silent', server: { host: '127.0.0.1', port: 0 }, plugins: [{
    name: 'redraw-when-free-test',
    configureServer(vite) {
      vite.middlewares.use('/__redraw-when-free.html', (_request, response) => {
        response.setHeader('Content-Type', 'text/html');
        response.end(`<!doctype html><html><body><div id="block"></div>
          <script type="module">
            import { redrawWhenFree } from '/src/plugins/redrawWhenFree.ts';
            const root = document.getElementById('block');
            window.applied = [];
            window.draws = 0;
            let value = '5';
            const redraw = redrawWhenFree(root, () => {
              window.draws += 1;
              root.replaceChildren();
              const field = document.createElement('input');
              field.className = 'wait';
              field.value = value;
              field.addEventListener('change', () => {
                value = field.value;
                redraw();
              });
              const apply = document.createElement('button');
              apply.className = 'apply';
              apply.textContent = 'Apply';
              apply.addEventListener('click', () => window.applied.push(value));
              root.append(field, apply);
            });
            redraw();
            window.redraw = redraw;
            window.ready = true;
          </script></body></html>`);
      });
    },
  }] });
  await server.listen();
  page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as AddressInfo).port}/__redraw-when-free.html`);
  await page.waitForFunction(() => (window as any).ready);
}, 60000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

it('takes the click on a button pressed right after typing in a field whose change redraws the block', async () => {
  await page.locator('.wait').fill('2');
  await page.locator('.apply').click();
  expect(await page.evaluate(() => (window as any).applied)).toEqual(['2']);
  // Redrawn once the click was handled, with what was typed.
  await page.waitForFunction(() => (window as any).draws >= 2);
  expect(await page.locator('.wait').inputValue()).toBe('2');
});

it('keeps a field being typed in through redraws from outside, and redraws once it is left', async () => {
  await page.locator('.wait').fill('7');
  const before = await page.evaluate(() => (window as any).draws);
  await page.evaluate(() => (window as any).redraw());
  expect(await page.evaluate(() => (window as any).draws)).toBe(before);
  expect(await page.locator('.wait').inputValue()).toBe('7');
  await page.locator('.wait').blur();
  await page.waitForFunction((count) => (window as any).draws > count, before);
});
