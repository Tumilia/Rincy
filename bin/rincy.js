#!/usr/bin/env node
'use strict';

// bin/rincy.js — npm 全局命令入口（rincy / rincy start / rincy u / rincy v）
// 不是二进制：npm 安装时把它软链到全局命令目录，里面 require 的仍是 src/server.js。
// 升级路径：git clone 里跑 = git pull + npm install；npm 装的 = npm i -g rincy@latest。
//
// 终端文案跟随系统语言（src/locale.js）；启动后自动打开浏览器，--no-open 可关掉。

const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { L: tL } = require('../src/locale');

const PKG = path.join(__dirname, '..');
let VERSION = '';
try { VERSION = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8')).version || ''; } catch { /* 读不到就空着 */ }

const argv = process.argv.slice(2);
const first = (argv[0] || '').toLowerCase();

// --no-open：启动后不自动打开浏览器（默认是打开）
const NO_OPEN = argv.includes('--no-open') || argv.includes('--no_open');
// --open：显式要求打开（默认也是打开，写出来是为了让人看得见意图）
if (argv.includes('--open')) { /* 默认行为 */ }

function usage() {
  console.log(tL(`Rincy ${VERSION}

  rincy [start] [-p 端口]   启动服务并打开浏览器（默认端口 3000）
  rincy u | update          升级到最新版
  rincy v | version         查看版本
  rincy help                这份说明

  选项：
    -p, --port <端口>       指定端口（1-65535）
    --no-open               启动后不自动打开浏览器

数据目录：默认包旁 data/；npm 安装时用 ~/.rincy；RINCY_PORT / RINCY_DATA_DIR 环境变量优先。`,
    `Rincy ${VERSION}

  rincy [start] [-p <port>]  Start the server and open the browser (default port 3000)
  rincy u | update          Update to the latest version
  rincy v | version         Show the version
  rincy help                This help

  Options:
    -p, --port <port>       Port to listen on (1-65535)
    --no-open               Do not open the browser automatically

Data directory: data/ next to the package; ~/.rincy for npm installs. RINCY_PORT / RINCY_DATA_DIR env vars take precedence.`));
}

// ── 端口解析：-p 8080 / --port 8080 / --port=8080 / -p8080 ──
function portFrom(list) {
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a === '-p' || a === '--port') {
      const v = Number(list[i + 1]);
      if (Number.isInteger(v) && v >= 1 && v <= 65535) return v;
      console.error(tL('端口得是 1-65535 的数字：rincy start -p 8080', 'The port must be a number between 1 and 65535: rincy start -p 8080'));
      process.exit(1);
    }
    const m = String(a).match(/^(?:--port=|-p)(\d+)$/);
    if (m) {
      const v = Number(m[1]);
      if (v >= 1 && v <= 65535) return v;
      console.error(tL('端口得是 1-65535 的数字：rincy start -p 8080', 'The port must be a number between 1 and 65535: rincy start -p 8080'));
      process.exit(1);
    }
  }
  return NaN;
}

// ── 升级 ──
function update() {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  if (fs.existsSync(path.join(PKG, '.git'))) {
    // git clone：拉最新代码，再补依赖
    console.log(tL('升级：git pull …', 'Updating: git pull …'));
    const r = spawnSync('git', ['pull', '--ff-only'], { cwd: PKG, stdio: 'inherit' });
    if (r.status !== 0) {
      console.error(tL('git pull 没成——本地有改动或连不上远端，处理后再试。', 'git pull failed — local changes or no network access; fix that and retry.'));
      process.exit(1);
    }
    console.log(tL('安装依赖 …', 'Installing dependencies …'));
    spawnSync(npmCmd, ['install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: PKG, stdio: 'inherit' });
  } else {
    // npm 安装：交给 npm
    console.log(tL('升级：npm 安装最新版 …', 'Updating: installing the latest from npm …'));
    const r = spawnSync(npmCmd, ['install', '-g', 'rincy@latest', '--no-audit', '--no-fund'], { stdio: 'inherit' });
    if (r.status !== 0) {
      console.error(tL('npm 升级没成。若当初是从 Gitee 直装的，可执行：npm i -g gitee:MC2049/Rincy', 'npm update failed. If you installed straight from Gitee, run: npm i -g gitee:MC2049/Rincy'));
      process.exit(1);
    }
  }
  let v = '';
  try { v = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8')).version || ''; } catch { /* 保持空 */ }
  console.log(v ? (v !== VERSION ? tL(`当前版本：${v}（原 ${VERSION}）`, `Current version: ${v} (was ${VERSION})`) : tL(`当前版本：${v}（已是最新）`, `Current version: ${v} (already up to date)`)) : tL('当前版本：未知', 'Current version: unknown'));
}

// ── 分发 ──
if (first === 'v' || first === 'version' || first === '-v' || first === '--version') {
  console.log(VERSION);
} else if (first === 'u' || first === 'update') {
  update();
} else if (first === 'help' || first === 'h' || first === '--help' || first === '-h') {
  usage();
} else if (first === '' || first === 'start' || first === 's' || first.startsWith('-')) {
  const port = portFrom(first === '' || first.startsWith('-') ? argv : argv.slice(1));
  if (Number.isInteger(port)) process.env.RINCY_PORT = String(port);
  // 启动后自动开浏览器（--no-open 可关）
  if (!NO_OPEN) process.env.RINCY_OPEN = '1';
  require('../src/server.js');
} else {
  console.error(tL(`不认识的命令：${argv[0]}\n`, `Unknown command: ${argv[0]}\n`));
  usage();
  process.exit(1);
}
