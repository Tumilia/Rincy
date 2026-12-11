// sudo.js —— sudo（元灵权限）三级：deny 禁止 / ask 询问 / allow 允许
//
// 语义：
//   deny  —— 默认。普通智能体没有任何元灵级权限。
//   ask   —— 给它元灵的协议与工具，但每次真正落盘前先问用户（待批队列落盘在
//            智能体目录的 sudo_pending.json，刷新页面/重启服务都不丢）。
//   allow —— 元灵同级：写回块与管理操作直接执行，不问。
// 元灵自己永远是 allow。
'use strict';
const fs = require('fs');
const path = require('path');

// 元灵自身 = allow；普通智能体看 meta.sudo（兼容旧版布尔 true/false）
function levelOf(meta, isMetasoul) {
  if (isMetasoul) return 'allow';
  const s = meta && meta.sudo;
  if (s === true) return 'allow';
  if (s === false) return 'deny';
  const v = String(s || '').trim().toLowerCase();
  return (v === 'allow' || v === 'ask') ? v : 'deny';
}

function pendingFile(dir) { return path.join(dir, 'sudo_pending.json'); }

function listPending(dir) {
  try {
    const a = JSON.parse(fs.readFileSync(pendingFile(dir), 'utf8'));
    return Array.isArray(a) ? a : [];
  } catch { return []; }
}

function savePending(dir, list) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(pendingFile(dir), JSON.stringify(list, null, 2), 'utf8');
}

// 加一条待批请求，返回带 id 的记录
function addPending(dir, item) {
  const list = listPending(dir);
  const id = 'sudo-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  const rec = { id, createdAt: new Date().toISOString(), ...item };
  list.push(rec);
  savePending(dir, list);
  return rec;
}

// 取走一条待批请求（取出即从队列移除——批过一次就不再留着）
function takePending(dir, id) {
  const list = listPending(dir);
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) return null;
  const rec = list.splice(i, 1)[0];
  savePending(dir, list);
  return rec;
}

// 把一批 op 变成人话摘要（待批卡片上给用户看）
function opsSummary(ops, en) {
  const S = (zh, e) => (en ? e : zh);
  const lines = [];
  for (const w of ops || []) {
    if (w.op === 'create') {
      const n = (w.fields && w.fields.name) || '';
      lines.push(S('新建智能体「' + n + '」', 'Create agent "' + n + '"'));
    } else if (w.op === 'write') {
      lines.push(S('改写 ' + (w.agent || '') + ' 的 ' + (w.file || ''), 'Rewrite ' + (w.file || '') + ' of ' + (w.agent || '')));
    } else if (w.op === 'theme_colors') {
      lines.push(S('设置配色「' + ((w.fields && w.fields.name) || w.id || '') + '」', 'Set color theme "' + ((w.fields && w.fields.name) || w.id || '') + '"'));
    } else if (w.op === 'theme_css') {
      lines.push(S('写入 CSS 主题「' + (w.name || '') + '」', 'Write CSS theme "' + (w.name || '') + '"'));
    } else if (w.op === 'theme_delete') {
      lines.push(S('删除主题（' + (w.kind || '') + '：' + (w.id || '') + '）', 'Delete theme (' + (w.kind || '') + ': ' + (w.id || '') + ')'));
    } else {
      lines.push(S('操作：' + (w.op || '未知'), 'Operation: ' + (w.op || 'unknown')));
    }
  }
  return lines;
}

module.exports = { levelOf, listPending, addPending, takePending, opsSummary };
