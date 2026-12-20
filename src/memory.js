// Portions adapted from OpenClaw (MIT License, Copyright (c) 2026 OpenClaw Foundation)
// memory.js — 聊天存档 + 孟婆系统（memory warden）读写
// 聊天存档（1.17.0 起）：data/agents/<id>/history/chat.json，单一事实来源——
//   用户提问、模型思考、模型回答、重生成分支（entries[].versions）、修改输入分支（branches）
//   全部在这一份 JSON 里；聊天框显示的记录只从这里加载。
//   旧版 chat.md + variants.json 首次读取时自动迁移（原文件保留作备份，不再写入）。
// 记忆（不受存档格式影响）：data/agents/<id>/memory.md 分层记忆，每次请求只发这个给
//   API——重建时只取 entries 当前链，versions / branches 一律不进上下文。
// 纪律：失败永不阻塞回复——任何读写挂了都返回空/降级，由调用方兜底。
'use strict';

const fs = require('fs');
const path = require('path');
const { L: tL } = require('./locale');

// 遗忘速度 → 中期记忆层的保留倍数（相对近期轮数）：
//   较快 = 忘得快 = 中期层薄（1 倍）；标准 = 2 倍；较慢 = 忘得慢 = 中期层厚（3 倍）
//   不遗忘 = 全部对话完整保留在近期层，不分中期远期
const SPEED_MID_FACTOR = { fast: 1, standard: 2, slow: 3, never: Infinity };

function historyFile(agentDir) {
  return path.join(agentDir, 'history', 'chat.json');   // 单一事实来源（1.17.0 起）
}
function legacyMdFile(agentDir) {
  return path.join(agentDir, 'history', 'chat.md');     // 1.16.x 及更早的存档（迁移源，保留不删）
}
function legacyVariantsFile(agentDir) {
  return path.join(agentDir, 'history', 'variants.json'); // 旧版重生成分支（迁移源）
}

function now() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function clip(s, n) {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) : t;
}

// 存档条目正文里的 "## [..]" 会被 parseHistory 误认成条目头——
// 用户消息里粘贴/书写这种行（比如引用聊天存档本身）会在重生成裁剪时
// 被拆条甚至吃掉（1.9.3 前"重新生成时用户消息有概率消失"的老 bug）。
// 写入时在 ## 后塞一个零宽空格，视觉不变、解析不再命中。
function escapeEntryText(t) {
  return String(t || '').replace(/^## (?=\[)/gm, '##\u200b ');
}

// 读取存档（自动迁移旧格式）：返回 { version, entries, branches }
// entries = 当前生效链；branches = 修改输入留下的旧分支；versions 内嵌在 AI 条目上。
function loadArchive(agentDir) {
  try {
    const j = JSON.parse(fs.readFileSync(historyFile(agentDir), 'utf8'));
    if (j && Array.isArray(j.entries)) return { version: 2, entries: j.entries, branches: Array.isArray(j.branches) ? j.branches : [] };
  } catch { /* 不存在或损坏 → 尝试迁移旧格式 */ }
  return migrateLegacy(agentDir);
}

// 旧 chat.md + variants.json → chat.json。迁移后旧文件保留（备份），不再回写。
function migrateLegacy(agentDir) {
  const entries = [];
  let md = '';
  try { md = fs.readFileSync(legacyMdFile(agentDir), 'utf8'); } catch { /* 没有旧存档 */ }
  if (md.trim()) {
    for (const e of parseHistory(md)) {
      entries.push({
        kind: e.who === '用户' ? 'user' : 'ai',
        ts: e.ts, who: e.who, text: e.text, thought: e.thought || '',
        versions: [], variant: 0,
      });
    }
    // 旧版重生成分支挂回对应序号的 AI 条目（键 "n" = 第 n 条 AI 回复，1 起数）
    let variants = {};
    try { variants = JSON.parse(fs.readFileSync(legacyVariantsFile(agentDir), 'utf8')); } catch { /* 没有 */ }
    let aiN = 0;
    for (const e of entries) {
      if (e.kind !== 'ai') continue;
      aiN++;
      const list = variants[String(aiN)];
      if (Array.isArray(list) && list.length) {
        e.versions = list.map((v) => ({ t: String(v.t || ''), text: String(v.text || ''), thought: String(v.thought || '') }));
        const pos = e.versions.findIndex((v) => v.text === e.text);
        e.variant = pos >= 0 ? pos : (e.versions.push({ t: e.ts, text: e.text, thought: e.thought || '' }) - 1);
      }
    }
  }
  const archive = { version: 2, entries, branches: [] };
  if (entries.length || md.trim()) saveArchive(agentDir, archive); // 空对话不落盘，等第一条消息
  return archive;
}

function saveArchive(agentDir, archive) {
  try {
    fs.mkdirSync(path.dirname(historyFile(agentDir)), { recursive: true });
    fs.writeFileSync(historyFile(agentDir), JSON.stringify(archive, null, 1), 'utf8');
  } catch (e) {
    console.error(tL('[memory] 存档写入失败（不影响回复）：', '[memory] Archive write failed (reply unaffected):'), e.message);
  }
}

// 当前生效链（发给模型的内容、聊天框渲染都只从这里来）
function listEntries(agentDir) {
  return loadArchive(agentDir).entries;
}

// ① 完整本地存档：追加一条消息。
// carryVersions：重生成时由 popLastAI 带回来的旧版本列表——接回新条目上，
// 让同一槽位的历次回答（重生成分支）在 JSON 里延续。
function appendHistory(agentDir, who, text, thought, carryVersions) {
  try {
    const archive = loadArchive(agentDir);
    const entry = {
      kind: who === '用户' ? 'user' : 'ai',
      ts: now(), who: String(who || ''), text: String(text || ''), thought: String(thought || ''),
    };
    if (entry.kind === 'ai') {
      entry.versions = [];
      for (const v of (Array.isArray(carryVersions) ? carryVersions : [])) {
        if (v && String(v.text || '')) entry.versions.push({ t: String(v.t || ''), text: String(v.text || ''), thought: String(v.thought || '') });
      }
      // 当前这条回答也是它自己的一个版本（与已登记文本相同则不重复登记）
      if (!entry.versions.some((v) => v.text === entry.text)) {
        entry.versions.push({ t: entry.ts, text: entry.text, thought: entry.thought });
      }
      entry.variant = entry.versions.length - 1;
    }
    archive.entries.push(entry);
    saveArchive(agentDir, archive);
  } catch (e) {
    console.error(tL('[memory] 存档写入失败（不影响回复）：', '[memory] Archive write failed (reply unaffected):'), e.message);
  }
}

// 从完整存档解析出 {ts, who, text} 数组（"## [时间] 谁" 为分隔）
function parseHistory(md) {
  const out = [];
  let cur = null, inThought = false;
  for (const line of String(md).split('\n')) {
    const m = line.match(/^## \[([^\]]*)\] (.+)$/);
    if (m) {
      // 条目头写的是角色名（用户 / 智能体名）——只要是头就是一条新条目。
      // 防注入不在这里（写入侧 escapeEntryText 已把正文里的 "## [" 转义），
      // 1.9.4 曾在这里收紧成只认 用户/AI，结果所有智能体的回复都被黏进用户消息（1.10.1 回退）。
      if (cur) out.push(cur);
      cur = { ts: m[1], who: m[2].trim(), text: '', thought: '' };
      inThought = false;
    } else if (cur) {
      const t = line.trim();
      if (t === '```思考') { inThought = true; continue; }
      if (inThought && t === '```') { inThought = false; continue; }
      if (!t) continue;
      if (inThought) cur.thought += (cur.thought ? '\n' : '') + t;
      else cur.text += (cur.text ? '\n' : '') + t;
    }
  }
  if (cur) out.push(cur);
  return out;
}

// 把条目数组写回完整存档（重生成/编辑消息时的历史裁剪用）
function writeHistory(agentDir, entries) {
  try {
    fs.mkdirSync(path.dirname(historyFile(agentDir)), { recursive: true });
    let md = '';
    for (const e of entries) {
      md += `\n## [${e.ts}] ${e.who}\n\n${e.text || ''}\n`;
      if (e.thought) md += `\n\`\`\`思考\n${e.thought}\n\`\`\`\n`;
    }
    fs.writeFileSync(historyFile(agentDir), md, 'utf8');
  } catch (e) {
    console.error(tL('[memory] 存档回写失败（不影响回复）：', '[memory] Archive rewrite failed (reply unaffected):'), e.message);
  }
}

// 历史裁剪：
//   popLastAI        → 去掉末尾的 AI 回复（重生成：同一条用户消息重新生成）
//   popUserAndAfter  → 去掉最后一条用户消息及其后的所有内容（修改输入：编辑后重发）
// lastUserText → 最后一条用户消息文本（重生成要用它当提示），无则空串
function lastUserText(agentDir) {
  try {
    const entries = listEntries(agentDir);
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].kind === 'user') return entries[i].text;
    }
  } catch { /* 读不到就当没有 */ }
  return '';
}
// 重生成：当前回答先登记进自己的版本表 → 摘掉末尾 AI 条目并返回（versions 随行，
// 编辑最后一条 AI 条目（开场白/半截回复的修订）：成功 true，末尾不是 AI 返回 false
function editLastAI(agentDir, text) {
  try {
    const archive = loadArchive(agentDir);
    const entries = archive.entries;
    if (!entries.length || entries[entries.length - 1].kind !== 'ai') return false;
    entries[entries.length - 1].text = text;
    saveArchive(agentDir, archive);
    return true;
  } catch { return false; }
}
// 由调用方经 appendHistory 的 carryVersions 接回下一条回答——版本史跨重生成延续）。
function popLastAI(agentDir) {
  try {
    const archive = loadArchive(agentDir);
    const entries = archive.entries;
    const removed = [];
    while (entries.length && entries[entries.length - 1].kind === 'ai') removed.push(entries.pop());
    const entry = removed[0] || null;
    if (entry) {
      if (!entry.versions.some((v) => v.text === entry.text)) {
        entry.versions.push({ t: entry.ts, text: entry.text, thought: entry.thought || '' });
      }
      entry.variant = Math.max(0, entry.versions.findIndex((v) => v.text === entry.text));
    }
    saveArchive(agentDir, archive);
    return entry;
  } catch (e) {
    console.error(tL('[memory] 裁剪失败（不影响回复）：', '[memory] Trim failed (reply unaffected):'), e.message);
    return null;
  }
}
// 修改输入：摘掉最后一条用户消息及其后的 AI 回复，整组存进 branches（修改分支留档；
// 仅存档——重建记忆只取 entries 当前链，分支内容不进上下文）。
function popUserAndAfter(agentDir) {
  try {
    const archive = loadArchive(agentDir);
    const entries = archive.entries;
    let cut = entries.length;
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i].kind === 'user') { cut = i; break; }
    }
    const group = entries.slice(cut);
    const user = group.find((e) => e.kind === 'user');
    if (user) {
      archive.branches.push({
        ts: now(), reason: 'edit',
        user: { ts: user.ts, text: user.text },
        replies: group.filter((e) => e.kind === 'ai')
          .map((e) => ({ ts: e.ts, text: e.text, thought: e.thought || '' })),
      });
    }
    archive.entries = entries.slice(0, cut);
    saveArchive(agentDir, archive);
  } catch (e) {
    console.error(tL('[memory] 裁剪失败（不影响回复）：', '[memory] Trim failed (reply unaffected):'), e.message);
  }
}

// ---------- 断点（中断续写）----------
// 半截回复存在 history/breakpoint.json，不进 chat.md——
// 完成才入档，存档永远干净；重启后继续按钮仍可用。
function breakpointFile(agentDir) { return path.join(agentDir, 'history', 'breakpoint.json'); }
function readBreakpoint(agentDir) {
  try {
    const b = JSON.parse(fs.readFileSync(breakpointFile(agentDir), 'utf8'));
    return b && String(b.full || '').trim() ? { full: String(b.full), thought: String(b.thought || ''), ts: b.ts, reason: b.reason } : null;
  } catch { return null; }
}
function writeBreakpoint(agentDir, bp) {
  try {
    fs.mkdirSync(path.dirname(breakpointFile(agentDir)), { recursive: true });
    fs.writeFileSync(breakpointFile(agentDir), JSON.stringify({ full: String(bp.full || ''), thought: String(bp.thought || ''), ts: new Date().toISOString(), reason: bp.reason || '' }), 'utf8');
  } catch { /* 断点写失败不影响主流程 */ }
}
function clearBreakpoint(agentDir) {
  try { fs.rmSync(breakpointFile(agentDir), { force: true }); } catch { /* 忽略 */ }
}

// ①½ 中期记忆的模型真摘要（孟婆毕业版，毕业它自己注释里"后续接模型摘要"的 TODO）：
//   - 覆盖进度存 mid-summary.json（covered = 已摘要的中期条数，lastTs = 最后一条的时间戳）
//   - 每凑满 BATCH 条新中期对话才滚动融合一次（平时不花模型钱；回复永不等待它）
//   - 失败静默：rebuildMemory 拿不到缓存就退回 60 字截短
const MID_BATCH = 6;
function midSummaryFile(agentDir) { return path.join(agentDir, 'mid-summary.json'); }
function readMidSummary(agentDir) {
  try { return JSON.parse(fs.readFileSync(midSummaryFile(agentDir), 'utf8')); }
  catch { return null; }
}
async function updateMidSummary(agentDir, meta, modelConf, adapter) {
  try {
    if (!modelConf || !adapter) return;
    if (meta?.memory_warden?.enabled !== true) return;
    const speed = meta?.memory_warden?.speed || 'standard';
    if (!Number.isFinite(SPEED_MID_FACTOR[speed])) return; // 不遗忘：没有中期层
    const recentCount = Math.max(1, Number(meta?.params?.context_recent_count) || 10);
    const entries = listEntries(agentDir);
    const older = entries.slice(0, Math.max(0, entries.length - recentCount));
    const midCount = Math.min(older.length, recentCount * (SPEED_MID_FACTOR[speed] ?? 2));
    const mid = older.slice(-midCount); // 与 rebuildMemory 的中期定义严格一致：older 的末尾 midCount 条
    if (!mid.length) return;
    let cache = readMidSummary(agentDir) || { covered: 0, lastTs: '', text: '' };
    let covered = cache.covered || 0;
    // 历史被清空/重生成/分叉过（时间戳对不上）→ 进度作废，从头再来
    if (covered > 0 && (covered > mid.length || (mid[covered - 1] || {}).ts !== cache.lastTs)) {
      covered = 0; cache = { covered: 0, lastTs: '', text: '' };
    }
    if (covered >= mid.length) return;                 // 没有新的中期对话
    if (covered > 0 && mid.length - covered < MID_BATCH) return; // 攒批：不足一批先不动，省模型钱
    const batch = mid.slice(covered);
    const body = batch.map((e) => `[${e.ts}] ${e.who}：${clip(e.text, 400)}`).join('\n').slice(0, 6000);
    const prev = cache.text ? `既有摘要：\n${clip(cache.text, 800)}\n\n` : '';
    const prompt = `${prev}以下是更早的中期对话。请把它们融合成一份更新的要点摘要：保留事实、决定、人名、数字和未完成的事，去掉寒暄；直接输出摘要正文，不要客套。\n\n${body}`;
    const res = await adapter.chatStream({
      modelConf,
      messages: [{ role: 'user', content: prompt }],
      params: { temperature: 0.3 },
      think: false,
      onDelta: () => {},
    });
    const text = String(res || '').trim();
    if (!text) return;
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(midSummaryFile(agentDir), JSON.stringify({
      covered: mid.length,
      lastTs: mid[mid.length - 1].ts,
      text: clip(cache.text ? cache.text + '\n' + text : text, 1600),
    }, null, 2), 'utf8');
  } catch (e) {
    console.error(tL('[memory] 中期摘要生成失败（静默降级）：', '[memory] Mid-term summary failed (silent fallback):'), e.message);
  }
}

// ② 分层记忆重建（孟婆的核心）：
//    近期记忆 = 最近 N 条完整带时间戳的对话（N = params.context_recent_count）
//    中期记忆 = 再往前 M 条，压缩成摘要（M = N × 遗忘速度倍数；骨架版：截短，后续接模型摘要）
//    远期记忆 = 剩下的，只留要点关键词
function rebuildMemory(agentDir, meta, opts = {}) {
  const speed = meta?.memory_warden?.speed || 'standard';
  const recentCount = Math.max(1, Number(meta?.params?.context_recent_count) || 10);
  const midFactor = SPEED_MID_FACTOR[speed] ?? SPEED_MID_FACTOR.standard;

  const entries = listEntries(agentDir);
  // 重生成中间态：末尾的用户消息本轮正要重新回答——它已作为"当前消息"单独进上下文，
  // 不能再进分层记忆，否则同一句话会以「此前对话的延续」和当前消息出现两次。
  // 只摘最后一条（更早的连续用户消息仍留在记忆里，否则会整句丢失）。
  const pool = (opts.excludeTrailingUser && entries.length && entries[entries.length - 1].kind === 'user')
    ? entries.slice(0, -1)
    : entries;
  let recent, mid, far;
  if (!Number.isFinite(midFactor)) {
    recent = pool; mid = []; far = []; // 不遗忘：全部完整保留
  } else {
    recent = pool.slice(-recentCount);
    const older = pool.slice(0, Math.max(0, pool.length - recentCount));
    const midCount = Math.min(older.length, recentCount * midFactor);
    mid = older.slice(-midCount);
    far = older.slice(0, Math.max(0, older.length - midCount));
  }

  const lines = ['# 记忆', ''];

  lines.push('## 近期记忆');
  if (!recent.length) lines.push('（还没有对话）');
  for (const e of recent) {
    lines.push(`- [${e.ts}] ${e.who}：${e.text}`);
    // 深度思考的摘要跟在对应回答后进记忆——模型记得自己当时是怎么想的
    if (e.who !== '用户' && e.thought) lines.push(`  - 思考摘要：${clip(e.thought, 100)}`);
  }
  lines.push('');

  lines.push('## 中期记忆（压缩摘要）');
  if (!mid.length) {
    lines.push('（暂无）');
  } else {
    // 模型真摘要优先（孟婆毕业版：updateMidSummary 异步生成，这里只读缓存）；
    // 摘要没赶上生成的部分，退回机械截短兜底。
    const cache = readMidSummary(agentDir);
    const useUpTo = cache && cache.covered > 0 ? Math.min(cache.covered, mid.length) : 0;
    if (useUpTo > 0 && cache.text) lines.push(clip(cache.text, 1200));
    for (const e of mid.slice(useUpTo)) lines.push(`- ${e.who}说过：${clip(e.text, 60)}…`);
  }
  lines.push('');

  lines.push('## 远期记忆（要点关键词）');
  if (!far.length) lines.push('（暂无）');
  for (const e of far) lines.push(`- ${clip(e.text, 12)}…`);

  const md = lines.join('\n') + '\n';
  try {
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(path.join(agentDir, 'memory.md'), md, 'utf8');
  } catch (e) {
    console.error(tL('[memory] memory.md 写入失败（不影响回复）：', '[memory] memory.md write failed (reply unaffected):'), e.message);
  }
  return md;
}

function readMemory(agentDir) {
  try {
    return fs.readFileSync(path.join(agentDir, 'memory.md'), 'utf8');
  } catch {
    return '';
  }
}

// 清空聊天记录（不删人设）：完整存档重写为空 + memory.md 重建
function clearHistory(agentDir, meta) {
  try {
    fs.mkdirSync(path.dirname(historyFile(agentDir)), { recursive: true });
    fs.writeFileSync(historyFile(agentDir), JSON.stringify({ version: 2, entries: [], branches: [] }, null, 1), 'utf8');
    // 旧格式文件一并清掉，避免下次迁移把已删除的记录又带回来
    for (const f of [legacyMdFile(agentDir), legacyVariantsFile(agentDir)]) {
      try { fs.rmSync(f, { force: true }); } catch { /* 忽略 */ }
    }
  } catch (e) {
    console.error(tL('[memory] 清空存档失败：', '[memory] Clearing the archive failed:'), e.message);
  }
  rebuildMemory(agentDir, meta);
}

// ---------- 回复分支（重生成的历史版本） ----------
// ---------- 版本切换（重生成的历史分支） ----------
// 版本直接内嵌在每条 AI 条目的 versions 上；n = 第 n 条 AI 回复（1 起数）。
// 切换 = 原地用 versions[idx] 替换条目正文与思考，重建记忆后生效。
function switchVersion(agentDir, n, idx) {
  const entries = listEntries(agentDir);
  let seen = 0;
  for (const e of entries) {
    if (e.kind !== 'ai') continue;
    seen++;
    if (seen !== Number(n)) continue;
    const list = Array.isArray(e.versions) ? e.versions : [];
    if (!(idx >= 0 && idx < list.length)) return null;
    const v = list[idx];
    e.ts = v.t || e.ts;
    e.text = String(v.text || '');
    e.thought = String(v.thought || '');
    e.variant = idx;
    saveArchive(agentDir, { version: 2, entries, branches: loadArchive(agentDir).branches });
    return e;
  }
  return null;
}

module.exports = {
  editLastAI,
  readBreakpoint, writeBreakpoint, clearBreakpoint,
  appendHistory, listEntries, parseHistory, lastUserText, popLastAI, popUserAndAfter,
  rebuildMemory, readMemory, clearHistory, switchVersion, updateMidSummary, readMidSummary,
  loadArchive, saveArchive,
};
