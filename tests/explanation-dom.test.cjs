const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const os = require('node:os');
const playwright = require(process.env.PLAYWRIGHT_MODULE
  || path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));

for (const [platform, engine, source] of [
  ['Chrome', 'chromium', 'content.js'],
  ['Safari', 'webkit', 'safari/content.js']
]) {
  test(`${platform}: explanation follow-up supports conversation, retries and stale replies`, { timeout: 45000 }, async () => {
    const browser = await playwright[engine].launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
      page.setDefaultTimeout(5000);
      await page.setContent('<main><h1>Explanation test</h1><p>Break the ice.</p></main>');
      await page.evaluate(() => {
        window.requests = [];
        window.listeners = [];
        window.chrome = { runtime: {
          id: 'explanation-fixture',
          onMessage: { addListener: listener => window.listeners.push(listener) },
          sendMessage: async request => {
            window.requests.push(structuredClone(request));
            if (request.action === 'explain') return { success: true, data: { explanationText: '緊張をほぐすという意味の慣用表現です。' } };
            if (request.action === 'translate') return { success: true, data: { translatedText: '場を和ませる。' } };
            if (request.action === 'ask_explanation') {
              if (window.mode === 'deferred') return new Promise(resolve => { window.reply = resolve; });
              if (window.mode === 'error') return { success: false, error: 'テスト用の通信エラー' };
              return { success: true, data: { answerText: '初対面の場などで使えます。<img src=x onerror="window.injected=true">' } };
            }
            throw new Error(`Unexpected message: ${request.action}`);
          }
        } };
        window.launch = message => window.listeners[0]({ action: 'translate_selection', sourceText: 'Break the ice.', initialTask: 'explain', ...message }, {}, () => {});
      });
      await page.addScriptTag({ path: path.join(__dirname, '..', source) });
      const card = page.locator('#sarashina-translator-container');
      const input = card.getByRole('textbox', { name: '解説について追加質問' });
      const submit = card.getByRole('button', { name: '送信', exact: true });
      const askRequests = () => page.evaluate(() => window.requests.filter(request => request.action === 'ask_explanation'));
      await page.evaluate(() => window.launch());
      await input.waitFor();
      assert.equal(await submit.isDisabled(), true);
      await input.fill('   ');
      assert.equal(await submit.isDisabled(), true);
      await input.fill('どんな場面で使いますか？');
      await submit.click();
      await page.waitForFunction(() => window.requests.some(request => request.action === 'ask_explanation'));
      await input.waitFor();
      assert.equal(await input.inputValue(), '');
      const first = (await askRequests())[0];
      assert.equal(first.text, 'Break the ice.');
      assert.equal(first.explanationText, '緊張をほぐすという意味の慣用表現です。');
      assert.deepEqual(first.history, []);
      assert.equal(first.question, 'どんな場面で使いますか？');
      assert.equal(await card.locator('img').count(), 0, 'API output is escaped');
      assert.equal(await page.evaluate(() => window.injected), undefined);

      // Keep an unfinished question when switching to the original and back.
      await input.fill('もう少し詳しく');
      await card.getByRole('button', { name: '原文', exact: true }).click();
      await card.getByRole('button', { name: '← 解説', exact: true }).click();
      assert.equal(await input.inputValue(), 'もう少し詳しく');
      await page.evaluate(() => { window.mode = 'error'; });
      await submit.click();
      await card.getByRole('alert').waitFor();
      assert.equal(await input.inputValue(), 'もう少し詳しく');
      assert.equal(await card.locator('.sarashina-follow-up-turn').count(), 2);
      await page.evaluate(() => { window.mode = 'deferred'; });
      await submit.click();
      assert.equal(await submit.isDisabled(), true);
      assert.equal(await input.getAttribute('readonly'), '');
      await page.evaluate(() => window.reply({ success: true, data: { answerText: 'たとえば、会議の前の雑談です。' } }));
      await card.getByText('たとえば、会議の前の雑談です。', { exact: true }).waitFor();
      assert.equal(await input.inputValue(), '');
      assert.equal(await card.locator('.sarashina-follow-up-turn').count(), 4);
      const retry = (await askRequests()).at(-1);
      assert.equal(retry.history.length, 2, 'failed turn is not duplicated in history');
      assert.equal(retry.history[0].content, first.question);

      // Check the actual 450px card and a narrow viewport, including the new form.
      assert.equal(Math.round((await card.boundingBox()).width), 450);
      if (process.env.EXPLANATION_SCREENSHOT_DIR) {
        await page.screenshot({ path: path.join(process.env.EXPLANATION_SCREENSHOT_DIR, `explanation-${engine}.png`) });
      }
      await page.setViewportSize({ width: 360, height: 640 });
      await input.scrollIntoViewIfNeeded();
      const box = await input.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= 360);
      assert.equal(await input.evaluate(node => node.scrollWidth <= node.clientWidth), true);

      await input.fill('古い質問');
      await submit.click();
      await page.waitForFunction(() => window.requests.filter(request => request.action === 'ask_explanation').length === 4);
      await page.evaluate(() => window.launch({ sourceText: 'A new sentence.' }));
      await input.waitFor();
      await page.evaluate(() => window.reply({ success: true, data: { answerText: '表示してはいけない古い回答' } }));
      assert.equal(await card.getByText('表示してはいけない古い回答', { exact: true }).count(), 0);
      assert.equal(await card.locator('.sarashina-follow-up-turn').count(), 0);
      assert.equal(await input.inputValue(), '');

      // Translation -> explanation uses the current translation as context.
      await page.evaluate(() => { window.mode = 'normal'; window.launch({ initialTask: 'translate' }); });
      await card.getByRole('button', { name: 'その他の操作' }).click();
      await card.getByRole('button', { name: '解説', exact: true }).click();
      await input.fill('この訳でも同じ意味ですか？');
      await submit.click();
      await page.waitForFunction(() => window.requests.filter(request => request.action === 'ask_explanation').length === 5);
      assert.equal((await askRequests()).at(-1).translatedText, '場を和ませる。');
      await card.getByRole('button', { name: '閉じる', exact: true }).click();
      assert.equal(await card.count(), 0);
    } finally {
      await browser.close();
    }
  });
}
