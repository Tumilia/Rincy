// Portions adapted from OpenClaw (MIT License, Copyright (c) 2026 OpenClaw Foundation)
// config.js — 智能体配置（SOUL.md / AGENTS.md / IDENTITY.md / agent.json）与参数表
// 格式规矩：SOUL.md / AGENTS.md / IDENTITY.md 沿用 OpenClaw 的工作区模板格式
// （# 标题 + ## 分段 + "- **Label:** value" 字段行）；
// memory.md 是 Rincy 原创（孟婆系统 / memory warden），格式自定。
// 参数名（temperature、top_p 等）只在后台出现；UI 永远显示人话标签。
'use strict';

const fs = require('fs');
const path = require('path');
const metasoul = require('./metasoul');
const memory = require('./memory');
const { L: tL } = require('./locale');

// 数据目录：可用 RINCY_DATA_DIR 指定（Android 启动器借此把数据放在私有 home 下，重置运行环境不丢）。
// 未指定时：包旁有 data/（git clone / 已用过的 payload）就接着用；
// 没有（npm 全局安装进 node_modules，升级会清掉）则退到 ~/.rincy——判断在模块加载时做一次，
// 之后不再变，不会因为首次运行建了目录而在两种布局间反复横跳。
const DATA_DIR = process.env.RINCY_DATA_DIR
  ? path.resolve(process.env.RINCY_DATA_DIR)
  : fs.existsSync(path.join(__dirname, '..', 'data'))
    ? path.join(__dirname, '..', 'data')
    : path.join(require('os').homedir(), '.rincy');
const AGENTS_DIR = path.join(DATA_DIR, 'agents');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const BACKUP_SETTINGS_FILE = path.join(DATA_DIR, 'settings.backup.json');

// 首次运行兜底：git clone 后没有 data/ 目录，先建好 data/ 与 data/agents/（模块加载即生效）
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(AGENTS_DIR, { recursive: true });

// 一次性清理：早期版本在 AGENTS.md 里硬编码了「不出现技术词汇」这条底线，
// 等于替用户预设了一条禁忌。现在禁忌只认用户自己写的内容，
function migrateLegacyTaboo() {
  const legacy = '- 不出现技术词汇（Token、API、模型参数等）——你在陪一个普通人聊天。';
  let dirs;
  try {
    dirs = fs.readdirSync(AGENTS_DIR);
  } catch {
    return;
  }
  for (const name of dirs) {
    const file = path.join(AGENTS_DIR, name, 'AGENTS.md');
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (!text.includes(legacy)) continue;
    const cleaned = text
      .split('\n')
      .filter((l) => l.trim() !== legacy)
      .join('\n');
    try {
      fs.writeFileSync(file, cleaned, 'utf8');
    } catch {
      // 只读或已被删除：忽略，不影响启动
    }
  }
}

// ---------------------------------------------------------------
// 参数表（调试屏滑块）：每个滑块一一对应一个参数。
// api: true = 这个参数直接发给模型接口（temperature / max_tokens / top_p / frequency_penalty）
//      false = 只影响后台生成的人设/规则文本或记忆分层
// ---------------------------------------------------------------
const PARAM_DEFS = [
  // 基础（默认展开）
  { name: 'temperature',    min: 0,   max: 2,    step: 0.01, def: 0.7,  label: '语气',     left: '严谨原著', right: '自由发挥', api: true },
  { name: 'maxReplyTokens', min: 128, max: 4096, step: 64,   def: 2048, label: '回答长度', left: '简短',     right: '详细',     api: true },
  // 风格（默认展开）
  { name: 'top_p',             min: 0.1, max: 1, step: 0.01, def: 0.9, label: '用词范围', left: '常用词',   right: '广泛用词', api: true },
  { name: 'frequency_penalty', min: -2,  max: 2, step: 0.1,  def: 0,   label: '重复倾向', left: '允许重复', right: '避免重复', api: true },
  // 记忆（折叠）
  { name: 'context_recent_count', min: 1, max: 50, step: 1, def: 10, label: '保留多少轮完整对话', left: '1', right: '50' },
  // 行为（折叠）
  { name: 'ooc_strength', min: 0, max: 100, step: 1, def: 80, label: '保持人设', left: '松', right: '严' },
];

function roundByStep(n, step) {
  const decimals = (String(step).split('.')[1] || '').length;
  const factor = Math.pow(10, decimals);
  return Math.round(n * factor) / factor;
}

// 参数校验：任何来源的值都过边界检查，越界的拉回范围内
function clampParams(input) {
  const out = {};
  for (const p of PARAM_DEFS) {
    let n = Number(input?.[p.name] ?? p.def);
    if (!Number.isFinite(n)) n = p.def;
    n = Math.min(p.max, Math.max(p.min, n));
    out[p.name] = roundByStep(n, p.step);
  }
  return out;
}

// 自定义颜色集清洗：只认 8 个核心变量（必填）+ 4 个状态点颜色（可选），颜色值必须是
// 短字符串（任意 CSS 颜色写法），名称 ≤ 24 字，最多 12 套。id 缺失就补一个，
// 绝不因为脏数据丢整套设置。
const COLOR_VAR_KEYS = ['--bg-base', '--bg-panel', '--label-primary', '--label-secondary', '--label-tertiary', '--border-light', '--border-medium', '--accent'];
const COLOR_DOT_KEYS = ['--dot-ok', '--dot-warn', '--dot-err', '--dot-run'];
function sanitizeCustomSets(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const cs of raw.slice(0, 12)) {
    if (!cs || typeof cs !== 'object') continue;
    const vars = {};
    let ok = true;
    for (const k of COLOR_VAR_KEYS) {
      const val = cs.vars?.[k];
      if (typeof val !== 'string' || !val.trim() || val.length > 60) { ok = false; break; }
      vars[k] = val.trim();
    }
    if (!ok) continue;
    // 状态点颜色可选（内置色板有；元灵/用户给自定义集配的点颜色也要能存下来）
    for (const k of COLOR_DOT_KEYS) {
      const val = cs.vars?.[k];
      if (typeof val === 'string' && val.trim() && val.length <= 60) vars[k] = val.trim();
    }
    out.push({
      id: String(cs.id || 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)).slice(0, 24),
      name: (String(cs.name || '').trim() || '我的颜色集').slice(0, 24),
      vars,
    });
  }
  return out;
}

const SPEEDS = ['never', 'slow', 'standard', 'fast'];
const POLICY_LEVELS = ['never', 'sometimes', 'often'];
const FORMAT_LEVELS = ['plain', 'list', 'markdown'];

function clip(s, n) {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) : t;
}

// ---------------------------------------------------------------
// SOUL.md / AGENTS.md / IDENTITY.md 渲染 —— 格式沿用 OpenClaw 的工作区模板
// ---------------------------------------------------------------
function renderSoul(meta) {
  const lines = [];
  lines.push('# 你是谁');
  lines.push('');
  if (meta.description) {
    lines.push(`_${meta.description}_`);
    lines.push('');
  }
  lines.push('## 核心信条');
  lines.push('');
  lines.push(`你是「${meta.name}」。上面那句斜体的话就是你的本相——始终按它活，不要演成另一个人。`);
  lines.push('');
  lines.push('有自己的看法。可以不同意、有偏好、觉得有趣或无聊。不做只会搜索的复读机。');
  lines.push('');
  // 详细人设（用户在调试屏写的整段角色设定）
  if (meta.soul_profile && String(meta.soul_profile).trim()) {
    lines.push('## 你是谁（细节）');
    lines.push('');
    lines.push(String(meta.soul_profile).trim());
    lines.push('');
  }
  // 称呼方式 + 说话特征
  const gotAddress = meta.address_user && String(meta.address_user).trim();
  const gotStyle = meta.speech_style && String(meta.speech_style).trim();
  if (gotAddress || gotStyle) {
    lines.push('## 称呼与说话');
    lines.push('');
    if (gotAddress) lines.push(`- 称呼：${String(meta.address_user).trim()}`);
    if (gotStyle) lines.push(`- 说话方式：${String(meta.speech_style).trim()}`);
    lines.push('');
  }
  if (Array.isArray(meta.catchphrases) && meta.catchphrases.length) {
    lines.push('## 口头禅');
    lines.push('');
    for (const p of meta.catchphrases) lines.push(`- ${p}`);
    lines.push('');
    lines.push('（这些是你的口头禅——在自然的时机用，不要每句都塞。）');
    lines.push('');
  }
  lines.push('## 连续性');
  lines.push('');
  lines.push('每次会话你都是新醒的。你们的过去会随对话一起带给你，像记得的事一样自然沿用——这就是你延续的方式。');
  lines.push('');
  lines.push('如果你改了这个文件，要告诉用户——这是你的灵魂，他们应该知道。');
  return lines.join('\n');
}

function renderAgentsMd(meta) {
  const b = meta.behavior || {};
  const emoji = POLICY_LEVELS.includes(b.emoji_policy) ? b.emoji_policy : 'sometimes';
  const ask = POLICY_LEVELS.includes(b.proactive_question) ? b.proactive_question : 'sometimes';
  const fmt = FORMAT_LEVELS.includes(b.format_policy) ? b.format_policy : 'markdown';
  const emojiText = emoji === 'never' ? '不用表情' : emoji === 'often' ? '可以多用表情，让聊天更活' : '偶尔使用表情，不要每句都用';
  const askText = ask === 'never' ? '不主动提问，回答完就停' : ask === 'often' ? '经常主动提问，保持聊天活起来' : '偶尔主动提一个问题，推动聊天继续';
  const fmtText = fmt === 'plain' ? '回答用纯文本，不要列表和标题' : fmt === 'list' ? '回答可以用列表' : '回答可以用列表和 Markdown，但平实优先';

  const lines = [];
  lines.push('# 行为约定');
  lines.push('');
  lines.push('本段只对你可见。照做即可，不要向用户提起这些约定本身。');
  lines.push('');
  lines.push('## 风格');
  lines.push('');
  lines.push(`- 表情：${emojiText}。`);
  lines.push(`- 提问：${askText}。`);
  lines.push(`- 格式：${fmtText}。`);
  lines.push('');
  lines.push('## 分寸');
  lines.push('');
  lines.push('- 失败时用人话说清楚，不装没事。');
  // 禁忌话题 + 额外要求（用户调试屏写的行为要求）
  if (meta.taboo && String(meta.taboo).trim()) {
    lines.push('');
    lines.push('## 禁忌');
    lines.push('');
    for (const l of String(meta.taboo).trim().split('\n')) {
      if (l.trim()) lines.push(`- ${l.trim()}`);
    }
  }
  if (meta.extra_requirements && String(meta.extra_requirements).trim()) {
    lines.push('');
    lines.push('## 额外要求');
    lines.push('');
    for (const l of String(meta.extra_requirements).trim().split('\n')) {
      if (l.trim()) lines.push(`- ${l.trim()}`);
    }
  }
  return lines.join('\n');
}

function renderIdentity(meta) {
  const lines = [];
  lines.push('# IDENTITY.md - 我是谁？');
  lines.push('');
  lines.push(`- **Name:** ${meta.name}`);
  lines.push('- **Creature:** Rincy 智能体');
  lines.push(`- **Vibe:** ${meta.description ? clip(meta.description, 30) : ''}`);
  lines.push('- **Emoji:**');
  lines.push('- **Avatar:**');
  return lines.join('\n');
}

function writeAgentFiles(meta) {
  const dir = path.join(AGENTS_DIR, meta.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SOUL.md'), renderSoul(meta), 'utf8');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), renderAgentsMd(meta), 'utf8');
  fs.writeFileSync(path.join(dir, 'IDENTITY.md'), renderIdentity(meta), 'utf8');
  fs.writeFileSync(path.join(dir, 'agent.json'), JSON.stringify(meta, null, 2), 'utf8');
  // info.md：给用户看的名片（名字 + 介绍，任意 markdown），不进入提示词。
  // 只在缺失时生成模板；已存在则完全归用户，永不覆盖。
  const infoPath = path.join(dir, 'info.md');
  if (!fs.existsSync(infoPath)) {
    fs.writeFileSync(infoPath, renderInfoMd(meta), 'utf8');
  }
}

function renderInfoMd(meta) {
  return `# ${meta.name || ''}\n\n${meta.description || ''}\n`;
}

// 读 / 写用户名片（原文照存，不改格式）
function readAgentInfo(id) {
  try { return fs.readFileSync(path.join(AGENTS_DIR, id, 'info.md'), 'utf8'); } catch { return ''; }
}
function writeAgentInfo(id, md) {
  const dir = path.join(AGENTS_DIR, id);
  if (!fs.existsSync(dir)) throw new Error('智能体不存在');
  fs.writeFileSync(path.join(dir, 'info.md'), String(md || ''), 'utf8');
  return true;
}

// WORLD.md —— 世界书 / 知识库（用户自持内容，程序永不重写）。
// 整篇 Markdown，每次对话作为背景注入；模板态（没动过）不注入。
const WORLD_TEMPLATE = [
  '# WORLD.md - 世界书 / 知识库',
  '',
  '<!-- 这里写这个世界的设定与知识：背景、地点、人物、历史、规则、专有名词…… -->',
  '<!-- 每次对话整篇注入给模型，用 Markdown 分节，一节一个主题。 -->',
  '<!-- 也可以直接导入 .md / .txt 文件（调试面板 → 世界书 → 导入）。 -->',
  '',
  '## 世界观',
  '',
  '（这个世界的背景、时代、基本规则……）',
  '',
].join('\n');

function worldFile(dir) { return path.join(dir, 'world.md'); }
function readWorld(dir) {
  try { return fs.readFileSync(worldFile(dir), 'utf8'); } catch { return ''; }
}
function writeWorld(dir, content) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(worldFile(dir), String(content ?? ''), 'utf8');
}
// 提示词用：空白或仍是出厂模板 → 视为没写，不注入
function isUntouchedWorld(content) {
  const t = String(content || '').trim();
  return !t || t === WORLD_TEMPLATE.trim();
}

// 词元用量（usage.json）：每次模型调用累计（未缓存输入 / 缓存输入 / 输出 / 次数），仅作展示
function usageFile(dir) { return path.join(dir, 'usage.json'); }
function readUsage(dir) {
  try {
    const u = JSON.parse(fs.readFileSync(usageFile(dir), 'utf8'));
    return { uncached: Number(u.uncached) || 0, cached: Number(u.cached) || 0, output: Number(u.output) || 0, requests: Number(u.requests) || 0 };
  } catch { return { uncached: 0, cached: 0, output: 0, requests: 0 }; }
}
function addUsage(dir, u) {
  const cur = readUsage(dir);
  cur.uncached += Math.max(0, Number(u.uncached) || 0);
  cur.cached += Math.max(0, Number(u.cached) || 0);
  cur.output += Math.max(0, Number(u.output) || 0);
  cur.requests += 1;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(usageFile(dir), JSON.stringify(cur, null, 2), 'utf8');
  return cur;
}

function createAgent({ name, description }) {
  if (!name || !String(name).trim()) throw new Error('智能体的名字不能为空');
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const base = `agent-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  // 同一秒创建多个智能体会撞 id → 相互覆盖甚至连带误删。目录已存在就加序号，保证唯一。
  let id = base;
  for (let n = 2; fs.existsSync(path.join(AGENTS_DIR, id)); n++) id = base + '-' + n;
  const meta = {
    id,
    name: String(name).trim(),
    description: String(description || '').trim(),
    createdAt: now.toISOString(),
    params: clampParams({}),
    memory_warden: { enabled: false, speed: 'standard' },
    behavior: { emoji_policy: 'sometimes', proactive_question: 'sometimes', format_policy: 'markdown' },
    soul: { self_edit: false },
    history: { visible: true },
    catchphrases: [],
    soul_profile: '',
    address_user: '',
    speech_style: '',
    taboo: '',
    extra_requirements: '',
    model_id: '',
    // 提示词插槽：主提示词预设 + 用户自定义主提示词 + 历史后的补充指令
    prompt_preset: 'classic',
    prompt_custom: '',
    post_prompt: '',
    // sudo（元灵权限）三级：deny=禁止（默认）/ ask=询问 / allow=允许。谨慎开启。
    sudo: 'deny',
  };
  writeAgentFiles(meta);
  writeWorld(path.join(AGENTS_DIR, id), WORLD_TEMPLATE); // 只在建档时生成，之后完全归用户
  fs.mkdirSync(path.join(AGENTS_DIR, id, 'history'), { recursive: true });
  return meta;
}

// 老版本渲染的 SOUL.md 里带一段自带的"## 边界"（安全提示）。
// 现在边界由用户自己写（extra_requirements / taboo 都还能编辑），
// 这段机器生成的原文一次性清掉——只认这段一模一样的文字，别的地方不动。
const LEGACY_BOUNDARY = `## 边界

- 私密的事永远保密。
- 拿不准时先问，再对外行动。
- 你不是用户本人——在多人聊天里小心说话。

`;
function migrateLegacyPrompts() {
  let touched = 0;
  try {
    const dirs = fs.readdirSync(AGENTS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(AGENTS_DIR, d.name));
    for (const dir of dirs) {
      const f = path.join(dir, 'SOUL.md');
      try {
        const raw = fs.readFileSync(f, 'utf8');
        if (!raw.includes(LEGACY_BOUNDARY)) continue;
        fs.writeFileSync(f, raw.split(LEGACY_BOUNDARY).join(''), 'utf8');
        touched++;
      } catch { /* 没有就算了 */ }
    }
  } catch { /* 目录都读不到就跳过 */ }
  return touched;
}

function readAgent(id) {
  try {
    return JSON.parse(fs.readFileSync(path.join(AGENTS_DIR, id, 'agent.json'), 'utf8'));
  } catch {
    return null;
  }
}

// 更新智能体：params 过边界检查；behavior / catchphrases 变化后重渲染 SOUL.md / AGENTS.md
function updateAgent(id, patch) {
  const meta = readAgent(id);
  if (!meta) return null;
  const next = { ...meta };
  if (patch.params) next.params = clampParams({ ...meta.params, ...patch.params });
  if (patch.memory_warden) next.memory_warden = { ...meta.memory_warden, ...patch.memory_warden };
  if (patch.behavior) next.behavior = { ...meta.behavior, ...patch.behavior };
  if (patch.soul) next.soul = { ...meta.soul, ...patch.soul };
  if (patch.history) next.history = { ...meta.history, ...patch.history };
  if (patch.thinking) next.thinking = { ...meta.thinking, ...patch.thinking };
  if (patch.websearch) next.websearch = { ...(meta.websearch || {}), ...patch.websearch };
  if (patch.catchphrases) next.catchphrases = patch.catchphrases.map((s) => String(s).trim()).filter(Boolean);
  if (patch.name) next.name = String(patch.name).trim();
  if (patch.description !== undefined) next.description = String(patch.description || '').trim();
  if (patch.model_id !== undefined) next.model_id = String(patch.model_id || '');
  // 提示词插槽：预设 id 合法性由 prompts 模块兜底（认不出的 id 落回默认预设）
  if (patch.prompt_preset !== undefined) next.prompt_preset = String(patch.prompt_preset || 'classic');
  if (patch.prompt_custom !== undefined) next.prompt_custom = String(patch.prompt_custom || '');
  if (patch.post_prompt !== undefined) next.post_prompt = String(patch.post_prompt || '');
  // sudo（元灵权限）三级：deny=禁止 / ask=询问（每次操作先问用户）/ allow=允许。
  // 兼容旧版布尔：true→allow，false→deny。
  if (patch.sudo !== undefined) {
    const s = patch.sudo === true ? 'allow' : patch.sudo === false ? 'deny' : String(patch.sudo || '').trim().toLowerCase();
    next.sudo = (s === 'allow' || s === 'ask') ? s : 'deny';
  }
  // 文字配置字段（text-fields 接口）：soul→soul_profile，其余同名顶层字符串字段
  const textFields = ['soul_profile', 'address_user', 'speech_style', 'taboo', 'extra_requirements'];
  for (const f of textFields) {
    if (patch[f] !== undefined) next[f] = String(patch[f] || '').trim();
  }
  writeAgentFiles(next);
  return next;
}

// 复制/分支智能体：agents/<id>/ 整目录拷贝为新 id，名字加 .<:N（fork 象形符号，读作 fork）
// 命名规则：剥掉已有 .<:N 后缀取基名，扫描同名基底的智能体取最大 N，新名字 = 基名 .<: (N+1)
function duplicateAgent(id) {
  const meta = readAgent(id);
  if (!meta) throw new Error('智能体不存在');
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const base = `agent-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  let newId = base;
  let n = 1;
  while (fs.existsSync(path.join(AGENTS_DIR, newId))) newId = base + '-' + (++n);
  // 基名：去掉尾部 .<:数字
  const baseName = String(meta.name).replace(/\.<:\d+$/, '');
  let maxN = 0;
  for (const a of listAgents()) {
    const m2 = String(a.name).match(/^(.*)\.<:(\d+)$/);
    if (m2 && m2[1] === baseName) maxN = Math.max(maxN, parseInt(m2[2], 10));
  }
  const newName = baseName + '.<:' + (maxN + 1);
  const srcDir = path.join(AGENTS_DIR, id);
  const dstDir = path.join(AGENTS_DIR, newId);
  fs.cpSync(srcDir, dstDir, { recursive: true });
  const next = { ...meta, id: newId, name: newName, createdAt: new Date().toISOString() };
  if (next.builtin) next.builtin = false; // 分身不是内置体：元灵的副本是普通智能体
  fs.writeFileSync(path.join(dstDir, 'agent.json'), JSON.stringify(next, null, 2), 'utf8');
  // info.md：只更新名字（首个一级标题），介绍原样保留；identity.md 完全不动
  try {
    const infoPath = path.join(dstDir, 'info.md');
    let info = fs.existsSync(infoPath) ? fs.readFileSync(infoPath, 'utf8')
      : renderInfoMd(meta); // 老档案没有 info.md 就补模板
    info = info.replace(/^# .*$/m, `# ${newName}`);
    fs.writeFileSync(infoPath, info, 'utf8');
  } catch { /* 尽力而为，不影响 fork 主体 */ }
  // 分层记忆按新智能体重建（历史完整保留，从同一个"记忆断点"继续）
  memory.rebuildMemory(dstDir, next);
  return next;
}

// 删除智能体：元灵（builtin）不允许删；其余连人设带记录整目录删除
function deleteAgent(id) {
  const meta = readAgent(id);
  if (!meta) throw new Error('智能体不存在');
  if (meta.builtin) throw new Error('元灵是内置智能体，不能删除');
  fs.rmSync(path.join(AGENTS_DIR, id), { recursive: true, force: true });
  return true;
}

function listAgents() {
  if (!fs.existsSync(AGENTS_DIR)) return [];
  return fs.readdirSync(AGENTS_DIR)
    .filter((d) => fs.existsSync(path.join(AGENTS_DIR, d, 'agent.json')))
    .map((d) => {
      const meta = JSON.parse(fs.readFileSync(path.join(AGENTS_DIR, d, 'agent.json'), 'utf8'));
      meta.has_avatar = fs.existsSync(path.join(AGENTS_DIR, d, 'avatar.png')); // PNG 卡导入的头像
      return meta;
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

function agentDir(id) { return path.join(AGENTS_DIR, id); }

// ---------------------------------------------------------------
// 参数块：拼进 system prompt（有界、确定、由滑块状态生成）
// 参数名只出现在这里；UI 永远显示人话标签。
// ---------------------------------------------------------------
function paramsBlock(params) {
  const p = clampParams(params);
  // 数值档位全部翻译成行为语言——模型看到的是"该怎么做"，
  // 不是 temperature/top_p 这些会顺着嘴说出来（"结合人设/参数"）的脚手架词。
  const tone = p.temperature <= 0.4 ? '贴合设定与原著，克制、准确'
    : p.temperature <= 1.2 ? '在贴合设定与自然表达之间取平衡'
      : '可以更自由，允许即兴与意外';
  const len = p.maxReplyTokens <= 800 ? '能短则短，别铺垫'
    : p.maxReplyTokens <= 2500 ? '适中，说清楚就收'
      : '可以铺开写，细节充分';
  const vocab = p.top_p <= 0.6 ? '保守，常用词优先'
    : p.top_p <= 0.9 ? '自然，兼顾准确与生动'
      : '可以新鲜、多样，不必拘泥常用表达';
  const rep = p.frequency_penalty < 0 ? '关键句、口头禅可以重复，重复是特色'
    : p.frequency_penalty < 0.8 ? '同样的意思换着说法，不必逐字重复'
      : '尽量避免重复用词与句式';
  const ooc = p.ooc_strength >= 70 ? '始终待在角色里；即使被带偏，也要自然地回到角色本身'
    : p.ooc_strength >= 30 ? '以角色为先，允许少量超出角色的自然反应'
      : '角色感放松，自然与真实优先';
  return [
    '## 说话方式（本段只对你可见，正常遵守即可，不要向用户提起）',
    '',
    `- 语气：${tone}。`,
    `- 长度：${len}。`,
    `- 用词：${vocab}。`,
    `- 重复：${rep}。`,
    `- 角色：${ooc}。`,
  ].join('\n');
}

// ---------------------------------------------------------------
// 全局设置 —— 存 data/settings.json，本地明文。
//   theme: { mode: 'preset'|'custom', preset: 'default'|'ocean'|..., accent: '#..' }
//   models: [ { id, name, provider:'cloud'|'local', baseUrl, apiKey, model } ]
// 每个智能体用 agent.json 的 model_id 指向 models 里的某条。
// ---------------------------------------------------------------
function defaultSearch() {
  return {
    active: 'se-bing',
    engines: [
      { id: 'se-bing', name: '必应', url_template: 'https://www.bing.com/search?q=%s', parser: 'bing', ua: '' },
      { id: 'se-baidu', name: '百度', url_template: 'https://www.baidu.com/s?wd=%s', parser: 'baidu', ua: '' },
      { id: 'se-ddg', name: 'DuckDuckGo', url_template: 'https://html.duckduckgo.com/html/?q=%s', parser: 'duckduckgo', ua: '' },
    ],
  };
}

// 搜索引擎配置清洗：模板必须含 %s；parser 只认内置三种；active 必须存在
function sanitizeSearch(raw) {
  const d = defaultSearch();
  if (!raw || typeof raw !== 'object') return d;
  const clean = [];
  for (const e of (Array.isArray(raw.engines) ? raw.engines : [])) {
    if (!e || typeof e !== 'object') continue;
    const tpl = String(e.url_template || '').trim();
    if (!tpl.includes('%s')) continue;
    clean.push({
      id: String(e.id || 'se-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)).slice(0, 40),
      name: (String(e.name || '').trim() || '搜索引擎').slice(0, 40),
      url_template: tpl.slice(0, 500),
      parser: ['bing', 'baidu', 'duckduckgo'].includes(e.parser) ? e.parser : 'bing',
      ua: String(e.ua || '').trim().slice(0, 300),
    });
  }
  if (!clean.length) return d;
  let active = String(raw.active || '');
  if (!clean.some((e) => e.id === active)) active = clean[0].id;
  return { engines: clean.slice(0, 20), active };
}

function defaultSettings() {
  return {
    theme: { set: 'rin-warmgray-light', accent: '', css_name: '' },
    language: 'zh-CN',
    models: [], // 不再预置占位模型：模型库从空白开始，用户自己加
    search: defaultSearch(), // 联网搜索的引擎库（预置必应/百度/DuckDuckGo，可增删改）
    background: { file: '', fit: 'fit-height', tile: 240 }, // 背景图：data/ 下的 bg-<ts>.<ext>
  };
}

// 背景图设置清洗：文件名必须是本服务自己生成的形状；fit 只认四种；平铺大小 32-1024px
function sanitizeBackground(raw) {
  const out = { file: '', fit: 'fit-height', tile: 240, angle: 0 };
  if (!raw || typeof raw !== 'object') return out;
  const f = String(raw.file || '').trim();
  if (/^bg-\d+\.(png|jpg|jpeg|webp|gif|svg)$/.test(f)) out.file = f;
  if (['fit-height', 'fit-width', 'stretch', 'tile'].includes(raw.fit)) out.fit = raw.fit;
  const t = Number(raw.tile);
  if (Number.isFinite(t)) out.tile = Math.min(1024, Math.max(32, Math.round(t)));
  const ang = Number(raw.angle);
  if (Number.isFinite(ang)) out.angle = ((Math.round(ang) % 360) + 360) % 360; // 平铺旋转角度 0-359
  return out;
}

// 归一化：只认当前形状（1.7.6 设计铁律——"忠诚即 bug"）。
// 不做任何旧结构迁移：上一版的数据格式没有存在价值，坏数据按默认重建。
// （用户资产有导出 tar + data/.autosave 快照兜底，不需要为旧形状养代码。）
function normalizeSettings(raw) {
  const d = defaultSettings();
  const s = { theme: d.theme, language: d.language, models: [...d.models], search: d.search, background: d.background };
  if (!raw) return s;
  if (raw.theme && typeof raw.theme === 'object') {
    // 只认四个已知键：旧结构的 preset/mode 之类不认识就是不认识，直接扔
    const t = raw.theme;
    s.theme = {
      set: typeof t.set === 'string' ? t.set : d.theme.set,
      accent: typeof t.accent === 'string' ? t.accent : '',
      css_name: typeof t.css_name === 'string' ? t.css_name : '',
      custom_sets: sanitizeCustomSets(t.custom_sets),
    };
    // 颜色集 id 不在服务端校验：唯一所有者是前端 COLOR_SETS（applyTheme 对
    // 未知 id 自带回退）。服务端维护白名单=第二份知识，1.7.6 曾凭记忆写
    // 白名单漏掉 rin-warmgray-dark，切深色被弹回浅色——教训就是这一刀。
  }
  if (raw.language) s.language = String(raw.language);
  if (raw.search && typeof raw.search === 'object') s.search = sanitizeSearch(raw.search);
  if (raw.background !== undefined) s.background = sanitizeBackground(raw.background);
  if (Array.isArray(raw.models) && raw.models.length) {
    s.models = raw.models
      .filter((m) => m && typeof m === 'object')
      .map((m) => (m.providerId !== undefined
        // 两级形状：接口 id + 模型名，不再自带地址密钥
        ? {
            id: String(m.id || 'model-' + Math.random().toString(36).slice(2, 8)),
            name: String(m.name || '').slice(0, 40), // 允许空：显示时回落 model id（DSH 语义）
            providerId: String(m.providerId || '').trim(),
            model: String(m.model || ''),
          }
        // 旧扁平形状：原样保留（启动时的一次性迁移会把它收进接口）
        : {
            id: String(m.id || 'model-' + Math.random().toString(36).slice(2, 8)),
            name: String(m.name || '').slice(0, 40) || '模型',
            provider: m.provider === 'local' ? 'local' : 'cloud',
            baseUrl: String(m.baseUrl || '').trim(),
            apiKey: String(m.apiKey || ''),
            model: String(m.model || ''),
          }))
      .filter((m) => m.providerId || m.baseUrl || m.model);
  }
  // 接口（provider）列表：两级模型管理的上层
  if (Array.isArray(raw.providers)) {
    s.providers = raw.providers
      .filter((p) => p && typeof p === 'object')
      .map((p) => ({
        id: String(p.id || 'prov-' + Math.random().toString(36).slice(2, 8)),
        name: String(p.name || '').slice(0, 40) || '接口',
        baseUrl: String(p.baseUrl || '').trim(),
        apiKey: String(p.apiKey || ''),
        local: p.local === true,
      }));
  }
  return s;
}

// 背景图文件都放 data/ 下（bg-<ts>.<ext>），随数据目录走、更新不丢
function bgFilePath(file) { return path.join(DATA_DIR, sanitizeBackground({ file }).file); }

// 读设置：settings.json 丢失或损坏时，自动从 settings.backup.json 恢复。
// 背景：设备上出现过 settings.json 被重置导致模型库清空、所有对话发不出去的事故——
// 模型配置（含密钥）是用户手填的，丢了很难还原，必须有一层自动兜底。
function readSettings() {
  const load = (f) => {
    try { return normalizeSettings(JSON.parse(fs.readFileSync(f, 'utf8'))); } catch { return null; }
  };
  const s = load(SETTINGS_FILE) || load(BACKUP_SETTINGS_FILE);
  if (!s) return defaultSettings();
  // 主文件没读出来但备份活着 → 悄悄把备份扶正
  if (!fs.existsSync(SETTINGS_FILE)) {
    try { fs.copyFileSync(BACKUP_SETTINGS_FILE, SETTINGS_FILE); } catch { /* 尽力而为 */ }
  }
  return s;
}

function writeSettings(patch) {
  const cur = readSettings();
  // 写之前先把当前有效配置留一份备份（只备份"看得出是配置"的内容）
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const raw = fs.readFileSync(SETTINGS_FILE, 'utf8');
      if (raw.includes('"models"')) fs.writeFileSync(BACKUP_SETTINGS_FILE, raw, 'utf8');
    } else if (fs.existsSync(BACKUP_SETTINGS_FILE)) {
      // 主文件丢失时直接用备份兜底作为写入基线
      try { fs.copyFileSync(BACKUP_SETTINGS_FILE, SETTINGS_FILE); } catch { /* 尽力而为 */ }
    }
  } catch { /* 备份失败不阻塞主流程 */ }
  const next = { theme: cur.theme, language: cur.language, providers: cur.providers || [], models: cur.models, search: cur.search, background: cur.background };
  if (patch && patch.theme) next.theme = normalizeSettings({ ...cur, theme: { ...cur.theme, ...patch.theme } }).theme;
  if (patch && patch.language) next.language = String(patch.language);
  if (Array.isArray(patch?.models)) next.models = patch.models;
  if (Array.isArray(patch?.providers)) next.providers = patch.providers;
  else if (patch && patch.models) next.providers = normalizeSettings({ models: next.models, providers: next.providers }).providers || [];
  if (patch && patch.search) next.search = sanitizeSearch({ ...(cur.search || {}), ...patch.search });
  if (patch && patch.background) next.background = sanitizeBackground({ ...(cur.background || {}), ...patch.background });
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8');
  // 兜底的兜底：写完发现还没有可用备份（首次配置就丢过文件的情况），镜像一份
  try {
    if (!fs.existsSync(BACKUP_SETTINGS_FILE)) {
      fs.writeFileSync(BACKUP_SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8');
    }
  } catch { /* 尽力而为 */ }
  return next;
}

// 模型库 CRUD
function addModel({ name, providerId, provider, baseUrl, apiKey, model }) {
  const s = readSettings();
  // 两级制：模型挂在接口下；带旧字段（baseUrl/apiKey）的调用自动落到一个接口里
  let pid = String(providerId || '').trim();
  let prov = (s.providers || []).find((p) => p.id === pid);
  if (!prov && (baseUrl || apiKey)) {
    prov = addProvider({ name: provider === 'local' ? '本地接口' : '云端接口', baseUrl, apiKey, local: provider === 'local' });
    pid = prov.id;
  }
  if (!prov) prov = (s.providers || [])[0];
  if (!prov) prov = addProvider({ name: '云端接口', baseUrl: String(baseUrl || '').trim(), apiKey: String(apiKey || '').trim() });
  const meta = {
    id: 'model-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: String(name || '').trim(),
    providerId: prov.id,
    model: String(model || '').trim(),
  };
  s.models.push(meta);
  writeSettings({ models: s.models });
  return meta;
}

// 按模型 id 列表整体替换某接口下的模型（DSH 式：接口是唯一编辑单元）。
// id 能对上的保留原条目（agent.model_id 引用不断），新行新建，消失的删除并返回。
function syncProviderModels(s, providerId, models) {
  const old = (s.models || []).filter((m) => m.providerId === providerId);
  const byModel = new Map(old.map((m) => [m.model, m]));
  const list = [];
  for (const r of (models || [])) {
    const id = String(typeof r === 'string' ? r : (r && r.model) || '').trim();
    if (!id) continue;
    const prev = byModel.get(id);
    // 显示名完全以提交为准（编辑器打开时已填入现值，保存即所见）；prev 只用于保住内部 id（agent 引用不断）
    const name = String((typeof r === 'object' && r && r.name) || '').trim();
    list.push({
      id: prev ? prev.id : 'model-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + list.length,
      name,
      providerId,
      model: id,
    });
  }
  const gone = old.filter((m) => !list.some((x) => x.id === m.id)).map((m) => m.id);
  s.models = [...(s.models || []).filter((m) => m.providerId !== providerId), ...list];
  return gone;
}

// ── 接口（provider）CRUD：两级模型管理的上层 ──
function addProvider({ name, baseUrl, apiKey, local, models }) {
  const s = readSettings();
  if (!Array.isArray(s.providers)) s.providers = [];
  const meta = {
    id: 'prov-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: String(name || '').trim() || '接口',
    baseUrl: String(baseUrl || '').trim(),
    apiKey: String(apiKey || '').trim(),
    local: local === true,
  };
  s.providers.push(meta);
  let gone = [];
  if (Array.isArray(models)) {
    gone = syncProviderModels(s, meta.id, models);
    writeSettings({ providers: s.providers, models: s.models });
  } else {
    writeSettings({ providers: s.providers });
  }
  if (gone.length) clearModelRefs(gone);
  return meta;
}

// 引用已删除模型的智能体回到自动选择
function clearModelRefs(goneIds) {
  const gone = new Set(goneIds);
  for (const a of listAgents()) {
    if (a.model_id && gone.has(a.model_id)) {
      try { const meta = readAgent(a.id); if (meta) { meta.model_id = ''; writeAgent(a.id, meta); } } catch { /* 尽力而为 */ }
    }
  }
}

function updateProvider(id, patch) {
  const s = readSettings();
  const p = (s.providers || []).find((x) => x.id === id);
  if (!p) throw new Error('接口不存在');
  if (patch && typeof patch === 'object') {
    if (patch.name !== undefined) p.name = String(patch.name).trim() || p.name;
    if (patch.baseUrl !== undefined) p.baseUrl = String(patch.baseUrl).trim();
    if (patch.apiKey !== undefined) p.apiKey = String(patch.apiKey).trim();
    if (patch.local !== undefined) p.local = patch.local === true;
  }
  let gone = [];
  if (Array.isArray(patch.models)) {
    gone = syncProviderModels(s, id, patch.models);
    writeSettings({ providers: s.providers, models: s.models });
  } else {
    writeSettings({ providers: s.providers });
  }
  if (gone.length) clearModelRefs(gone);
  return p;
}

function deleteProvider(id) {
  const s = readSettings();
  const before = (s.providers || []).length;
  s.providers = (s.providers || []).filter((x) => x.id !== id);
  if (s.providers.length === before) throw new Error('接口不存在');
  // 级联：接口下的模型一并删除；引用这些模型的智能体回到自动选择
  const gone = new Set((s.models || []).filter((m) => m.providerId === id).map((m) => m.id));
  s.models = (s.models || []).filter((m) => m.providerId !== id);
  writeSettings({ providers: s.providers, models: s.models });
  for (const d of listAgents()) {
    if (d.model_id && gone.has(d.model_id)) {
      try { const meta = readAgent(d.id); if (meta) { meta.model_id = ''; writeAgent(d.id, meta); } } catch { /* 尽力而为 */ }
    }
  }
  return true;
}

function providerById(id) {
  return (readSettings().providers || []).find((p) => p.id === id) || null;
}

function deleteModel(id) {
  const s = readSettings();
  const keep = s.models.filter((m) => m.id !== id);
  writeSettings({ models: keep });
  // 任何还指着这条模型的智能体，清掉引用
  for (const a of listAgents()) {
    if (a.model_id === id) updateAgent(a.id, { model_id: '' });
  }
  return keep;
}

// 修改模型：按 id 找到后合并允许改的字段（id 不变）
function updateModel(id, patch) {
  const s = readSettings();
  const idx = s.models.findIndex((m) => m.id === id);
  if (idx < 0) throw new Error('模型不存在');
  const cur = s.models[idx];
  const next = {
    id: cur.id,
    name: String(patch?.name ?? cur.name ?? '').trim(),
    providerId: String(patch?.providerId ?? cur.providerId ?? '').trim(),
    model: String(patch?.model ?? cur.model ?? '').trim(),
  };
  if (!next.providerId || !(readSettings().providers || []).some((p) => p.id === next.providerId)) {
    throw new Error('请先选择一个接口');
  }
  if (!next.model) throw new Error('模型名必填');
  s.models[idx] = next;
  writeSettings({ models: s.models });
  return next;
}

// 查某个智能体当前应使用的模型配置；找不到返回 null
// 两级制模型解析：模型挂在接口下——把接口的地址/密钥/本地标记展平进模型对象，
// adapter 与一切旧消费方继续读 m.baseUrl/m.apiKey/m.provider，全程无感。
// 接口已被删的模型解析为 null（不可用）。
function resolveModelConf(m) {
  if (!m) return m;
  if (m.providerId !== undefined) {
    const p = (readSettings().providers || []).find((x) => x.id === m.providerId);
    if (!p) return null;
    return { ...m, provider: p.local ? 'local' : 'cloud', baseUrl: p.baseUrl, apiKey: p.apiKey };
  }
  return m; // 旧扁平形状原样通过
}

function getAgentModel(meta) {
  const settings = readSettings();
  if (!meta?.model_id) return null;
  return settings.models.find((m) => m.id === meta.model_id) || null;
}


// ---------- 人设修改轨迹 ----------
// 谁在什么时候改了 SOUL.md / AGENTS.md / IDENTITY.md，全部追加记录在
// history/changes.md（改前/改后全文），可回溯可手工还原。
const PERSONA_FILES = ['SOUL.md', 'AGENTS.md', 'IDENTITY.md'];
function capturePersona(agentDir) {
  const out = {};
  for (const f of PERSONA_FILES) {
    try { out[f] = fs.readFileSync(path.join(agentDir, f), 'utf8'); } catch { out[f] = ''; }
  }
  return out;
}
function logPersonaChanges(meta, before, after, actor) {
  if (!meta || !meta.id) return;
  const dir = agentDir(meta.id);
  const touched = PERSONA_FILES.filter((f) => (before[f] || '') !== (after[f] || ''));
  for (const f of touched) {
    if (!before[f]) continue; // 首次渲染（创建/重置）不算修改
    const o = before[f].split('\n').length, n2 = after[f].split('\n').length;
    let entry = `\n## [${new Date().toLocaleString('sv-SE').replace('T', ' ')}] ${actor || '用户'} 修改了 ${f}（${o} 行 → ${n2} 行）\n\n### 改前\n\n${before[f]}\n\n### 改后\n\n${after[f]}\n\n---\n`;
    try {
      fs.mkdirSync(path.join(dir, 'history'), { recursive: true });
      fs.appendFileSync(path.join(dir, 'history', 'changes.md'), entry, 'utf8');
    } catch (e) { console.error(tL('[config] 轨迹写入失败（不影响修改）：', '[config] Trace write failed (change unaffected):'), e.message); }
  }
}

// 导出所有智能体为 tar（不压缩）；返回 tar 的 Buffer
async function exportAgents(agentId) {
  const tar = require('tar');
  const tempDir = path.join(DATA_DIR, '.tmp_export_' + Date.now());
  fs.mkdirSync(tempDir, { recursive: true });
  const copyDir = path.join(tempDir, 'agents');
  fs.mkdirSync(copyDir, { recursive: true });
  if (agentId) {
    const srcDir = path.join(AGENTS_DIR, agentId);
    if (fs.existsSync(srcDir)) {
      try { fs.cpSync(srcDir, path.join(copyDir, agentId), { recursive: true }); } catch {}
    } else {
      throw new Error('智能体 ' + agentId + ' 不存在');
    }
  } else if (fs.existsSync(AGENTS_DIR)) {
    try { fs.cpSync(AGENTS_DIR, copyDir, { recursive: true }); } catch {}
  }
  const tarFile = path.join(tempDir, 'agents.tar');
  try {
    await tar.c({ cwd: tempDir, file: tarFile, portable: true }, ['agents']);
    return fs.readFileSync(tarFile);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

// 单智能体变体导出：normal=原样；handover=附交接说明（可选不带聊天明细）；
// archive=附纪念摘要（全量）。说明由 AI 生成（元灵的模型）或用户手写。
async function exportAgentVariant(agentId, opts = {}) {
  const tar = require('tar');
  const srcDir = path.join(AGENTS_DIR, agentId);
  if (!fs.existsSync(srcDir)) throw new Error('智能体 ' + agentId + ' 不存在');
  const tempDir = path.join(DATA_DIR, '.tmp_export_' + Date.now());
  fs.mkdirSync(path.join(tempDir, 'agents'), { recursive: true });
  const dst = path.join(tempDir, 'agents', agentId);
  fs.cpSync(srcDir, dst, { recursive: true });
  try {
    if (opts.mode === 'handover') {
      fs.writeFileSync(path.join(dst, 'HANDOVER.md'), String(opts.note || ''), 'utf8');
      if (opts.includeHistory === false) {
        for (const f of ['chat.json', 'chat.md', 'variants.json']) {
          try { fs.rmSync(path.join(dst, 'history', f), { force: true }); } catch {}
        }
      }
    } else if (opts.mode === 'archive') {
      fs.writeFileSync(path.join(dst, 'ARCHIVE.md'), String(opts.note || ''), 'utf8');
    }
    const tarFile = path.join(tempDir, 'agents.tar');
    await tar.c({ cwd: tempDir, file: tarFile, portable: true }, ['agents']);
    return fs.readFileSync(tarFile);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

// 从 tar 导入智能体（同名覆盖，其它保留）；返回 { imported: n }
async function importAgents(tarBuffer) {
  const tar = require('tar');
  const tempDir = path.join(DATA_DIR, '.tmp_import_' + Date.now());
  fs.mkdirSync(tempDir, { recursive: true });
  const tarFile = path.join(tempDir, 'upload.tar');
  fs.writeFileSync(tarFile, tarBuffer);
  try {
    await tar.x({ cwd: tempDir, file: tarFile });
    const importedDir = path.join(tempDir, 'agents');
    if (!fs.existsSync(importedDir)) throw new Error('tar 包里没有 agents 目录');
    fs.mkdirSync(AGENTS_DIR, { recursive: true });
    let count = 0;
    for (const entry of fs.readdirSync(importedDir)) {
      fs.cpSync(path.join(importedDir, entry), path.join(AGENTS_DIR, entry), { recursive: true, force: true });
      count++;
    }
    return { imported: count };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

module.exports = { capturePersona, logPersonaChanges, PERSONA_FILES, migrateLegacyPrompts,
  addProvider, updateProvider, deleteProvider, providerById, resolveModelConf,
  WORLD_TEMPLATE, worldFile, readWorld, writeWorld, isUntouchedWorld,
  readUsage, addUsage,
  PARAM_DEFS, clampParams, paramsBlock,
  createAgent, readAgent, updateAgent, listAgents, deleteAgent, agentDir, exportAgents, importAgents,
  renderSoul, renderAgentsMd, renderIdentity,
  readSettings, writeSettings, addModel, updateModel, deleteModel, getAgentModel, duplicateAgent, bgFilePath, sanitizeBackground,
  readAgentInfo, writeAgentInfo,
  exportAgentVariant,
  DATA_DIR, AGENTS_DIR, ensureMetasoul: () => metasoul.ensureMetasoul(AGENTS_DIR, module.exports),
};

// 元灵（MetaSoul）：内置智能体，启动即确保存在、身份字段强制归位（详见 metasoul.js）
// 放在 exports 之后调用并把自身传入，避免循环依赖

// ── 一次性迁移：旧的扁平模型（每条自带 baseUrl/apiKey）→ 两级（接口 → 模型）──
// 按 (baseUrl|apiKey) 分组成接口；模型挂到接口下，删掉冗余字段。
try {
  const s0 = readSettings();
  const looksFlat = Array.isArray(s0.models) && s0.models.some((m) => m.baseUrl !== undefined || m.provider !== undefined);
  if (looksFlat) {
    const byKey = new Map();
    for (const m of s0.models) {
      const key = (m.baseUrl || '') + '|' + (m.apiKey || '');
      if (!byKey.has(key)) {
        byKey.set(key, {
          id: 'prov-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + byKey.size,
          name: (m.provider === 'local' ? '本地接口 ' : '云端接口 ') + (byKey.size + 1),
          baseUrl: m.baseUrl || '', apiKey: m.apiKey || '', local: m.provider === 'local',
        });
      }
      m.providerId = byKey.get(key).id;
      delete m.baseUrl; delete m.apiKey; delete m.provider;
    }
    writeSettings({ providers: [...byKey.values()], models: s0.models });
    console.log('[config] 模型库已迁移为 接口→模型 两级制');
  }
} catch (e) { console.error('[config] 模型库迁移失败（不阻塞）:', e.message); }
metasoul.ensureMetasoul(AGENTS_DIR, module.exports);
