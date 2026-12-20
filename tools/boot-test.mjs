// 发布前冒烟：模拟 DOM 跑通 app.js 的 init() 全链。
// 抓得住「函数未定义 / 顶层引用错误 / 绑定序错乱」这类发布事故（snapshot17 的 loadSettings 事故）。
// 用法：node tools/boot-test.mjs   （exit 0 = 通过）
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function fakeEl(tag = 'div') {
  const listeners = {};
  const el = {
    tagName: tag, style: new Proxy({}, { get: (t, k) => (k in t ? t[k] : (typeof k === 'string' && !['length'].includes(k) ? (() => '') : '')), set: (t, k, v) => (t[k] = v, true) }),
    dataset: {}, children: [], attributes: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    append(...c) { el.children.push(...c); },
    appendChild(c) { el.children.push(c); return c; },
    prepend() {}, remove() {}, removeChild() {}, insertAdjacentElement() { return el; },
    insertAdjacentHTML() {}, focus() {}, blur() {}, select() {}, closest: () => null,
    querySelector: () => fakeEl(), querySelectorAll: () => [],
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    removeEventListener() {},
    setAttribute(k, v) { el.attributes[k] = v; }, getAttribute: (k) => el.attributes[k] ?? null,
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0 }),
    scrollIntoView() {}, click() { (listeners.click || []).forEach((f) => f({ target: el, preventDefault() {}, stopPropagation() {} })); },
    set innerHTML(v) { el._html = v; el.children = []; }, get innerHTML() { return el._html || ''; },
    set textContent(v) { el._text = v; }, get textContent() { return el._text || ''; },
    set value(v) { el._value = v; }, get value() { return el._value ?? ''; },
    set disabled(v) { el._dis = v; }, get disabled() { return el._dis ?? false; },
    set checked(v) { el._chk = v; }, get checked() { return el._chk ?? false; },
    set type(v) { el._type = v; }, get type() { return el._type ?? ''; },
    set placeholder(v) { el._ph = v; }, get placeholder() { return el._ph ?? ''; },
  };
  return el;
}

const ids = new Map();
const byId = (id) => { if (!ids.has(id)) ids.set(id, fakeEl('#' + id)); return ids.get(id); };

const json = (body) => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => body });
const settingsBody = {
  ok: true,
  settings: {
    theme: null, language: 'zh-CN', models: [], providers: [],
    search: {}, background: {},
  },
  params: [],
  agents: [], lang: {},
};
// BOOT_TEST_URL=http://127.0.0.1:PORT 时直连真实服务（发布前端到端）；否则用内置最小闭环
const REAL = process.env.BOOT_TEST_URL;
if (REAL) {
  const realFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (url, opts) => {
    const r = await realFetch(new URL(url, REAL), opts);
    const text = await r.text();
    return { ok: r.ok, status: r.status, headers: { get: () => 'application/json' }, json: async () => { try { return JSON.parse(text); } catch { return {}; } } };
  };
} else {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/params')) return json({ ok: true, params: [] });
    if (u.includes('/api/settings')) return json(settingsBody);
    if (u.includes('/api/lang')) return json({ ok: true, dict: {} });
    if (u.includes('/api/agents')) return json({ ok: true, agents: [] });
    return json({ ok: true });
  };
}
globalThis.window = globalThis;
globalThis.document = {
  documentElement: fakeEl('html'),
  head: fakeEl('head'), body: fakeEl('body'),
  getElementById: byId, querySelector: () => fakeEl(), querySelectorAll: () => [],
  createElement: (t) => fakeEl(t), createTextNode: (s) => ({ textContent: s }),
  addEventListener() {}, removeEventListener() {},
  visibilityState: 'visible',
};
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN', clipboard: { writeText: async () => {} } }, configurable: true });
globalThis.location = { protocol: 'http:', host: '127.0.0.1:3462', href: 'http://127.0.0.1:3462/', search: '', pathname: '/' };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
globalThis.requestAnimationFrame = (f) => setTimeout(() => f(Date.now()), 0);
globalThis.alert = () => {}; globalThis.confirm = () => true;
globalThis.ClipboardItem = class {}; globalThis.FormData = class {}; globalThis.URLSearchParams = URLSearchParams;

const src = readFileSync(join(root, 'web', 'app.js'), 'utf8');
try {
  new Function(src)();
} catch (e) {
  console.error('✗ 顶层执行失败:', e.message);
  process.exit(1);
}
await new Promise((r) => setTimeout(r, 120));
await new Promise((r) => setTimeout(r, 120));
await new Promise((r) => setTimeout(r, 120));
const bannerText = String(byId('boot-banner-text')._text || '');
if (/common\.boot_fail/.test(bannerText)) {
  console.error('✗ init 链失败（boot_fail 横幅出现）:', bannerText || '(无详情)');
  process.exit(1);
}
console.log('✓ boot 冒烟通过：init 全链无未定义引用，无失败横幅');
process.exit(0);
