// locale.js —— 终端语言：跟随系统语言
//
// 界面语言（设置里的 zh-CN / en-US）与终端语言是两回事：
// 终端跟着设备/系统走——系统是中文就中文，是英文就英文。
// 判定顺序：
//   1) RINCY_LANG 环境变量（显式覆盖，方便调试）
//   2) LC_ALL / LC_MESSAGES / LANG（POSIX locale）
//   3) Android 的 getprop（Termux 里也有 getprop）
//   4) 兜底 zh-CN（项目主力用户）
'use strict';
const { execFileSync } = require('child_process');

let current = null;

function normalize(v) {
  const s = String(v || '').trim().toLowerCase().replace(/_/g, '-');
  if (!s || s === 'c' || s === 'posix') return '';
  if (s.startsWith('zh')) return 'zh-CN';
  if (s.startsWith('en')) return 'en-US';
  // 其它语言没有对应译文 → 用英文兜底
  return 'en-US';
}

function getpropLocale() {
  for (const key of ['persist.sys.locale', 'ro.product.locale']) {
    try {
      const out = String(execFileSync('getprop', [key], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] }) || '').trim();
      const n = normalize(out);
      if (n) return n;
    } catch { /* 没有 getprop 或取不到 → 下一个 */ }
  }
  return '';
}

// 探测系统语言（结果缓存）
function detect() {
  if (current) return current;
  const override = normalize(process.env.RINCY_LANG);
  if (override) { current = override; return current; }
  for (const k of ['LC_ALL', 'LC_MESSAGES', 'LANG']) {
    const n = normalize(process.env[k]);
    if (n) { current = n; return current; }
  }
  const g = getpropLocale();
  current = g || 'zh-CN';
  return current;
}

function setLang(lang) {
  const n = normalize(lang);
  if (n) current = n;
  return current;
}

function isEn() { return detect() === 'en-US'; }

// 终端文案：L(中文, English)
function L(zh, en) { return isEn() ? (en ?? zh) : (zh ?? en); }

module.exports = { detect, setLang, isEn, L, normalize };
