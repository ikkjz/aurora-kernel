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
  // 翻译候选仍然只收含拉丁字母的节点：中文不需要翻译
  assert.deepEqual(ai.collectTextNodes(document, 40).map((n) => n.trimmed),
    ['GitHub', 'Nihongo no tekisuto 日本語のテキストです']);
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