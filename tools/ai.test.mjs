import test from 'node:test';
import assert from 'node:assert/strict';

const module = await import('../js/ai.js');
const ai = module.default || globalThis.AuroraAI;

test('detectLanguage identifies common interface languages', () => {
  assert.equal(ai.detectLanguage('Welcome to Aurora. This page is rendered by the kernel.').code, 'en');
  assert.equal(ai.detectLanguage('欢迎使用 Aurora 浏览器，这是一段中文界面文本。').code, 'zh');
  assert.equal(ai.detectLanguage('Aurora ブラウザへようこそ。これは日本語のページです。').code, 'ja');
  assert.equal(ai.detectLanguage('Aurora 브라우저에 오신 것을 환영합니다.').code, 'ko');
  assert.equal(ai.detectLanguage('مرحبا بك في متصفح أورورا').code, 'ar');
  assert.equal(ai.detectLanguage('12345 !!!').code, 'und');
});

test('parseTranslations accepts fenced and noisy JSON', () => {
  assert.deepEqual(ai.parseTranslations('["你好","世界"]', 2), ['你好', '世界']);
  assert.deepEqual(ai.parseTranslations('```json\n["你好"]\n```', 1), ['你好']);
  assert.deepEqual(ai.parseTranslations('译文如下：["你好","世界"] 谢谢', 2), ['你好', '世界']);
  assert.deepEqual(ai.parseTranslations('["你好"]', 2), ['你好', '']);
  assert.equal(ai.parseTranslations('不是 JSON', 1), null);
});

test('providers cover domestic and overseas presets', () => {
  const ids = ai.providers().map((p) => p.id);
  for (const id of ['deepseek', 'bigmodel', 'qwen', 'minimax', 'kimi', 'zcode', 'openai', 'claude', 'gemini']) {
    assert.ok(ids.includes(id), id);
  }
  assert.equal(ai.providers().find((p) => p.id === 'claude').kind, 'anthropic');
  assert.equal(ai.providers().find((p) => p.id === 'gemini').kind, 'gemini');
});