const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const playwright = require(process.env.PLAYWRIGHT_MODULE
  || path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
const root = path.join(__dirname, '..');

async function setup(browser, directory) {
  const page = await browser.newPage({ viewport: { width: 440, height: 600 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const icon = fs.readFileSync(path.join(root, directory, 'icons/icon48.png')).toString('base64');
  await page.setContent(fs.readFileSync(path.join(root, directory, 'popup.html'), 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace('src="icons/icon48.png"', `src="data:image/png;base64,${icon}"`));
  await page.evaluate(() => {
    window.requests = [];
    window.mode = 'success';
    window.chatReply = 'こんにちは。どのようなことをお手伝いしましょうか。';
    window.chrome = window.browser = {
      runtime: { sendMessage: async message => {
        window.requests.push(structuredClone(message));
        if (message.action === 'prepare_api_key_storage') return { success: true };
        if (message.action === 'chat') {
          if (window.mode === 'deferred') return new Promise(resolve => { window.reply = resolve; });
          if (window.mode === 'error') return { success: false, error: 'テスト用の通信エラー' };
          return { success: true, data: { replyText: window.chatReply, model: 'sarashina3.2-mini-thinking' } };
        }
        if (message.action === 'translate') return { success: true, data: { translatedText: 'Hello.' } };
        throw new Error(`Unexpected action: ${message.action}`);
      } },
      storage: { sync: { get: async () => ({}) }, local: { get: async () => ({ apiKey: 'test-key' }) } }
    };
  });
  await page.addScriptTag({ path: path.join(root, directory, 'popup.js') });
  await page.evaluate(() => document.dispatchEvent(new Event('DOMContentLoaded')));
  await page.getByRole('tab', { name: 'チャット', exact: true }).click();
  return { page, errors };
}

const chatRequests = page => page.evaluate(() => window.requests.filter(message => message.action === 'chat'));
async function send(page, text) {
  await page.getByLabel('メッセージ', { exact: true }).fill(text);
  await page.locator('#chat-submit').click();
  await page.waitForFunction(() => document.getElementById('chat-input').value === '' && !document.getElementById('chat-input').readOnly);
}

for (const [platform, engine, directory] of [
  ['Chrome', 'chromium', ''], ['Safari', 'webkit', 'safari']
]) {
  test(`${platform}: ordinary chat in the toolbar popup`, { timeout: 30000 }, async t => {
    const browser = await playwright[engine].launch({ headless: true });
    try {
      await t.test('first message, history, safe text rendering and a new conversation', async () => {
        const { page, errors } = await setup(browser, directory);
        try {
          assert.match(await page.title(), /Sarashina/);
          assert.equal(await page.getByRole('log', { name: 'チャットの会話' }).isVisible(), true);
          assert.equal(await page.locator('#chat-submit').isDisabled(), true);
          await page.locator('#chat-input').fill('   ');
          assert.equal(await page.locator('#chat-submit').isDisabled(), true);
          await page.locator('#chat-form').evaluate(form => form.requestSubmit());
          assert.equal((await chatRequests(page)).length, 0);
          await send(page, 'こんにちは');
          const first = (await chatRequests(page))[0];
          assert.deepEqual(first, { action: 'chat', message: 'こんにちは', history: [] });
          assert.equal(await page.locator('.chat-turn').count(), 2);
          await page.evaluate(() => { window.chatReply = '<img src=x onerror="window.injected=true">'; });
          await send(page, 'さっきの話を続けて <b>お願い</b>');
          const second = (await chatRequests(page))[1];
          assert.deepEqual(second.history, [
            { role: 'user', content: 'こんにちは' },
            { role: 'assistant', content: 'こんにちは。どのようなことをお手伝いしましょうか。' }
          ]);
          assert.equal(await page.locator('#chat-messages img, #chat-messages b').count(), 0);
          assert.equal(await page.evaluate(() => window.injected), undefined);
          await page.getByRole('button', { name: '新しいチャット', exact: true }).click();
          assert.equal(await page.locator('.chat-turn').count(), 0);
          assert.equal(await page.locator('#chat-input').inputValue(), '');
          await send(page, '別の相談です');
          assert.deepEqual((await chatRequests(page)).at(-1).history, []);
          assert.deepEqual(errors, []);
        } finally { await page.close(); }
      });

      await t.test('failed messages can be retried without duplicate history and cannot be sent twice while busy', async () => {
        const { page, errors } = await setup(browser, directory);
        try {
          await send(page, '最初のメッセージ');
          await page.evaluate(() => { window.mode = 'error'; });
          await page.locator('#chat-input').fill('続きを相談したいです');
          await page.locator('#chat-submit').click();
          await page.locator('#chat-error').waitFor();
          assert.equal(await page.locator('#chat-input').inputValue(), '続きを相談したいです');
          assert.equal(await page.locator('.chat-turn').count(), 2);
          const failed = (await chatRequests(page)).at(-1);
          await page.evaluate(() => { window.mode = 'deferred'; });
          await page.locator('#chat-submit').click();
          assert.equal(await page.locator('#chat-submit').isDisabled(), true);
          assert.equal(await page.locator('#chat-reset').isDisabled(), true);
          assert.equal(await page.locator('#chat-input').evaluate(node => node.readOnly), true);
          assert.equal(await page.locator('#chat-status').isVisible(), true);
          await page.locator('#chat-form').evaluate(form => form.requestSubmit());
          assert.equal((await chatRequests(page)).length, 3);
          await page.getByRole('tab', { name: 'テキスト翻訳・解説' }).click();
          await page.evaluate(() => window.reply({ success: true, data: { replyText: 'はい、続きを聞かせてください。' } }));
          await page.waitForFunction(() => !document.getElementById('chat-input').readOnly);
          assert.equal(await page.locator('#text-panel').isVisible(), true);
          assert.notEqual(await page.evaluate(() => document.activeElement.id), 'chat-input');
          await page.getByRole('tab', { name: 'チャット', exact: true }).click();
          assert.deepEqual((await chatRequests(page)).at(-1), failed);
          assert.equal(await page.locator('#chat-error').isHidden(), true);
          assert.equal(await page.locator('.chat-turn').count(), 4);
          assert.equal(await page.locator('#chat-input').inputValue(), '');
          assert.deepEqual(errors, []);
        } finally { await page.close(); }
      });

      await t.test('three tabs fit 440px and keyboard chat leaves translation usable', async () => {
        const { page, errors } = await setup(browser, directory);
        try {
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 440);
          for (const tab of await page.getByRole('tab').all()) {
            const bounds = await tab.boundingBox();
            assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 440);
            assert.equal(await tab.evaluate(node => node.scrollWidth <= node.clientWidth), true);
          }
          await page.locator('#chat-input').fill('週末に作る料理を一緒に考えて');
          await page.locator('#chat-input').press('Control+Enter');
          await page.waitForFunction(() => document.querySelectorAll('.chat-turn').length === 2);
          if (process.env.CHAT_SCREENSHOT_DIR) {
            await page.screenshot({ path: path.join(process.env.CHAT_SCREENSHOT_DIR, `chat-${engine}.png`), fullPage: true });
          }
          await page.getByRole('tab', { name: '今のページ' }).focus();
          await page.keyboard.press('End');
          assert.equal(await page.locator('#chat-panel').isVisible(), true);
          await page.keyboard.press('Home');
          assert.equal(await page.locator('#page-panel').isVisible(), true);
          await page.keyboard.press('ArrowRight');
          await page.locator('#source-text').fill('こんにちは。');
          await page.locator('#translate-btn').click();
          await page.getByText('Hello.', { exact: true }).waitFor();
          await page.getByRole('tab', { name: 'チャット', exact: true }).click();
          assert.equal(await page.locator('.chat-turn').count(), 2);
          assert.deepEqual(errors, []);
        } finally { await page.close(); }
      });
    } finally { await browser.close(); }
  });
}
