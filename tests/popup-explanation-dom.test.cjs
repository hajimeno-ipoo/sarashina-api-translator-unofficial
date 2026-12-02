const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const playwright = require(process.env.PLAYWRIGHT_MODULE
  || path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));

const root = path.join(__dirname, '..');
const explanation = '緊張をほぐすという意味です。<img src=x onerror="window.injected=true">';
const answer = '初対面の場などで使います。<img src=x onerror="window.injected=true">';

async function setup(browser, platform, directory) {
  const page = await browser.newPage({ viewport: { width: 440, height: 600 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const html = fs.readFileSync(path.join(root, directory, 'popup.html'), 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  await page.setContent(html);
  await page.evaluate(({ platform, explanation, answer }) => {
    window.requests = [];
    window.askMode = 'success';
    window.nextAnswer = answer;
    window.openedSettings = 0;
    window.closedPopups = 0;
    window.close = () => { window.closedPopups++; };
    const ext = {
      runtime: {
        openOptionsPage: async () => { window.openedSettings++; },
        getURL: file => `https://extension.test/${file}`,
        sendMessage: async request => {
          window.requests.push(structuredClone(request));
          switch (request.action) {
            case 'prepare_api_key_storage': return { success: true };
            case 'explain': return { success: true, data: { explanationText: explanation } };
            case 'translate': return { success: true, data: { translatedText: '場を和ませる。' } };
            case 'ask_explanation':
              if (window.askMode === 'deferred') return new Promise(resolve => { window.answerReply = resolve; });
              if (window.askMode === 'error') return { success: false, error: 'テスト用の通信エラー' };
              return { success: true, data: { answerText: window.nextAnswer } };
            case 'launch_page_translation':
            case 'launch_page_readings':
            case 'remove_page_readings': return { success: true };
            default: throw new Error(`Unexpected message: ${request.action}`);
          }
        }
      },
      storage: {
        sync: { get: async () => ({ pageDefaultDirection: 'ja_to_en' }) },
        local: { get: async () => ({ apiKey: 'test-key' }) }
      },
      tabs: { query: async () => [{ id: 42, url: 'https://example.test/article' }] }
    };
    if (platform === 'Safari') window.browser = ext;
    else window.chrome = ext;
  }, { platform, explanation, answer });
  await page.addScriptTag({ path: path.join(root, directory, 'popup.js') });
  await page.evaluate(() => document.dispatchEvent(new Event('DOMContentLoaded')));
  await page.waitForFunction(() => document.getElementById('page-translate-dir').value === 'ja_to_en');
  assert.deepEqual(errors, []);
  return { page, errors };
}

async function messages(page, action) {
  return page.evaluate(action => window.requests.filter(request => request.action === action), action);
}

async function explain(page, source = 'Break the ice.') {
  await page.locator('#text-tab').click();
  await page.locator('#source-text').fill(source);
  await page.locator('#explain-btn').click();
  await page.locator('#follow-up-form').waitFor();
  assert.equal(await page.locator('#result-title').textContent(), '解説');
}

async function ask(page, question) {
  await page.locator('#follow-up-input').fill(question);
  await page.locator('#follow-up-submit').click();
  await page.waitForFunction(() => document.getElementById('follow-up-input').value === ''
    && !document.getElementById('follow-up-input').readOnly);
}

for (const [platform, engine, directory] of [
  ['Chrome', 'chromium', ''],
  ['Safari', 'webkit', 'safari']
]) {
  test(`${platform}: popup explanation and follow-up flow`, { timeout: 60000 }, async t => {
    const browser = await playwright[engine].launch({ headless: true });
    try {
      await t.test('direct explanation supports repeated questions, retries and literal HTML at 440px', async () => {
        const { page, errors } = await setup(browser, platform, directory);
        try {
          assert.equal(await page.locator('#text-tab').textContent(), 'テキスト翻訳・解説');
          assert.equal(await page.locator('#follow-up-form').isHidden(), true);
          await explain(page);
          assert.equal((await messages(page, 'translate')).length, 0);
          assert.deepEqual((await messages(page, 'explain'))[0], { action: 'explain', text: 'Break the ice.' });
          assert.equal(await page.locator('#result-text').textContent(), explanation);
          assert.equal(await page.locator('#result-text img').count(), 0);
          const input = page.locator('#follow-up-input');
          const submit = page.locator('#follow-up-submit');
          assert.equal(await submit.isDisabled(), true);
          await input.fill('   ');
          assert.equal(await submit.isDisabled(), true);
          await page.locator('#follow-up-form').evaluate(form => form.requestSubmit());
          assert.equal((await messages(page, 'ask_explanation')).length, 0);
          await page.evaluate(() => { window.askMode = 'deferred'; });
          await input.fill('どんな場面で使いますか？');
          await submit.click();
          assert.equal(await submit.isDisabled(), true);
          assert.equal(await page.locator('#translate-btn').isDisabled(), true);
          assert.equal(await page.locator('#explain-btn').isDisabled(), true);
          assert.equal(await input.evaluate(node => node.readOnly), true);
          assert.equal(await page.locator('#source-text').evaluate(node => node.readOnly), true);
          await page.evaluate(answer => window.answerReply({ success: true, data: { answerText: answer } }), answer);
          await page.waitForFunction(() => document.getElementById('follow-up-input').value === '');
          const first = (await messages(page, 'ask_explanation'))[0];
          assert.deepEqual(first, {
            action: 'ask_explanation', text: 'Break the ice.', explanationText: explanation,
            history: [], question: 'どんな場面で使いますか？'
          });
          assert.ok((await page.locator('#result-group').textContent()).includes(answer));
          assert.equal(await page.locator('#result-group img').count(), 0);
          assert.equal(await page.evaluate(() => window.injected), undefined);

          await page.evaluate(() => { window.askMode = 'error'; });
          await input.fill('もう少し詳しく教えて');
          await submit.click();
          await page.locator('#follow-up-error').waitFor();
          assert.match(await page.locator('#follow-up-error').textContent(), /テスト用の通信エラー/);
          assert.equal(await input.inputValue(), 'もう少し詳しく教えて');
          assert.ok((await page.locator('#result-text').textContent()).startsWith(explanation));
          assert.ok((await page.locator('#result-group').textContent()).includes(answer));
          await page.evaluate(() => { window.askMode = 'success'; window.nextAnswer = '会議前の雑談でも使えます。'; });
          await submit.click();
          await page.waitForFunction(() => document.getElementById('follow-up-input').value === '');
          assert.equal(await page.locator('#follow-up-error').isHidden(), true);
          const attempts = await messages(page, 'ask_explanation');
          assert.equal(attempts.length, 3);
          assert.deepEqual(attempts[1].history, [
            { role: 'user', content: first.question }, { role: 'assistant', content: answer }
          ]);
          assert.deepEqual(attempts[2], attempts[1], 'a failed question can be retried without duplicating history');
          assert.ok((await page.locator('#result-group').textContent()).includes('会議前の雑談でも使えます。'));
          const bounds = await input.boundingBox();
          assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 440);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 440);
          if (process.env.POPUP_EXPLANATION_SCREENSHOT_DIR) {
            await page.screenshot({ path: path.join(process.env.POPUP_EXPLANATION_SCREENSHOT_DIR, `popup-explanation-${engine}.png`), fullPage: true });
          }
          assert.deepEqual(errors, []);
        } finally { await page.close(); }
      });

      await t.test('changing input and retranslating reset conversation while translated explanations keep the translation', async () => {
        const { page, errors } = await setup(browser, platform, directory);
        try {
          await explain(page);
          await ask(page, '最初の質問');
          await page.locator('#source-text').fill('A new sentence.');
          assert.equal(await page.locator('#follow-up-form').isHidden(), true);
          await page.locator('#explain-btn').click();
          await page.locator('#follow-up-form').waitFor();
          await ask(page, '新しい原文の質問');
          const newQuestion = (await messages(page, 'ask_explanation')).at(-1);
          assert.equal(newQuestion.text, 'A new sentence.');
          assert.deepEqual(newQuestion.history, []);
          assert.equal(Object.hasOwn(newQuestion, 'translatedText'), false);
          await page.locator('#translate-btn').click();
          await page.waitForFunction(() => !document.getElementById('result-content').hidden
            && document.getElementById('result-title').textContent === '訳文');
          assert.equal(await page.locator('#follow-up-form').isHidden(), true);
          assert.equal(await page.locator('#result-text').textContent(), '場を和ませる。');
          await page.locator('#explain-btn').click();
          await page.locator('#follow-up-form').waitFor();
          const translatedExplanation = (await messages(page, 'explain')).at(-1);
          assert.deepEqual(translatedExplanation, {
            action: 'explain', text: 'A new sentence.', translatedText: '場を和ませる。'
          });
          await ask(page, '訳文についての質問');
          const translatedQuestion = (await messages(page, 'ask_explanation')).at(-1);
          assert.equal(translatedQuestion.translatedText, '場を和ませる。');
          assert.deepEqual(translatedQuestion.history, []);
          assert.deepEqual(errors, []);
        } finally { await page.close(); }
      });

      await t.test('page tab, readings, settings and keyboard tab switching keep working', async () => {
        const { page, errors } = await setup(browser, platform, directory);
        try {
          assert.equal(await page.locator('#page-panel').isVisible(), true);
          assert.equal(await page.locator('#api-key-warning').isHidden(), true);
          assert.equal(await page.locator('#settings-error-box').isHidden(), true);
          await page.locator('#open-settings-icon').click();
          assert.equal(await page.evaluate(() => window.openedSettings), 1);
          await page.locator('#page-tab').focus();
          await page.keyboard.press('ArrowRight');
          assert.equal(await page.locator('#text-panel').isVisible(), true);
          assert.equal(await page.locator('#text-tab').getAttribute('aria-selected'), 'true');
          await page.keyboard.press('ArrowLeft');
          assert.equal(await page.locator('#page-panel').isVisible(), true);
          await page.locator('#translate-page-btn').click();
          assert.deepEqual((await messages(page, 'launch_page_translation'))[0], {
            action: 'launch_page_translation', tabId: 42, direction: 'ja_to_en'
          });
          await page.locator('#show-readings-btn').click();
          await page.locator('#remove-readings-btn').click();
          assert.deepEqual((await messages(page, 'launch_page_readings'))[0], { action: 'launch_page_readings', tabId: 42 });
          assert.deepEqual((await messages(page, 'remove_page_readings'))[0], { action: 'remove_page_readings', tabId: 42 });
          assert.equal(await page.evaluate(() => window.closedPopups), 3);
          assert.deepEqual(errors, []);
        } finally { await page.close(); }
      });
    } finally { await browser.close(); }
  });
}
