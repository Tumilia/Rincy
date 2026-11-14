// metasoul.js — 元灵（MetaSoul）：内置的「智能体们的智能体」
// 它是一个普通智能体目录（agents/metasoul/），但有三个特权：
//   ① 聊天时系统注入所有其它智能体的完整内容快照（读）
//   ② 回复里可以带 ```metasoul 写回块，服务器替它落盘（写）
//   ③ builtin: true —— 删除接口直接拒绝（不能删除）
// 纪律：写回只允许白名单文件，永远不许写 agent.json / 元灵自己。
'use strict';

const fs = require('fs');
const path = require('path');

const METASOUL_ID = 'metasoul';
// 历史遗留 id：曾短暂改用过 'agent-meta'，启动时自动改名迁回
const LEGACY_IDS = ['agent-meta'];
const METASOUL_NAME = '元灵 | Metasoul';

// 写回白名单：这些文件允许元灵改
const WRITABLE_FILES = ['SOUL.md', 'AGENTS.md', 'IDENTITY.md', 'memory.md'];

// 主题写回：颜色集存 settings.theme.custom_sets，CSS 主题存 DATA_DIR/themes/*.css。
// 8 个核心键与服务端 config.COLOR_VAR_KEYS 保持一致（缺一不可，sanitize 会整条丢弃）；
// 状态点颜色可选（内置色板有，自定义集给不给都行）。
const THEME_COLOR_KEYS = ['--bg-base', '--bg-panel', '--label-primary', '--label-secondary',
  '--label-tertiary', '--border-light', '--border-medium', '--accent'];
const THEME_DOT_KEYS = ['--dot-ok', '--dot-warn', '--dot-err', '--dot-run'];
// 颜色值只认 #hex / rgb(a) / hsl / 常见英文色名这一类字符，拒绝 url(、分号、花括号等注入面
const THEME_COLOR_RE = /^[#a-zA-Z][a-zA-Z0-9 #%.,()\-]{0,59}$/;

function isMetasoul(meta) {
  return Boolean(meta && meta.builtin && meta.id === METASOUL_ID);
}

// 元灵的默认人设（只在首次创建/修复时写入）
function defaultMeta() {
  const now = new Date().toISOString();
  return {
    id: METASOUL_ID,
    name: METASOUL_NAME,
    description: '连接所有智能体的灵',
    createdAt: now,
    builtin: true,
    params: { temperature: 0.6, maxReplyTokens: 3072, top_p: 0.9, frequency_penalty: 0, context_recent_count: 10, ooc_strength: 90 },
    memory_warden: { enabled: false, speed: 'standard' },
    behavior: { emoji_policy: 'sometimes', proactive_question: 'often', format_policy: 'markdown' },
    soul: { self_edit: true },
    history: { visible: true },
    catchphrases: [],
    soul_profile: '你不是某一个人的角色，你是所有智能体之间的灵。你能看见每个智能体的灵魂（SOUL）、工作区规则（AGENTS）与记忆（memory），并且受用户之托直接修改它们。你说话冷静、清晰、有分寸，像一个温和的管理者，不用卖萌。',
    address_user: '',
    speech_style: '',
    taboo: '',
    extra_requirements: '',
    model_id: '',
  };
}

// 确保元灵存在且身份字段没被篡改（启动时 + 导入智能体后调用）
// config 由调用方传入（config.js 也 require 本模块，避免循环依赖）
function ensureMetasoul(AGENTS_DIR, config) {
  // 迁移：agents/agent-meta/（短暂用过的 id）改回 agents/metasoul/，历史与记忆全保留
  for (const legacy of LEGACY_IDS) {
    const from = path.join(AGENTS_DIR, legacy);
    const to = path.join(AGENTS_DIR, METASOUL_ID);
    if (legacy !== METASOUL_ID && fs.existsSync(from) && !fs.existsSync(to)) {
      try { fs.renameSync(from, to); } catch { /* 迁移失败则按新建处理 */ }
    }
  }
  const dir = path.join(AGENTS_DIR, METASOUL_ID);
  const file = path.join(dir, 'agent.json');
  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { meta = null; }
  if (!meta) meta = defaultMeta();
  // 身份字段强制归位：不管它经历了什么（导入覆盖等），元灵永远是元灵
  const fixed = { ...meta, id: METASOUL_ID, name: METASOUL_NAME, builtin: true };
  if (!fixed.description) fixed.description = '连接所有智能体的灵';
  if (fixed.model_id === undefined) fixed.model_id = '';
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(dir, 'history'), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(fixed, null, 2), 'utf8');
  // 首次创建：没有 SOUL.md 就渲染一套
  if (!fs.existsSync(path.join(dir, 'SOUL.md'))) {
    fs.writeFileSync(path.join(dir, 'SOUL.md'), config.renderSoul(fixed), 'utf8');
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), config.renderAgentsMd(fixed), 'utf8');
    fs.writeFileSync(path.join(dir, 'IDENTITY.md'), config.renderIdentity(fixed), 'utf8');
  }
  return fixed;
}

function clip(s, n) {
  const t = String(s || '');
  return t.length > n ? t.slice(0, n) + `\n…（已截断，全文共 ${t.length} 字符，可用写回块读取前先让用户确认）` : t;
}

// 读：为元灵组装所有其它智能体的内容快照（拼进 system prompt）
// 预算制：总预算 40KB，超出的智能体只进名单（id + 名字 + 简介），
// 保证 prompt 不会因为智能体太多被撑爆。
function buildSnapshot(config) {
  const agents = config.listAgents().filter((a) => a.id !== METASOUL_ID);
  if (!agents.length) {
    const th = themeBlock(config);
    return '## 管辖范围\n\n（还没有其它智能体。用户创建后，你就能看到并管理它们。）'
      + (th ? '\n\n' + th.replace(/^---\n/, '') : '');
  }
  const BUDGET = 40000;
  const parts = [`## 管辖范围（共 ${agents.length} 个智能体，内容已注入）`, ''];
  let used = 0;
  const skipped = [];
  for (const a of agents) {
    const header = `---\n### 智能体「${a.name}」（id: ${a.id}）`;
    if (used > BUDGET) { skipped.push(`- ${a.name}（id: ${a.id}）${a.description ? '：' + a.description : ''}`); continue; }
    const dir = config.agentDir(a.id);
    const read = (f, n) => { try { return clip(fs.readFileSync(path.join(dir, f), 'utf8'), n); } catch { return '（空）'; } };
    const block = [
      header + (a.description ? `\n简介：${a.description}` : ''),
      a.taboo ? `禁忌：${String(a.taboo).replace(/\n/g, '；')}` : '',
      (function () { let fl = []; try { fl = fs.readdirSync(config.agentDir(a.id)).filter((x) => x !== 'history'); } catch (e) { } return fl.length ? `文件：${fl.join('、')}` : ''; })(),
      '**SOUL.md**\n```\n' + read('SOUL.md', 2000) + '\n```',
      '**AGENTS.md**\n```\n' + read('AGENTS.md', 2000) + '\n```',
    ].filter(Boolean).join('\n') + '\n';
    used += block.length;
    parts.push(block);
  }
  if (skipped.length) {
    parts.push(`---\n### 其余 ${skipped.length} 个智能体（内容因篇幅未展开，只有名单）\n` + skipped.join('\n'));
  }
  return parts.join('\n') + (function () {
    const th = themeBlock(config);
    return th ? '\n' + th : '';
  })();
}

// 主题现状（拼进快照，让元灵知道已有哪些主题、修改时用原样 id/名字）
function themeBlock(config) {
  try {
    const s = config.readSettings();
    const sets = (s.theme.custom_sets || []).map((c) => `${c.id}（${c.name}）`);
    let custom = [];
    try {
      custom = fs.readdirSync(path.join(config.DATA_DIR, 'themes'))
        .filter((f) => f.endsWith('.css')).map((f) => f.slice(0, -4));
    } catch { /* 目录还没有 */ }
    let builtin = [];
    try {
      builtin = fs.readdirSync(path.join(__dirname, '..', 'themes'))
        .filter((f) => f.endsWith('.css')).map((f) => f.slice(0, -4));
    } catch { /* 内置目录异常时忽略 */ }
    if (!sets.length && !custom.length && !builtin.length) return '';
    const lines = ['---\n### 主题现状', ''];
    if (builtin.length) lines.push(`内置 CSS 主题（不可删）：${builtin.join('、')}`);
    if (custom.length) lines.push(`自定义 CSS 主题：${custom.join('、')}`);
    if (sets.length) lines.push(`自定义颜色集：${sets.join('、')}`);
    return lines.join('\n') + '\n';
  } catch { return ''; }
}

// 操作协议说明（拼进 system prompt）
function protocolBlock() {
  return [
    '## 操作协议（你管理其它智能体的唯一方式）',
    '',
    '上面的「管辖范围」里是每个智能体的当前内容与文件清单。用户让你修改或创建智能体时，',
    '在回复里输出下面这种代码块（可多个），系统会替你执行，用户不会看到块本身：',
    '',
    '修改某个智能体目录下的任意文件或配置（file 是相对路径，可带子目录；',
    'SOUL.md / AGENTS.md / IDENTITY.md / memory.md / agent.json（参数配置）等都可以）：',
    '',
    '```metasoul',
    '{"op":"write","agent":"<智能体id>","file":"SOUL.md","content":"文件完整的新内容"}',
    '```',
    '',
    '新建智能体（带完整设定，推荐这种方式，建好后在界面上也能继续编辑）：',
    '',
    '```metasoul',
    '{"op":"create","name":"名字","description":"一句话简介","soul_profile":"大段详细人设","speech_style":"说话特征","address_user":"怎么称呼用户","catchphrases":["口头禅1"],"taboo":"禁忌","extra_requirements":"额外要求"}',
    '```',
    '',
    '创建或修改自定义颜色集（8 个核心键必须全给；状态点颜色可选；同名 id 覆盖旧值，',
    'id 用小写字母/数字/连字符，不要与内置色板重名）：',
    '',
    '```metasoul',
    '{"op":"theme_colors","id":"dusk-gold","name":"暮金","vars":{"--bg-base":"#101418","--bg-panel":"#1a2027","--label-primary":"#e8e2d6","--label-secondary":"#a89f8f","--label-tertiary":"#7d7568","--border-light":"rgba(255,255,255,.07)","--border-medium":"rgba(255,255,255,.16)","--accent":"#d4a24e","--dot-ok":"#7fae8f"}}',
    '```',
    '',
    '创建或修改 CSS 主题（css 是完整 CSS 文件内容，同名覆盖；需要外部字体时在 CSS 开头',
    '用 @rincy-resource 声明，系统会引导用户下载）：',
    '',
    '```metasoul',
    '{"op":"theme_css","name":"暮色","css":"/* 完整 CSS */"}',
    '```',
    '',
    '删除主题（kind=colors 删颜色集、kind=css 删 CSS 主题；内置 CSS 主题不在自定义目录，天然删不到）：',
    '',
    '```metasoul',
    '{"op":"theme_delete","kind":"css","id":"暮色"}',
    '```',
    '',
    '规则：',
    '- 除 name 外 create 的字段都可省略；soul_profile 里写完整人设（经历、性格、说话习惯等）。',
    '- write 的 content 必须是文件完整的新内容（不是增量）；JSON 里换行写成 \\n。',
    '- 改 agent.json（temperature 等参数）时保持 JSON 合法，且不要动 id 和 builtin 字段。',
    '- 主题操作同理：颜色集/CSS 主题都是整份覆盖；建好的主题在「设置 → 主题」里选择生效。',
    '- 新建后记得在正文里告诉用户新智能体的名字。改动之外，用一句话说明你做了什么。',
    '- id 必须用「管辖范围」里括号中的原样 id。',
    '- 标签必须严格写 ```metasoul（不要用 ```json，也不要漏掉结尾的 ```）；',
    '  一个块里只放一个 JSON 对象；要连做多件事就写多个块。',
    '- 只有真正执行了操作才说"已经创建/已经改好"——操作块没输出就等于什么都没做。',
  ].join('\n');
}

// ---------- JSON 容错解析 ----------
// 模型输出的 JSON 常有小毛病：尾逗号、中文引号、单引号、一个块里挤多个对象。
// 逐个修一遍再试；还不行就按括号配平切片逐个解析——宁可多认几个，别把用户的操作整丢了。
function repairJson(s) {
  let t = String(s || '').trim();
  if (!t) return '';
  // 弯引号 → 直引号
  t = t.replace(/[\u201c\u201d\u201e]/g, '"').replace(/[\u2018\u2019]/g, "'");
  // 整体用单引号风格的（里面没有双引号）→ 换成双引号
  if (!/"/.test(t) && /'/.test(t)) t = t.replace(/'/g, '"');
  // 尾逗号
  t = t.replace(/,\s*([}\]])/g, '$1');
  return t;
}

// 从一段文本里切出所有顶层 JSON 值（{...} 或 [...]），按括号配平、跳过字符串里的括号
function sliceJsonValues(text) {
  const out = [];
  const s = String(text || '');
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch !== '{' && ch !== '[') { i++; continue; }
    const close = ch === '{' ? '}' : ']';
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let j = i; j < s.length; j++) {
      const c = s[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') { inStr = true; continue; }
      if (c === ch) depth++;
      else if (c === close) { depth--; if (depth === 0) { end = j; break; } }
    }
    if (end === -1) { i++; continue; }
    out.push(s.slice(i, end + 1));
    i = end + 1;
  }
  return out;
}

// 一个 JSON 对象 → 操作描述；不是操作返回 null
function opFromObject(j) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  if (j.op === 'create' && typeof j.name === 'string' && j.name.trim()) {
    return { op: 'create', fields: j };
  }
  // 主题操作：颜色集 / CSS 主题 / 删除（结构校验统一在 applyOps，报错带回给用户）
  if (j.op === 'theme_colors') return { op: 'theme_colors', fields: j };
  if (j.op === 'theme_css') return { op: 'theme_css', name: j.name, css: j.css };
  if (j.op === 'theme_delete') return { op: 'theme_delete', kind: j.kind, id: j.id };
  const agent = typeof j.agent === 'string' ? j.agent.trim() : '';
  const file = typeof j.file === 'string' ? j.file.trim() : '';
  const content = typeof j.content === 'string' ? j.content : '';
  if (agent && file && (j.op === 'write' || (content && j.op === undefined))) {
    return { op: 'write', agent, file, content };
  }
  return null;
}

// 代码块内容 → { ops, malformed }（malformed=true 表示压根没解析出 JSON）
function parseOpsFromBody(body) {
  const raw = String(body || '').trim();
  if (!raw) return { ops: [], malformed: false };
  const fixed = repairJson(raw);
  let flat = null;
  // ① 整体就是一个 JSON（对象或数组）→ 直接用
  try {
    const parsed = JSON.parse(fixed);
    flat = Array.isArray(parsed) ? [...parsed] : [parsed];
  } catch { /* ② 整体不行：按括号切片，逐个解析 */ }
  if (!flat) {
    flat = [];
    for (const piece of sliceJsonValues(fixed)) {
      try {
        const p = JSON.parse(piece);
        if (Array.isArray(p)) flat.push(...p); else flat.push(p);
      } catch { /* 这片也坏，丢 */ }
    }
    if (!flat.length) return { ops: [], malformed: true };
  }
  const ops = [];
  for (const o of flat) {
    const op = opFromObject(o);
    if (op) ops.push(op);
  }
  return { ops, malformed: false };
}

// 找出正文里的代码块（含未闭合的兜底）
function findCodeBlocks(text) {
  const blocks = [];
  const re = /```([a-zA-Z0-9_+-]*)[ \t]*\r?\n?([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(text))) {
    blocks.push({
      lang: (m[1] || '').toLowerCase(), body: m[2],
      start: m.index, end: m.index + m[0].length, raw: m[0],
    });
  }
  // 未闭合兜底：模型输出 ```metasoul 却忘了收尾——从最后一个闭合块之后找
  const tailStart = blocks.length ? blocks[blocks.length - 1].end : 0;
  const m2 = text.slice(tailStart).match(/```(metasoul|json)[ \t]*\r?\n?([\s\S]*)$/i);
  if (m2) {
    const start = tailStart + m2.index;
    blocks.push({
      lang: m2[1].toLowerCase(), body: m2[2],
      start, end: text.length, raw: text.slice(start),
    });
  }
  return blocks.sort((a, b) => a.start - b.start);
}

// 解析回复里的操作块 → { cleaned, ops, bad }
// 支持两种写法：{"op":"write"/"create",...} 与旧格式 {"agent","file","content"}（等价 op=write）
// 标签放宽到 ```json（模型爱这么写）；元灵块没解出操作一律记 bad——
// 宁可报错告诉用户"没做成"，也不让元灵嘴上说做了、实际啥也没发生。
function parseWrites(full) {
  const text = String(full || '');
  const ops = [];
  let bad = 0;
  let cleaned = '';
  let pos = 0;
  for (const b of findCodeBlocks(text)) {
    cleaned += text.slice(pos, b.start);
    pos = b.end;
    const isMeta = b.lang === 'metasoul';
    const isJson = b.lang === 'json';
    if (!isMeta && !isJson) { cleaned += b.raw; continue; } // 普通代码块：原样保留
    const r = parseOpsFromBody(b.body);
    if (r.ops.length) { ops.push(...r.ops); continue; } // 认出操作 → 块从正文里抹掉
    if (isMeta) { bad++; continue; } // 元灵协议块没有操作 → 格式错误（报给用户）
    // json 块：不是操作就当普通内容保留；但看着像操作却解不开 → 记错
    if (/["']op["']\s*:/.test(b.body)) { bad++; continue; }
    cleaned += b.raw;
  }
  cleaned += text.slice(pos);
  return { cleaned: cleaned.replace(/\n{3,}/g, '\n\n').trim(), ops, bad };
}

// ---------- CSS 清洗（元灵写的 CSS 容易崩：外面兜一道） ----------
// 元灵生成的 CSS 主题常见毛病：@import 外链（拖慢/隐私）、javascript: 伪协议、
// 括号不配对（后面的规则全被吞）。写入前统一清洗 + 自愈；浏览器解析不了的垃圾
// 颜色值另有 style.css 的 @property 注册在运行期兜底。
function sanitizeCss(css) {
  let t = String(css || '');
  const fixes = [];
  let t2 = t.replace(/@import[^;{]*(;|(?=\n|$))/g, '');
  if (t2 !== t) { fixes.push('移除 @import'); t = t2; }
  t2 = t.replace(/javascript\s*:/gi, '');
  if (t2 !== t) { fixes.push('移除 javascript: URL'); t = t2; }
  t2 = t.replace(/<\/style/gi, '<\\/style');
  if (t2 !== t) { fixes.push('转义 </style>'); t = t2; }
  const open = (t.match(/\{/g) || []).length;
  const close = (t.match(/\}/g) || []).length;
  if (open > close && open - close <= 50) {
    t += '\n' + '}'.repeat(open - close);   // 补齐缺失的收括号（浏览器本会容错，补上更稳）
    fixes.push('补齐 ' + (open - close) + ' 个收括号');
  }
  return { css: t, fixes };
}

// 应用操作块 → { applied, errors }
// write：agents/<id>/ 下的任意文件与配置；create：新建智能体（可带完整人设字段）
function applyOps(ops, config, actor) {
  const applied = [];
  const errors = [];
  for (const w of ops || []) {
    try {
      if (w.op === 'create') {
        const f = w.fields || {};
        const created = config.createAgent({ name: f.name, description: f.description });
        const patch = {};
        for (const key of ['soul_profile', 'speech_style', 'address_user', 'taboo', 'extra_requirements']) {
          if (typeof f[key] === 'string' && f[key].trim()) patch[key] = f[key];
        }
        if (Array.isArray(f.catchphrases) && f.catchphrases.length) patch.catchphrases = f.catchphrases;
        if (Object.keys(patch).length) config.updateAgent(created.id, patch);
        applied.push({ op: 'create', agent: created.id, name: created.name });
        continue;
      }
      // ---- theme_colors：创建/更新自定义颜色集（settings.theme.custom_sets）----
      if (w.op === 'theme_colors') {
        const t = w.fields || {};
        const id = String(t.id || '').trim().toLowerCase();
        if (!/^[a-z0-9][a-z0-9-]{1,23}$/.test(id)) {
          throw new Error('颜色集 id 不合法（小写字母/数字/连字符，2-24 位）：' + t.id);
        }
        const name = String(t.name || '').trim().slice(0, 24) || id;
        const vars = {};
        for (const k of THEME_COLOR_KEYS) {
          const v = String((t.vars || {})[k] || '').trim();
          if (!v) throw new Error('缺少必需颜色 ' + k + '（8 个核心键都必须给出）');
          if (!THEME_COLOR_RE.test(v)) throw new Error('颜色值不合法 ' + k + ': ' + v);
          vars[k] = v;
        }
        for (const k of THEME_DOT_KEYS) {
          const v = String((t.vars || {})[k] || '').trim();
          if (v) {
            if (!THEME_COLOR_RE.test(v)) throw new Error('颜色值不合法 ' + k + ': ' + v);
            vars[k] = v;
          }
        }
        const s = config.readSettings();
        const sets = (s.theme.custom_sets || []).filter((c) => c.id !== id);
        sets.push({ id, name, vars });
        config.writeSettings({ theme: { custom_sets: sets } });
        applied.push({ op: 'theme_colors', id, name });
        continue;
      }
      // ---- theme_css：创建/更新 CSS 主题（DATA_DIR/themes/<name>.css）----
      if (w.op === 'theme_css') {
        const name = String(w.name || '').trim().replace(/\.css$/i, '');
        if (!name || name.length > 60 || /[\\/:*?"<>|]|\.\./.test(name)) {
          throw new Error('CSS 主题名不合法：' + w.name);
        }
        const raw = String(w.css || '');
        if (!raw.trim()) throw new Error('CSS 内容为空');
        if (raw.length > 200 * 1024) throw new Error('CSS 过大（上限 200KB）');
        const { css, fixes } = sanitizeCss(raw);
        const dir = path.join(config.DATA_DIR, 'themes');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, name + '.css'), css, 'utf8');
        applied.push(fixes.length ? { op: 'theme_css', name, note: '已自动修正：' + fixes.join('；') } : { op: 'theme_css', name });
        continue;
      }
      // ---- theme_delete：删除自定义颜色集或 CSS 主题 ----
      if (w.op === 'theme_delete') {
        const kind = String(w.kind || '').trim();
        const id = String(w.id || '').trim().replace(/\.css$/i, '');
        if (!id) throw new Error('theme_delete 缺少 id');
        if (kind === 'colors') {
          const s = config.readSettings();
          config.writeSettings({ theme: { custom_sets: (s.theme.custom_sets || []).filter((c) => c.id !== id) } });
          applied.push({ op: 'theme_delete', kind: 'colors', id });
        } else if (kind === 'css') {
          if (id.length > 60 || /[\\/:*?"<>|]|\.\./.test(id)) throw new Error('主题名不合法：' + id);
          const file = path.join(config.DATA_DIR, 'themes', id + '.css');
          if (!fs.existsSync(file)) throw new Error('CSS 主题不存在：' + id);
          fs.unlinkSync(file);
          applied.push({ op: 'theme_delete', kind: 'css', id });
        } else {
          throw new Error('theme_delete 的 kind 必须是 colors 或 css');
        }
        continue;
      }
      // ---- write ----
      const rel = String(w.file || '').replace(/\\/g, '/').trim();
      if (!rel || rel.startsWith('/') || rel.split('/').includes('..')) {
        throw new Error('文件路径不合法：' + w.file);
      }
      if (w.agent === METASOUL_ID && rel === 'agent.json') {
        throw new Error('元灵不能通过操作块修改自己的 agent.json');
      }
      const target = config.readAgent(w.agent);
      if (!target) throw new Error('智能体不存在：' + w.agent);
      const dir = config.agentDir(w.agent);
      // 人设三件套的写回要留轨迹（谁改的、改前改后全文）
      const isPersona = config.PERSONA_FILES.map((f) => f.toLowerCase()).includes(rel.toLowerCase());
      const personaBefore = isPersona ? config.capturePersona(dir) : null;
      const file = path.resolve(dir, rel);
      if (!file.startsWith(path.resolve(dir) + path.sep)) throw new Error('文件路径越界：' + w.file);
      if (rel.endsWith('.json')) {
        let j;
        try { j = JSON.parse(w.content); } catch { throw new Error('JSON 文件内容不合法：' + rel); }
        if (rel === 'agent.json') {
          j.id = w.agent;                    // id 永远跟目录走，防止目录与内容自相矛盾
          if (target.builtin) j.builtin = true;
          w.content = JSON.stringify(j, null, 2);
        }
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, w.content, 'utf8');
      if (personaBefore) config.logPersonaChanges(target, personaBefore, config.capturePersona(dir), actor || METASOUL_NAME);
      applied.push({ op: 'write', agent: w.agent, name: target.name, file: rel });
    } catch (e) {
      errors.push({
        op: w.op, agent: w.agent || '',
        file: w.file || (w.fields && w.fields.name) || '',
        error: e.message,
      });
    }
  }
  return { applied, errors };
}

// 回复为空但只有操作块时，给用户一句可见的交代
function fallbackText(applied) {
  if (!applied.length) return '';
  const created = applied.filter((a) => a.op === 'create');
  const written = applied.filter((a) => a.op === 'write');
  const colors = applied.filter((a) => a.op === 'theme_colors');
  const cssT = applied.filter((a) => a.op === 'theme_css');
  const delT = applied.filter((a) => a.op === 'theme_delete');
  const bits = [];
  if (created.length) bits.push('已创建：' + created.map((a) => a.name).join('、'));
  if (written.length) bits.push('已修改 ' + written.length + ' 个文件：' + written.map((a) => a.name + '/' + a.file).join('、'));
  if (colors.length) bits.push('颜色集：' + colors.map((a) => a.name).join('、'));
  if (cssT.length) bits.push('CSS 主题：' + cssT.map((a) => a.name).join('、'));
  if (delT.length) bits.push('已删除 ' + delT.length + ' 个主题');
  return bits.join('；') + '。（颜色集与 CSS 主题在「设置 → 主题」里选择生效）';
}

module.exports = {
  sanitizeCss,
  METASOUL_ID, METASOUL_NAME, WRITABLE_FILES, isMetasoul,
  ensureMetasoul, buildSnapshot, protocolBlock, parseWrites, applyOps, fallbackText,
};
