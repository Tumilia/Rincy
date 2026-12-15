// tips.js — 启动提示：从 tips.txt 随机抽一行，启动时打到终端（黄色）
//
// 读取顺序：data/tips.txt（用户自己的，随更新保留）→ 载荷根目录 tips.txt（内置）。
// 都没有 → 静默跳过，不阻塞启动。# 或 ; 开头的行、空行当注释忽略。
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT_TIPS = path.join(__dirname, '..', 'tips.txt');

function readTipLines() {
  // 数据目录解析与 config.js 一致：env → 包旁 data/ 存在? → ~/.rincy（npm 全局安装）
  const dataDir = process.env.RINCY_DATA_DIR
    ? path.resolve(process.env.RINCY_DATA_DIR)
    : fs.existsSync(path.join(__dirname, '..', 'data'))
      ? path.join(__dirname, '..', 'data')
      : path.join(require('os').homedir(), '.rincy');
  const dataTips = path.join(dataDir, 'tips.txt');
  for (const f of [dataTips, ROOT_TIPS]) {
    try {
      const lines = String(fs.readFileSync(f, 'utf8')).split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#') && !l.startsWith(';'));
      if (lines.length) return lines;
    } catch { /* 下一个来源 */ }
  }
  return null;
}

// 抽一行；没有可用的提示返回 ''
function randomTip() {
  try {
    const lines = readTipLines();
    if (!lines || !lines.length) return '';
    return lines[Math.floor(Math.random() * lines.length)];
  } catch { return ''; }
}

// 终端输出：TTY 才上色（黄色），重定向/管道保持纯文本；NO_COLOR 环境也尊重
function printStartupTip(out) {
  const line = randomTip();
  if (!line) return;
  const write = out || console.log;
  const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
  write(useColor ? '\x1b[33m' + line + '\x1b[0m' : line);
}

module.exports = { randomTip, printStartupTip, readTipLines };
