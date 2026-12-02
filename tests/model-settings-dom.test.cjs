const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const playwright = require(process.env.PLAYWRIGHT_MODULE
  || path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));

const root = path.join(__dirname, '..');
const thinking = 'sarashina3.2-mini-thinking';
const nano = 'sarashina3-nano';

async function setup(browser, platform, directory, saved = {}) {
  const page = await browser.newPage({ viewport: { width: 720, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const icon = fs.readFileSync(path.join(root, directory, 'icons/icon48.png')).toString('base64');
  await page.setContent(fs.readFileSync(path.join(root, directory, 'options.html'), 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace('src="icons/icon48.png"', `src="data:image/png;base64,${icon}"`));
  await page.evaluate(({ platform, saved }) => {
    window.syncSettings = structuredClone(saved);
    window.localSettings = { apiKey: 'test-key' };
    window.syncWrites = [];
    window.localWrites = [];
    window.requests = [];
    window.permissionsRequested = [];
    const ext = {
      runtime: { sendMessage: async message => {
        window.requests.push(structuredClone(message));
        if (message.action === 'prepare_api_key_storage') return { success: true };
        if (message.action === 'test_connection') return { success: true, message: 'テスト用の接続成功' };
        throw new Error(`Unexpected message: ${message.action}`);
      } },
      storage: {
        sync: {
          get: async defaults => ({ ...defaults, ...window.syncSettings }),
          set: async values => {
            window.syncWrites.push(structuredClone(values));
            Object.assign(window.syncSettings, values);
          }
        },
        local: {
          get: async () => ({ ...window.localSettings }),
          set: async values => {
            window.localWrites.push(structuredClone(values));
            Object.assign(window.localSettings, values);
          }
        }
      },
      permissions: { request: async options => {
        window.permissionsRequested.push(structuredClone(options));
        return true;
      } }
    };
    if (platform === 'Safari') window.browser = ext;
    else window.chrome = ext;
  }, { platform, saved });
  await page.addScriptTag({ path: path.join(root, directory, 'options.js') });
  await page.evaluate(() => document.dispatchEvent(new Event('DOMContentLoaded')));
  await page.waitForFunction(() => !document.getElementById('save-btn').disabled);
  return { page, errors };
}

for (const [platform, engine, directory] of [
  ['Chrome', 'chromium', ''], ['Safari', 'webkit', 'safari']
]) {
  test(`${platform}: current model settings`, { timeout: 30000 }, async t => {
    const browser = await playwright[engine].launch({ headless: true });
    try {
      await t.test('thinking is the default and model choices stay visible in both API modes', async () => {
        const { page, errors } = await setup(browser, platform, directory);
        try {
          assert.equal(await page.locator('#chat-model').inputValue(), thinking);
          assert.deepEqual(await page.locator('#chat-model option').evaluateAll(options => options.map(option => option.value)), [thinking, nano]);
          assert.deepEqual(await page.evaluate(() => window.syncWrites), [], 'loading defaults does not overwrite saved settings');
          for (const mode of ['translate', 'chat', 'translate']) {
            await page.locator('#api-mode').selectOption(mode);
            assert.equal(await page.locator('#chat-model-group').isVisible(), true);
          }
          const help = await page.locator('#chat-model-group .helper-text').textContent();
          assert.match(help, /通常チャット・多言語翻訳・Chat Completionsでの翻訳/);
          assert.ok(help.includes(thinking));
          assert.match(help, /解説・訳文のニュアンス・読み付け/);
          assert.match(await page.locator('#api-mode option[value="translate"]').textContent(), /sarashina3\.2-translate/);
          assert.equal(await page.locator('body').getByText(/sarashina3-mini/).count(), 0);
          const overflow = await page.evaluate(() => {
            const canvas = document.createElement('canvas');
            const context = canvas.getContext('2d');
            const clipped = [];
            for (const select of document.querySelectorAll('select')) {
              const style = getComputedStyle(select);
              context.font = style.font;
              const available = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 24;
              for (const option of select.options) {
                if (context.measureText(option.textContent).width > available) clipped.push(`${select.id}: ${option.textContent}`);
              }
            }
            for (const element of document.querySelectorAll('label, .helper-text')) {
              if (element.scrollWidth > element.clientWidth) clipped.push(element.textContent);
            }
            return { clipped, width: document.documentElement.scrollWidth };
          });
          assert.deepEqual(overflow.clipped, []);
          assert.equal(overflow.width, 720);
          if (process.env.MODEL_SETTINGS_SCREENSHOT_DIR) {
            await page.screenshot({ path: path.join(process.env.MODEL_SETTINGS_SCREENSHOT_DIR, `model-settings-${engine}.png`), fullPage: true });
          }
          assert.deepEqual(errors, []);
        } finally { await page.close(); }
      });

      await t.test('only the retired mini is migrated while nano and other saved settings remain unchanged', async () => {
        for (const model of ['sarashina3-mini', thinking, nano]) {
          const saved = { chatModel: model, apiMode: 'translate', pageDefaultDirection: 'ja_to_en', apiBaseUrl: 'https://example.test/v1' };
          const { page, errors } = await setup(browser, platform, directory, saved);
          try {
            const expected = model === 'sarashina3-mini' ? thinking : model;
            assert.equal(await page.locator('#chat-model').inputValue(), expected);
            assert.equal(await page.locator('#api-mode').inputValue(), 'translate');
            assert.equal(await page.locator('#chat-model-group').isVisible(), true);
            assert.equal(await page.locator('#page-default-direction').inputValue(), 'ja_to_en');
            assert.equal(await page.locator('#api-base-url').inputValue(), saved.apiBaseUrl);
            assert.deepEqual(await page.evaluate(() => window.syncSettings), { ...saved, chatModel: expected });
            assert.deepEqual(await page.evaluate(() => window.syncWrites), model === 'sarashina3-mini' ? [{ chatModel: thinking }] : []);
            assert.deepEqual(await page.evaluate(() => window.localWrites), []);
            assert.deepEqual(errors, []);
          } finally { await page.close(); }
        }
      });

      await t.test('selected models are saved and the connection test uses the current choice in either mode', async () => {
        const { page, errors } = await setup(browser, platform, directory);
        try {
          await page.locator('#chat-model').selectOption(nano);
          await page.locator('#save-btn').click();
          await page.waitForFunction(() => window.syncWrites.length === 1 && !document.getElementById('save-btn').disabled);
          assert.equal(await page.evaluate(() => window.syncSettings.chatModel), nano);
          assert.equal(await page.evaluate(() => window.syncSettings.apiMode), 'translate');
          assert.deepEqual(await page.evaluate(() => window.localSettings), { apiKey: 'test-key' });
          await page.locator('#chat-model').selectOption(thinking);
          for (const mode of ['translate', 'chat']) {
            await page.locator('#api-mode').selectOption(mode);
            await page.locator('#test-btn').click();
            await page.waitForFunction(() => !document.getElementById('test-btn').disabled);
            assert.equal(await page.locator('#status-box').textContent(), 'テスト用の接続成功');
            const latest = await page.evaluate(() => window.requests.filter(message => message.action === 'test_connection').at(-1));
            assert.deepEqual(latest, {
              action: 'test_connection', settings: { apiKey: 'test-key', apiBaseUrl: 'https://api.sarashina.ai/v1', apiMode: mode, chatModel: thinking }
            });
          }
          assert.deepEqual(await page.evaluate(() => window.permissionsRequested), platform === 'Safari' ? [
            { origins: ['https://api.sarashina.ai/*'] }, { origins: ['https://api.sarashina.ai/*'] }
          ] : []);
          await page.locator('#save-btn').click();
          await page.waitForFunction(() => window.syncWrites.length === 2 && !document.getElementById('save-btn').disabled);
          assert.equal(await page.evaluate(() => window.syncSettings.chatModel), thinking);
          assert.equal(await page.evaluate(() => window.syncSettings.apiMode), 'chat');
          assert.deepEqual(errors, []);
        } finally { await page.close(); }
      });
    } finally { await browser.close(); }
  });
}
