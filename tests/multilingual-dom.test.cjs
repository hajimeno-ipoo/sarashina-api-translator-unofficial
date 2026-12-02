const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const playwright = require(process.env.PLAYWRIGHT_MODULE
  || path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
const root = path.join(__dirname, '..');

for (const [platform, engine, directory] of [
  ['Chrome', 'chromium', ''], ['Safari', 'webkit', 'safari']
]) {
  test(`${platform}: multilingual English works in popup and page controls`, { timeout: 30000 }, async t => {
    const browser = await playwright[engine].launch({ headless: true });
    try {
      await t.test('popup sends English and Japanese target modes from both selectors', async () => {
        const page = await browser.newPage({ viewport: { width: 440, height: 600 } });
        try {
          const errors = [];
          page.on('pageerror', error => errors.push(error.message));
          await page.setContent(fs.readFileSync(path.join(root, directory, 'popup.html'), 'utf8')
            .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ''));
          await page.evaluate(() => {
            window.requests = [];
            window.close = () => {};
            window.chrome = window.browser = {
              runtime: { sendMessage: async request => {
                window.requests.push(structuredClone(request));
                if (request.action === 'translate') return { success: true, data: {
                  translatedText: request.direction === 'multilingual_to_en' ? 'Hello everyone.' : '皆さん、こんにちは。'
                } };
                return { success: true };
              } },
              tabs: { query: async () => [{ id: 42, url: 'https://example.test/' }] },
              storage: { sync: { get: async () => ({}) }, local: { get: async () => ({ apiKey: 'test-key' }) } }
            };
          });
          await page.addScriptTag({ path: path.join(root, directory, 'popup.js') });
          await page.evaluate(() => document.dispatchEvent(new Event('DOMContentLoaded')));
          await page.getByRole('tab', { name: 'テキスト翻訳・解説' }).click();
          await page.getByLabel('原文（上限5,000文字）').fill('Bonjour tout le monde.');
          await page.getByLabel('テキストの翻訳方向').selectOption({ label: '多言語 → 英語' });
          await page.getByRole('button', { name: '翻訳', exact: true }).click();
          await page.getByText('Hello everyone.', { exact: true }).waitFor();
          assert.deepEqual(await page.evaluate(() => window.requests.find(request => request.action === 'translate')), {
            action: 'translate', text: 'Bonjour tout le monde.', direction: 'multilingual_to_en'
          });
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 440);
          if (process.env.MULTILINGUAL_SCREENSHOT_DIR) {
            await page.screenshot({ path: path.join(process.env.MULTILINGUAL_SCREENSHOT_DIR, `multilingual-${engine}.png`), fullPage: true });
          }
          await page.getByLabel('テキストの翻訳方向').selectOption('multilingual_to_ja');
          await page.getByRole('button', { name: '翻訳', exact: true }).click();
          await page.getByText('皆さん、こんにちは。', { exact: true }).waitFor();
          await page.getByRole('tab', { name: '今のページ' }).click();
          await page.getByLabel('ページの翻訳方向').selectOption({ label: '多言語 → 英語' });
          await page.getByRole('button', { name: 'ページ全体を翻訳' }).click();
          assert.deepEqual(await page.evaluate(() => window.requests.find(request => request.action === 'launch_page_translation')), {
            action: 'launch_page_translation', tabId: 42, direction: 'multilingual_to_en'
          });
          assert.deepEqual(errors, []);
        } finally { await page.close(); }
      });

      await t.test('page extraction includes French and Japanese, keeps indices and supports restoration and selection retranslation', async () => {
        const page = await browser.newPage();
        try {
          await page.setContent('<main><p id="fr">Bonjour tout le monde.</p><p id="ja">皆さん、こんにちは。</p><code id="code">const secret = 1;</code></main>');
          await page.evaluate(() => {
            window.requests = [];
            window.listeners = [];
            window.chrome = window.browser = { runtime: { id: 'multilingual-test', onMessage: { addListener: fn => window.listeners.push(fn) },
              sendMessage: async request => {
                window.requests.push(structuredClone(request));
                return { success: true, data: { translatedText: request.preserveLineNumbers
                  ? request.text.split('\n').map(line => line.replace(/^(\[\d+\]) .*/, '$1 English translation.')).join('\n')
                  : 'Hello everyone.' } };
              }
            } };
          });
          await page.addScriptTag({ path: path.join(root, directory, 'content.js') });
          await page.evaluate(() => window.listeners[0]({ action: 'start_page_translation', direction: 'multilingual_to_en' }, {}, () => {}));
          await page.waitForFunction(() => document.getElementById('fr').textContent === 'English translation.');
          assert.equal(await page.locator('#ja').textContent(), 'English translation.');
          assert.equal(await page.locator('#code').textContent(), 'const secret = 1;');
          const request = await page.evaluate(() => window.requests.find(request => request.action === 'translate'));
          assert.equal(request.direction, 'multilingual_to_en');
          assert.equal(request.preserveLineNumbers, true);
          assert.match(request.text, /Bonjour tout le monde/);
          assert.match(request.text, /皆さん、こんにちは/);
          assert.equal(await page.getByLabel('翻訳方向', { exact: true }).inputValue(), 'multilingual_to_en');
          await page.getByRole('button', { name: '原文に戻す', exact: true }).click();
          assert.equal(await page.locator('#fr').textContent(), 'Bonjour tout le monde.');
          assert.equal(await page.locator('#ja').textContent(), '皆さん、こんにちは。');

          await page.evaluate(() => window.listeners[0]({ action: 'translate_selection', sourceText: 'Bonjour tout le monde.', direction: 'multilingual_to_en' }, {}, () => {}));
          const card = page.locator('#sarashina-translator-container');
          await card.getByRole('button', { name: 'その他の操作' }).click();
          await card.getByRole('button', { name: '翻訳方向', exact: true }).click();
          const direction = card.getByLabel('翻訳方向', { exact: true });
          assert.equal(await direction.inputValue(), 'multilingual_to_en');
          await direction.selectOption('multilingual_to_ja');
          await card.getByRole('button', { name: '再翻訳', exact: true }).click();
          await page.waitForFunction(() => window.requests.at(-1).direction === 'multilingual_to_ja');
          await card.getByRole('button', { name: 'その他の操作' }).click();
          await card.getByRole('button', { name: '翻訳方向', exact: true }).click();
          await direction.selectOption('multilingual_to_en');
          await card.getByRole('button', { name: '再翻訳', exact: true }).click();
          await page.waitForFunction(() => window.requests.at(-1).direction === 'multilingual_to_en');
        } finally { await page.close(); }
      });
    } finally { await browser.close(); }
  });
}
