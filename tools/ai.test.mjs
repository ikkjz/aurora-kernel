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

test('Chinese pages with many Latin brand names are not offered as English', () => {
  // 回归：B 站首页被提示“检测到英语界面”。页头是品牌名与英文导航，正文是中文。
  const nodes = [
    'bilibili', 'Live', 'PLUS', 'APP', 'VIP', 'GitHub', 'MDN', '4K', '1080P',
    '首页', '番剧', '直播', '游戏中心', '会员购', '漫画', '赛事',
    '推荐', '热门', '动画', '音乐', '舞蹈', '游戏', '知识', '科技', '运动', '汽车',
    '生活', '美食', '动物圈', '鬼畜', '时尚', '娱乐', '影视',
    '【4K】这段视频带你看看不一样的小城冬天', '播放量 128万', '弹幕 3.2万',
    'Python 从入门到实践，第三课', '每日一练：核心训练跟练版'
  ];
  const result = ai.detectLanguageFromNodes(nodes);
  assert.equal(result.code, 'zh', JSON.stringify(result));
  // 纯英文页面里只有语言切换入口含汉字时，仍然是英语
  const english = ['Home', 'Explore', 'Settings', 'Sign in', 'Search', 'Watch', 'Share', '中文', 'English'];
  assert.equal(ai.detectLanguageFromNodes(english).code, 'en');
  // 中文页面里零星借用的「の」不应被判成日语
  assert.equal(ai.detectLanguageFromNodes(['小猫の日常', '记录生活の点滴', '今天の心情', '照片の故事']).code, 'zh');
});

test('translation candidates and detection samples differ by design', () => {
  // 识别样本必须包含纯中文节点，否则中文站会被判成英语
  const text = (data) => ({ nodeType: 3, data });
  const element = (tagName, children, extra) => Object.assign({ nodeType: 1, tagName, attributes: {}, children }, extra || {});
  const body = element('body', [
    element('a', [text(' GitHub ')]),
    element('a', [text(' 首页 ')]),
    element('a', [text(' 番剧 ')]),
    // 隐藏的多语言面板不参与识别
    element('div', [text('Nihongo no tekisuto 日本語のテキストです')], { _style: { display: 'none' } })
  ]);
  const document = { nodeType: 9, children: [element('html', [body], { attributes: { lang: 'en' } })] };
  const sample = ai.collectVisibleText(document, 600);
  assert.deepEqual(sample, ['GitHub', '首页', '番剧']);
  assert.equal(ai.detectLanguageFromNodes(sample).code, 'zh');
  // 翻译候选只收含拉丁字母的节点，且同样跳过隐藏子树：中文不需要翻译
  assert.deepEqual(ai.collectTextNodes(document, 40).map((n) => n.trimmed),
    ['GitHub']);
});

test('custom providers only accept http(s) base URLs without embedded credentials', () => {
  assert.equal(ai.validBaseUrl('https://api.example.com/v1'), 'https://api.example.com/v1');
  assert.equal(ai.validBaseUrl('ftp://api.example.com/v1'), '');
  assert.equal(ai.validBaseUrl('javascript:alert(1)'), '');
  assert.equal(ai.validBaseUrl('https://user:secret@api.example.com/v1'), '');
  assert.equal(ai.validBaseUrl('not a url'), '');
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

test('Latin-script pages are detected by function words instead of all being called English', () => {
  assert.equal(ai.detectLatinLanguage('Bienvenue dans votre navigateur. Cette page contient des paramètres et des options pour vous.'), 'fr');
  assert.equal(ai.detectLatinLanguage('Willkommen in Ihrem Browser. Diese Seite enthält Einstellungen und Optionen für Sie.'), 'de');
  assert.equal(ai.detectLatinLanguage('Bienvenido a tu navegador. Esta página contiene ajustes y opciones para ti.'), 'es');
  assert.equal(ai.detectLatinLanguage('Bem-vindo ao seu navegador. Esta página contém configurações e opções para você.'), 'pt');
  assert.equal(ai.detectLatinLanguage('Benvenuto nel tuo browser. Questa pagina contiene impostazioni e opzioni per te.'), 'it');
  assert.equal(ai.detectLatinLanguage('Xin chào, đây là trang cấu hình dành cho bạn. Bạn có thể thay đổi tùy chọn trong trang này.'), 'vi');
  assert.equal(ai.detectLatinLanguage('Welcome to Aurora. This page is rendered by the kernel.'), 'en');
  assert.equal(ai.detectLatinLanguage('GitHub'), 'en');
  assert.equal(ai.detectLanguage('\u0e2a\u0e27\u0e31\u0e2a\u0e14\u0e35\u0e04\u0e38\u0e13\u0e2a\u0e39\u0e48\u0e2b\u0e19\u0e49\u0e32\u0e19\u0e35\u0e49\u0e40\u0e1b\u0e47\u0e19\u0e2b\u0e19\u0e49\u0e32\u0e17\u0e14\u0e2a\u0e2d\u0e1a\u0e20\u0e32\u0e29\u0e32\u0e44\u0e17\u0e22').code, 'th');
});

test('translation targets are validated and cover non-Chinese output', () => {
  assert.deepEqual(ai.translationTarget('ja'), { code: 'ja', label: '日语', short: '日语' });
  assert.equal(ai.translationTarget('not-a-language').code, 'zh-CN');
  assert.ok(ai.translationTargets().some((pair) => pair[0] === 'en'));
});

test('translation batches respect both item and character limits', () => {
  const items = ['a'.repeat(100), 'b'.repeat(100), 'c'.repeat(100), 'd'.repeat(100)];
  assert.equal(ai.chunkTextItems(items, 2, 10000).length, 2);
  assert.deepEqual(ai.chunkTextItems(items, 20, 250).map((batch) => batch.length), [2, 2]);
  const long = ['x'.repeat(600), 'y'.repeat(10)];
  assert.equal(ai.chunkTextItems(long, 20, 256).length, 2);
});

test('chat history keeps the newest bounded window and starts with a user turn', () => {
  const messages = [
    { role: 'user', content: 'u1' }, { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'u2' }, { role: 'assistant', content: 'a2' },
    { role: 'user', content: 'u3' }
  ];
  assert.deepEqual(ai.trimConversation(messages, 2, 10000).map((m) => m.content), ['u3']);
  assert.deepEqual(ai.trimConversation(messages, 4, 10000).map((m) => m.content), ['a1', 'u2', 'a2', 'u3'].slice(1));
  assert.deepEqual(ai.trimConversation(messages, 24, 1000).map((m) => m.content), ['u1', 'a1', 'u2', 'a2', 'u3']);
});

test('translation candidates skip hidden, no-translate, and translate=no subtrees', () => {
  const text = (data) => ({ nodeType: 3, data });
  const element = (tagName, children, extra) => Object.assign({ nodeType: 1, tagName, attributes: {}, children }, extra || {});
  const root = element('body', [
    element('p', [text('Visible label')]),
    element('p', [text('Hidden label')], { _style: { display: 'none' } }),
    element('p', [text('No translate class')], { attributes: { class: 'foo notranslate bar' } }),
    element('p', [text('Declared no translate')], { attributes: { translate: 'no' } })
  ]);
  assert.deepEqual(ai.collectTextNodes(root, 20).map((item) => item.trimmed), ['Visible label']);
});

test('non-Chinese targets include Chinese source nodes while the default target skips them', () => {
  const text = (data) => ({ nodeType: 3, data });
  const element = (tagName, children) => ({ nodeType: 1, tagName, attributes: {}, children });
  const root = element('body', [element('p', [text('中文标题')]), element('p', [text('English label')])]);
  assert.deepEqual(ai.collectTextNodes(root, 20).map((item) => item.trimmed), ['English label']);
  assert.deepEqual(ai.collectTextNodes(root, 20, { all: true }).map((item) => item.trimmed), ['中文标题', 'English label']);
  assert.equal(ai.sameLanguage('zh', 'zh-CN'), true);
  assert.equal(ai.sameLanguage('zh', 'zh-TW'), false);
  assert.equal(ai.sameLanguage('en', 'en-US'), true);
  assert.equal(ai.sameLanguage('en', 'ja'), false);
});
