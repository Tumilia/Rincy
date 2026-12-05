#!/usr/bin/env node
'use strict';

// bin/rincy.js — npm 全局命令入口（rincy / rincy start / rincy u / rincy v）
// 不是二进制：npm 安装时把它软链到全局命令目录，里面 require 的仍是 src/server.js。
// 升级路径：git clone 里跑 = git pull + npm install；npm 装的 = npm i -g rincy@latest。

const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const PKG = path.join(__dirname, '..');
let VERSION = '';
try { VERSION = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8')).version || ''; } catch { /* 读不到就空着 */ }

const argv = process.argv.slice(2);
const first = (argv[0] || '').toLowerCase();

function usage() {
  console.log(`Rincy ${VERSION}

  rincy [start] [-p 端口]   启动服务（默认端口 3000）
  rincy u | update          升级到最新版
  rincy v | version         查看版本
  rincy help                这份说明

数据目录：默认包旁 data/；npm 安装时用 ~/.rincy；RINCY_PORT / RINCY_DATA_DIR 环境变量优先。`);
}

// ── 端口解析：-p 8080 / --port 8080 / --port=8080 / -p8080 ──
function portFrom(list) {
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a === '-p' || a === '--port') {
      const v = Number(list[i + 1]);
      if (Number.isInteger(v) && v >= 1 && v <= 65535) return v;
      console.error('端口得是 1-65535 的数字：rincy start -p 8080');
      process.exit(1);
    }
    const m = String(a).match(/^(?:--port=|-p)(\d+)$/);
    if (m) {
      const v = Number(m[1]);
      if (v >= 1 && v <= 65535) return v;
      console.error('端口得是 1-65535 的数字：rincy start -p 8080');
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
    console.log('升级：git pull …');
    const r = spawnSync('git', ['pull', '--ff-only'], { cwd: PKG, stdio: 'inherit' });
    if (r.status !== 0) {
      console.error('git pull 没成——本地有改动或连不上远端，处理后再试。');
      process.exit(1);
    }
    console.log('安装依赖 …');
    spawnSync(npmCmd, ['install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: PKG, stdio: 'inherit' });
  } else {
    // npm 安装：交给 npm
    console.log('升级：npm 安装最新版 …');
    const r = spawnSync(npmCmd, ['install', '-g', 'rincy@latest', '--no-audit', '--no-fund'], { stdio: 'inherit' });
    if (r.status !== 0) {
      console.error('npm 升级没成。若当初是从 Gitee 直装的，可执行：npm i -g gitee:MC2049/Rincy');
      process.exit(1);
    }
  }
  let v = '';
  try { v = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8')).version || ''; } catch { /* 保持空 */ }
  console.log(v ? (v !== VERSION ? `当前版本：${v}（原 ${VERSION}）` : `当前版本：${v}（已是最新）`) : '当前版本：未知');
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
  require('../src/server.js');
} else {
  console.error(`不认识的命令：${argv[0]}\n`);
  usage();
  process.exit(1);
}
