// browser.js —— 启动后打开网页（尽量用系统自带的开浏览器方式）
//
// 依次尝试：Termux 的 termux-open-url → Android 的 am start → xdg-open →
// open(macOS) → sensible-browser。都不行就返回 null，由调用方提示手动打开。
'use strict';
const { spawn, spawnSync } = require('child_process');

// 候选：按平台挑，返回 [命令, 参数, 展示名]
function candidates() {
  const u = process.env.__RINCY_URL || '';
  if (process.platform === 'win32') return [['cmd', ['/c', 'start', '', u], 'start']];
  const list = [];
  if (process.env.TERMUX_VERSION) {
    list.push(['termux-open-url', [u], 'termux-open-url']);
    // Termux 没装 termux-api 时也能用 Android 自带的 am 打开
    list.push(['am', ['start', '-a', 'android.intent.action.VIEW', '-d', u], 'am start']);
  }
  list.push(['xdg-open', [u], 'xdg-open']);
  list.push(['open', [u], 'open']);
  list.push(['sensible-browser', [u], 'sensible-browser']);
  return list;
}

// 打开网页；成功返回用的方式名，失败返回 null
function openUrl(url) {
  const u = String(url || '').trim();
  if (!u) return null;
  process.env.__RINCY_URL = u;
  for (const [cmd, args, label] of candidates()) {
    try {
      const r = spawnSync(cmd, args, { stdio: 'ignore', timeout: 5000 });
      if (r.error) continue;          // 命令不存在
      if (r.status === 0 || r.status === null) return label;
    } catch { /* 换下一个 */ }
  }
  // 兜底：异步再试一次 termux-open-url（有些环境第一次调用会被系统拦一下）
  if (process.env.TERMUX_VERSION) {
    try {
      const c = spawn('termux-open-url', [u], { detached: true, stdio: 'ignore' });
      c.unref();
      return 'termux-open-url';
    } catch { /* 不行就算了 */ }
  }
  return null;
}

module.exports = { openUrl };
