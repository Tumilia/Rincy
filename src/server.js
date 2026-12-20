// server.js — Rincy 入口：小号大管家
// 静态文件 + 创建智能体 + 聊天（流式）+ memory.md 自动读写。
// 纪律：回复路径上任何一步失败都不吞消息——错误用人话发到流里。
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const config = require('./config');
const prompts = require('./prompts.js');
const Busboy = require('busboy');
const memory = require('./memory');
const stcard = require('./stcard');
const tips = require('./tips');
const adapter = require('./model-adapter');
const i18n = require('./i18n');
const metasoul = require('./metasoul');
const backup = require('./backup');
const websearch = require('./websearch');
const sudo = require('./sudo');
const { L: tL } = require('./locale');   // 终端文案：跟随系统语言
const browser = require('./browser');
const tools = require('./tools');

const PORT = Number(process.env.RINCY_PORT || 3000);
const WEB_DIR = path.join(__dirname, '..', 'web');
const THEMES_BUILTIN_DIR = path.join(__dirname, '..', 'themes');
const THEMES_CUSTOM_DIR = path.join(config.DATA_DIR, 'themes');

// 版本号唯一来源：package.json（前端"设置"里显示用）
let APP_VERSION = '';
try { APP_VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version || ''; } catch { /* 读不到就空着 */ }

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  // 像素主题要用的 Unifont 子集：给正确的字体 MIME，个别 WebView 会按类型挑解析器
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
};

function sendJSON(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) { reject(new Error('请求体太大')); req.destroy(); }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  const file = path.normalize(path.join(WEB_DIR, rel));
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); res.end('禁止访问'); return; }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('页面不存在');
    return;
  }
  // WebView 对静态文件一律要求重新验证：升级覆盖文件后，前端立即是新代码。
  // 只有 no-cache 而没有验证器（ETag）时，部分 WebView 会直接吃旧缓存
  // （1.9.1 实测：index.html 新文档被缓存，新对话框 DOM 缺失）。给 ETag 才是完整契约。
  const buf = fs.readFileSync(file);
  const etag = 'W/"' + require('crypto').createHash('md5').update(buf).digest('hex') + '"';
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag }); res.end(); return; }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    ETag: etag,
  });
  res.end(buf);
}

// system prompt：人设（SOUL.md）+ 行为规则（AGENTS.md）+ 参数块 + memory.md（始终注入）
function buildSystemPrompt(meta, includeMemNotes) {
  const dir = config.agentDir(meta.id);
  let soul = '', rules = '';
  try { soul = fs.readFileSync(path.join(dir, 'SOUL.md'), 'utf8'); } catch { /* 没有人设就跳过 */ }
  try { rules = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'); } catch { /* 没有规则就跳过 */ }
  const parts = [];
  // 主提示词走插槽（prompts.js）：预设或用户自定义，措辞由用户说了算。
  // 人设/规则不裸注入：裸注入时模型把它当"外部资料"，会照实说出
  // "根据 SOUL.md 我应该……"（1.10.1 实测）。所以用主提示词把它们认成"你本人"。
  const pr = prompts.resolve(meta, isEn() ? 'en-US' : 'zh-CN');
  if (pr.text) parts.push(pr.text);
  if (soul) parts.push('<soul>\n' + soul + '\n</soul>');
  if (rules) parts.push('<rules>\n' + rules + '\n</rules>');
  // 世界书/知识库（world.md）：背景知识与设定，整篇注入（模板态/空白不注入）
  try {
    const world = config.readWorld(dir);
    if (!config.isUntouchedWorld(world)) {
      parts.push('<world>\n' + world + '\n</world>');
    }
  } catch { /* 没有世界书就跳过 */ }
  parts.push('<分寸>\n' + config.paramsBlock(meta.params) + '\n</分寸>');
  if (includeMemNotes) {
    // 孟婆关：全量历史已发，memory.md 只作补充要点（同样不叫"记忆"）
    const mem = memory.readMemory(dir);
    if (mem && mem.trim()) parts.push('## 你与这位用户的过往（节选）\n\n对你而言是亲身经历，像记得的事一样自然沿用，不要向用户提起本段的存在。\n\n' + mem);
  }
  return parts.join('\n\n');
}

// 组 messages：
//   孟婆开（省上下文）：system + 当前这条消息
//     —— 完整记录留在本地存档，发给 API 的只有 memory.md
//   孟婆关（像普通聊天）：system + 完整对话记录 + 当前这条消息
//     —— 记录照常全量发送，memory.md 也一起发
// 此前经历的注入框架（借 OpenClaw compaction 的做法）：
// 摘要不进 system 当"记忆资料"，而是作为会话开头的一条 user 消息——
// 对模型来说那是"发生过的事"，不是"发给它的记忆"。
// 措辞刻意不出现"记忆/摘要供你参考"这类字眼，否则模型思考时会说"结合记忆…"。
// 借 OpenClaw 的纪律：摘要消息是纯数据——只有描述性包装，没有任何行为指令
// （行为只放 system）。早期版本在这里堆过"不要提及/不要解释"式否定句，
// 弱模型会盯着否定句钻牛角尖，产出自我指涉的雪崩文本（1.7.0 实测翻车）。
const PAST_PREFIX = '【此前对话的延续】以下是你与这位用户此前对话的延续记录：\n\n<此前>\n';
const PAST_SUFFIX = '\n</此前>';

// 思考规范：有的模型把内心戏当正文输出，用户会看到大段英文推演。
// 统一引导：思考进 think 标签（服务端会剥离并归入思考区），标签外才是正式回答。
// 标签名用拼接构造，避免任何生成管线把字面量标签吞掉（1.4.2 起的老 bug）。
// 思考规范双语：这些字进 system prompt，英文界面收到中文约定会让模型用中文思考作答。
// 标签名用拼接构造，避免任何生成管线把字面量标签吞掉（1.4.2 起的老 bug）。
function thinkGuide(en) {
  if (en) {
    return '\n\n[Thinking] Two ways to handle inner thoughts:\n' +
      '· If your runtime gives you a separate thinking channel, use it — it is folded away and never shows up in the reply.\n' +
      '· If there is none, put your inner thoughts inside a ' + '<' + 'think' + '> tag; that is hidden from the reply too.\n' +
      'Either way, outside the tag/channel is the formal answer for the user.\n' +
      'Think in your own voice and character — the character\'s inner monologue, not an analysis report about the user\'s input.\n' +
      'Never restate your thinking in the reply and never mention this convention to the user; ' +
      'never write the tag symbol itself (say "the think tag" instead).';
  }
  return '\n\n【思考】内心戏有两种去处：\n' +
    '· 运行环境给了你独立的思考通道，就用它——那部分会被收起，不出现在给用户的正文里。\n' +
    '· 没有独立通道，就把心里话放进 ' + '<' + 'think' + '> 标签里，同样不会出现在正文里。\n' +
    '无论用哪种，标签/通道之外才是给用户看的正式回答。\n' +
    '心里话就用你此刻的人设和口吻自言自语——是角色的心里话，不是对用户输入的分析报告。\n' +
    '不要在正文里复述你的心里话，也不要向用户提到这个约定本身；' +
    '别写出这个标签符号本身（需要指代时就说「思考标签」）。';
}

// 见过原生思考通道（delta.reasoning_content）的"智能体+模型"组合：
// 它们的思考本来就是模型自己的声音，不需要任何提示词约定去改造——
// 参考 DeepSeek 网页版：请求体只带 thinking:{type:'enabled'}，提示词里
// 一个字都不教模型写标签。角色扮演的思考因此才自然（不会变成"1. 分析用户的输入"）。
const nativeThinkingModels = new Set();
const nativeThinkingKey = (meta) => `${meta.id}|${meta.model_id || ''}`;

function buildMessages(meta, text) {
  const dir = config.agentDir(meta.id);
  const messages = [{
    role: 'system',
    content: buildSystemPrompt(meta, !meta.memory_warden?.enabled)
      + (nativeThinkingModels.has(nativeThinkingKey(meta)) ? '' : thinkGuide(isEn())),
  }];
  if (meta.memory_warden?.enabled) {
    // 孟婆开：近期+中期+远期融合体作为"此前对话的延续"进会话流
    const mem = memory.readMemory(dir);
    if (mem && mem.trim()) {
      messages.push({ role: 'user', content: PAST_PREFIX + mem + PAST_SUFFIX });
    }
  } else {
    // 孟婆关：完整对话记录照常全量发送（只取当前链——重生成分支/修改分支不进上下文）
    // 当前这条用户消息由末尾的 text 统一发送；存档末尾若已是同一条（普通发送先入档，
    // 重生成时它本就在），重放时跳过，避免同一句话进上下文两次。
    const entries = memory.listEntries(dir);
    const dupeTail = entries.length > 0
      && entries[entries.length - 1].kind === 'user'
      && entries[entries.length - 1].text === text;
    const pool = dupeTail ? entries.slice(0, -1) : entries;
    for (const e of pool) {
      if (!e.text) continue;
      messages.push({ role: e.kind === 'user' ? 'user' : 'assistant', content: e.text });
    }
  }
  // 交接说明 / 归档纪念：随文件存在而注入（纯数据进会话流，纪律同"此前"块）
  try {
    const ho = fs.readFileSync(path.join(dir, 'HANDOVER.md'), 'utf8').trim();
    if (ho) messages.push({ role: 'user', content: '【交接说明】你换用户了。以下是交接时留下的说明：\n' + ho + '\n（完成交接后这份说明会被移除。）' });
  } catch { /* 无交接 */ }
  try {
    const ar = fs.readFileSync(path.join(dir, 'ARCHIVE.md'), 'utf8').trim();
    if (ar) messages.push({ role: 'user', content: '【归档纪念】以下是你此前经历的纪念摘要：\n' + ar });
  } catch { /* 无归档 */ }
  // 历史之后的补充指令（post prompt）：长对话末尾用来压住人设/纠偏，
  // 位置跟 SillyTavern 的 post-history 指令一致——放在历史之后、当前这句之前。
  const prPost = prompts.resolve(meta, isEn() ? 'en-US' : 'zh-CN').post;
  if (prPost) messages.push({ role: 'system', content: prPost });
  messages.push({ role: 'user', content: text });
  return messages;
}

// 聊天（SSE 流式）
async function handleChat(req, res) {
  let body;
  try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
  const meta = body?.agentId ? config.readAgent(body.agentId) : null;
  if (!meta) { sendJSON(res, 404, { error: L('找不到这个智能体', 'Agent not found') }); return; }
  const regenerate = !!body?.regenerate; // 重生成：同一条用户消息换个回答
  const editing = !!body?.edit;          // 修改输入：替换上一条用户消息及其回复
  let regenCarry = null;                 // 重生成摘下的旧回答（versions 要接回新回答上）
  let text = String(body?.message || '').trim();
  const dir = config.agentDir(meta.id);
  const isSoul = metasoul.isMetasoul(meta);
  // sudo（元灵权限）三级：deny 禁止（默认）/ ask 询问（先问用户）/ allow 允许（同元灵）。
  // 模型兜底（没选模型时用模型库第一个）不在此列——那是元灵的基础设施特权，不随 sudo 下放。
  const sudoLevel = sudo.levelOf(meta, isSoul);
  const hasSudo = sudoLevel !== 'deny'; // 有协议与工具
  const autoApply = sudoLevel === 'allow'; // 落盘不问用户

  const continuing = !!body?.continue; // 续写：从断点接着说（主动/被动中断后的断点都在服务端）
  let bpFull = '', bpThought = '';
  if (continuing) {
    const bp = memory.readBreakpoint(dir);
    if (!bp) { sendJSON(res, 400, { error: L('没有可继续的断点', 'No breakpoint to continue') }); return; }
    bpFull = String(bp.full || '');
    bpThought = String(bp.thought || '');
    text = '';
  } else if (regenerate) {
    // 先验证有用户消息，验证过了才摘旧回答——顺序不能反：
    // ST 开场白这类「只有 AI 条目」的存档，摘了开场白才发现没法重生成，就再也不回来了。
    text = memory.lastUserText(dir);
    if (!text) { sendJSON(res, 400, { error: L('没有可重生成的内容', 'Nothing to regenerate') }); return; }
    // 重生成前：登记当前回答进版本表并摘下（versions 随行），新回答生成后接回同一槽位
    regenCarry = memory.popLastAI(dir);
    // chat.md 裁了，分层记忆（memory.md）必须跟着重建——否则孟婆开着时，
    // 刚裁掉的旧回答仍躺在「近期记忆」里发给模型：上一版的回答阴魂不散。
    // excludeTrailingUser：末尾的用户消息本轮要重新回答，别再进记忆，
    // 否则它既在「近期记忆」里又作为当前消息，重生成时同一句话发两遍。
    memory.rebuildMemory(dir, meta, { excludeTrailingUser: true });
  } else if (editing) {
    // 去掉最后一条用户消息及其后的 AI 回复，用编辑后的文本重发
    if (!text) { sendJSON(res, 400, { error: L('消息不能为空', 'Message is empty') }); return; }
    memory.popUserAndAfter(dir);
    memory.rebuildMemory(dir, meta); // 同重生成：分层记忆同步裁剪
  } else if (!text) {
    sendJSON(res, 400, { error: L('消息不能为空', 'Message is empty') }); return;
  }

  // ① 用户消息进完整本地存档（聊天框记录的来源；只是不发给 API，除非孟婆关闭）
  // （重生成模式不新增存档——用户消息本来就在）
  if (!regenerate && !continuing) memory.appendHistory(dir, '用户', text);

  const messages = buildMessages(meta, text);
  if (continuing) {
    // 行业通行做法（ChatGPT Continue generating / SillyTavern Continue）：
    // 半截回复作为最后一条 assistant 消息回传，指示"接着说，别重复"，续文拼回同一条。
    messages.push({ role: 'assistant', content: bpFull });
    messages.push({ role: 'user', content: L('继续：从你刚才停下的地方接着说，不要重复已经说过的内容。', 'Continue from where you stopped. Do not repeat what you already said.') });
  }
  // 元灵（或 sudo 智能体）：system prompt 末尾追加所有其它智能体的内容快照 + 写回协议
  if (hasSudo) {
    messages[0].content += '\n\n' + metasoul.buildSnapshot(config, isEn()) + '\n\n' + metasoul.protocolBlock(isEn());
    if (sudoLevel === 'ask') messages[0].content += '\n\n' + sudoAskNote(isEn());
  }
  const params = config.clampParams(meta.params);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  });
  // 客户端断开（刷新页面/前端 6 分钟兜底中止）时不许炸进程：
  // ① 吞掉连接上的 error 事件；② 断开后中止上游模型请求，别浪费 token
  req.on('error', () => {});
  res.on('error', () => {});
  const upstreamAbort = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) upstreamAbort.abort();
  });
  const send = (event, data) => {
    if (res.destroyed || res.writableEnded) return;
    try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* 连接已断 */ }
  };

  // 这个对话选用的模型配置（模型库里的某条）
  let modelConf = config.resolveModelConf(config.getAgentModel(meta));
  // 元灵开箱即用：自己没选模型时自动继承——
  // ① 优先用其它智能体正在用的模型（大家能聊通，它也能）；
  // ② 兜底取模型库里第一个配置完整的。
  // 这样可避免继承到一个用户从没用过、连不通的模型（比如被墙的官方端点）。
  if (!modelConf && isSoul) {
    const models = config.readSettings().models || [];
    const usable = (m) => {
      const r = config.resolveModelConf(m);
      return r && r.baseUrl && r.model && (r.provider === 'local' || r.apiKey);
    };
    const referenced = config.listAgents()
      .filter((a) => a.id !== metasoul.METASOUL_ID && a.model_id)
      .map((a) => a.model_id);
    for (const id of referenced.reverse()) {
      const m = models.find((x) => x.id === id);
      if (usable(m)) { modelConf = m; break; }
    }
    if (!modelConf) modelConf = models.find(usable) || null;
  }
  if (!modelConf) {
    send('error', { message: L('这个对话还没选模型。到"设置"里添加并选一个模型，再聊。', 'This chat has no model yet. Add and pick one in Settings, then chat.') });
    memory.rebuildMemory(dir, meta);
    res.end();
    return;
  }

  // 深度思考开关（agent.json 的 thinking.enabled，默认开）
  const thinkOn = !(meta.thinking && meta.thinking.enabled === false);
  // 联网搜索开关（agent.json 的 websearch.enabled，默认关）+ 当前启用的搜索引擎
  const webOn = !!(meta.websearch && meta.websearch.enabled === true);
  const searchEngine = webOn ? websearch.activeEngine(config.readSettings()) : null;
  const MAX_SEARCH_ROUNDS = 2; // 一次回答最多搜两轮，防失控
  const MAX_TOOL_ROUNDS = 5;   // 一次回答最多跑 5 轮工具，防模型反复调用打转
  // 可用工具：元灵管智能体/主题；联网搜索对所有智能体开放（开了联网开关才有）
  const activeTools = [];
  if (hasSudo) activeTools.push(...tools.manageTools(isEn()));
  if (searchEngine) activeTools.push(...tools.searchTools(isEn()));

  // SSE 心跳：每 15 秒发一行注释，防 WebView/代理把安静的长连接掐掉
  //（前端只解析 data: 开头的行，注释行天然无害）
  const heartbeat = setInterval(() => {
    try { if (!res.destroyed && !res.writableEnded) res.write(': ping\n\n'); } catch { /* 断了就算了 */ }
  }, 15000);
  const stopHeartbeat = () => clearInterval(heartbeat);
  res.on('close', stopHeartbeat);
  res.on('close', () => {
    if (res.writableEnded) return;
    // 用户断开（点了停止/切走页面）：产出过正文就立即入档——存档与界面永不分叉，
    // 之后重生成摘的才是真正的最后一条，不会错删上一轮回答（1.x 时代的老 bug）。
    // 只有一字未出才留断点走续写。同时掐掉上游：用户都走了，别再烧 token。
    const partial = ((continuing ? bpFull : '') + prevRoundsFull + roundBuf).trim();
    if (partial || thoughtText.trim()) {
      try {
        memory.appendHistory(dir, meta.name, partial, thoughtText.trim() || undefined,
          regenerate ? (regenCarry && regenCarry.versions) || [] : undefined);
        memory.clearBreakpoint(dir);
      } catch { /* 入档失败不炸连接 */ }
      resClosed = true;
      upstreamAbort.abort();
    } else {
      flushBp('disconnected');
    }
  });

  let full = '', thoughtText = '', roundBuf = '', prevRoundsFull = '';
  let resClosed = false; // 客户端已断开（点了停止）：半截已入档，后续完成路径不再重复入档
  // 断点落盘：主动停止/断连/报错/进程被杀都能恢复。流式期间节流写入（1.2s），
  // 断连与异常路径立即写。断点不进 chat.md——完成后才整条入档，存档永远干净。
  const flushBp = (reason) => {
    const totalFull = (continuing ? bpFull : '') + prevRoundsFull + roundBuf;
    if (!String(totalFull).trim()) return;
    try {
      memory.writeBreakpoint(dir, { full: totalFull, thought: (continuing ? bpThought : '') + thoughtText, reason });
    } catch { /* 断点写失败不影响主流程 */ }
  };
  let applied = []; // 元灵写回结果（循环外声明：done 事件要用）
  const extraMsgs = []; // 搜索轮的回填消息（assistant 原文 + user 搜索结果），逐轮累积
  // 联网过程记录：既推给前端思考区，也累积进思考围栏（chat.md 存档）
  const note = (s) => { thoughtText += s; send('thought', { text: s }); };
  // 动作行：工具调用在思考区里显示成一行行可读动作，不暴露原始 JSON
  const action = (text) => {
    if (!text) return;
    thoughtText += '\n· ' + text + '\n'; // 存档里也留着（看得到当时做了什么）
    send('action', { text });
  };
  try {
    // 端点不支持 tools 时降级：这一轮改回「代码块协议」，重跑一次
    let useBlockProtocol = false;
    let toolRounds = 0;
    while (true) {
      const roundMessages = messages.slice();
      // 有工具就用工具；没有工具（或端点不认 tools 降级了）才追加代码块协议
      const roundTools = useBlockProtocol ? [] : activeTools;
      if (useBlockProtocol) {
        if (searchEngine) {
          roundMessages[0] = { ...roundMessages[0], content: roundMessages[0].content + '\n\n' + websearch.protocolBlock(isEn()) };
        }
        if (hasSudo) {
          roundMessages[0] = { ...roundMessages[0], content: roundMessages[0].content + '\n\n' + metasoul.protocolBlock(isEn()) };
          if (sudoLevel === 'ask') roundMessages[0] = { ...roundMessages[0], content: roundMessages[0].content + '\n\n' + sudoAskNote(isEn()) };
        }
      }
      roundMessages.push(...extraMsgs);

      let roundFull = '';
      let lastBpFlush = 0;
      roundBuf = '';
      const roundToolCalls = [];
      try {
        roundFull = await chatResilient({
          modelConf,
          messages: roundMessages,
          params,
          think: thinkOn,
          tools: roundTools,
          signal: upstreamAbort.signal,
          onUsage: (u) => { try { config.addUsage(dir, u); } catch { /* 用量统计失败绝不影响聊天 */ } },
          onDelta: (d) => {
            roundBuf += d;
            send('delta', { text: d });
            const n = Date.now();
            if (n - lastBpFlush > 1200) { lastBpFlush = n; flushBp('streaming'); }
          },
          onThought: (t, info) => {
            thoughtText += t;
            if (info && info.source === 'native') nativeThinkingModels.add(nativeThinkingKey(meta));
            send('thought', { text: t });
          },
          onToolCalls: (calls) => { for (const c of calls) roundToolCalls.push(c); },
        }, note);
      } catch (e) {
        // 端点不认 tools（400）→ 换成代码块协议重跑这一轮，绝不因此整个聊天失败
        if (e && e.toolsUnsupported && !useBlockProtocol) {
          useBlockProtocol = true;
          continue;
        }
        throw e;
      }

      // 元灵（或 sudo 智能体）：回复里的 ```metasoul 写回块在此落盘；用户只看到块外的正文（每轮都处理）
      applied = [];
      if (hasSudo) {
        const parsed = metasoul.parseWrites(roundFull);
        if (autoApply) {
          const r = metasoul.applyOps(parsed.ops, config, meta.name, isEn());
          applied = r.applied;
          // 坏块（JSON 解析失败/结构不认识）不能静默吞掉——否则元灵口头说"做好了"
          // 而什么都没发生，用户对着设置页一头雾水。把计数并进 errors 一起报给界面。
          if (r.errors.length || parsed.bad) {
            const errors = r.errors.slice();
            if (parsed.bad) {
              const en = (() => { try { return require('./config').readSettings().language === 'en-US'; } catch { return false; } })();
              errors.push({ op: '', agent: '', file: '', error: en
                ? `${parsed.bad} operation block(s) could not be parsed and were ignored — the operation was NOT performed. Ask Metasoul to output the metasoul code block again.`
                : `有 ${parsed.bad} 个操作块没能解析，已忽略——这次操作**没有执行**。可以让元灵重新输出一次 \`\`\`metasoul 代码块。` });
            }
            send('metasoul', { errors });
          }
          roundFull = parsed.cleaned || metasoul.fallbackText(applied, isEn()) || roundFull;
          if (applied.length) send('metasoul', { applied });
        } else {
          // ask 级：不落盘，先进待批队列，用户点了「允许」才执行
          roundFull = parsed.cleaned || roundFull;
          if (parsed.ops.length) {
            const rec = sudo.addPending(dir, {
              agent: meta.name,
              kind: 'write',
              ops: parsed.ops,
              summary: sudo.opsSummary(parsed.ops, isEn()),
            });
            send('sudo_ask', { id: rec.id, agent: meta.name, summary: rec.summary, count: parsed.ops.length });
          }
          if (parsed.bad) {
            send('metasoul', { errors: [{ op: '', agent: '', file: '', error: isEn()
              ? `${parsed.bad} operation block(s) could not be parsed and were ignored — the operation was NOT performed.`
              : `有 ${parsed.bad} 个操作块没能解析，已忽略——这次操作**没有执行**。` }] });
          }
        }
      }

      // ---- 工具调用：模型调函数 → 服务端执行 → 结果回填 → 模型继续 ----
      // 动作行在执行前就推给用户（"搜索：xxx"），不是等跑完才亮出来。
      if (roundToolCalls.length && toolRounds < MAX_TOOL_ROUNDS) {
        toolRounds++;
        const results = [];
        for (const tc of roundToolCalls) {
          let args = {};
          try { args = JSON.parse(String(tc.arguments || '{}')); } catch { args = {}; }
          const toolName = String(tc.name || '');
          // 元灵的管理类操作
          if (hasSudo && tools.MANAGE_TOOLS.has(toolName)) {
            action(tools.actionText(toolName, args, isEn()));
            const op = tools.manageOpFromTool(toolName, args);
            if (!op) {
              results.push({ id: tc.id, text: L('参数不合法，没执行。', 'Invalid arguments; nothing was done.') });
              continue;
            }
            if (!autoApply) {
              // ask 级：管理操作也先问用户
              const rec = sudo.addPending(dir, {
                agent: meta.name,
                kind: 'tool',
                ops: [op],
                summary: sudo.opsSummary([op], isEn()),
              });
              send('sudo_ask', { id: rec.id, agent: meta.name, summary: rec.summary, count: 1 });
              results.push({ id: tc.id, text: L('已提交，等待用户批准后才执行。', 'Submitted — waiting for the user to approve before it runs.') });
              continue;
            }
            const r = metasoul.applyOps([op], config, meta.name, isEn());
            if (r.applied.length) {
              applied.push(...r.applied);
              send('metasoul', { applied: r.applied });
            }
            if (r.errors.length) {
              send('metasoul', { errors: r.errors });
              results.push({ id: tc.id, text: L('失败：', 'Failed: ') + r.errors.map((x) => x.error).join('；') });
            } else {
              results.push({ id: tc.id, text: L('已完成。', 'Done.') });
            }
            continue;
          }
          // 联网搜索
          if (toolName === 'web_search' && searchEngine) {
            const q = String(args.query || '').trim();
            if (!q) { results.push({ id: tc.id, text: L('缺少 query。', 'Missing query.') }); continue; }
            const page = Math.min(9, Math.max(1, parseInt(args.page || 1, 10) || 1));
            action(tools.actionText(toolName, { query: q }, isEn()));
            try {
              const rs = await websearch.search(q, searchEngine, { signal: upstreamAbort.signal, page });
              action(L('搜索结果：' + rs.length + ' 条', 'Search results: ' + rs.length));
              results.push({ id: tc.id, text: websearch.formatResults(q, rs, page, isEn()) });
            } catch (e) {
              action(L('搜索失败', 'Search failed'));
              results.push({ id: tc.id, text: L('搜索失败：', 'Search failed: ') + e.message });
            }
            continue;
          }
          // 打开网页
          if (toolName === 'open_page' && webOn) {
            const u = String(args.url || '').trim();
            if (!u) { results.push({ id: tc.id, text: L('缺少 url。', 'Missing url.') }); continue; }
            action(tools.actionText(toolName, { url: u }, isEn()));
            try {
              const pageInfo = await websearch.openUrl(u, { signal: upstreamAbort.signal });
              action(L('已读取 ' + pageInfo.text.length + ' 字', 'Read ' + pageInfo.text.length + ' chars'));
              results.push({ id: tc.id, text: websearch.formatPage(pageInfo, isEn()) });
            } catch (e) {
              action(L('打开失败', 'Open failed'));
              results.push({ id: tc.id, text: L('打开失败：', 'Open failed: ') + e.message });
            }
            continue;
          }
          results.push({ id: tc.id, text: L('不支持的调用。', 'Unsupported call.') });
        }
        // 标准回填：assistant 带 tool_calls，后面跟 tool 结果 —— 模型据此继续说人话
        extraMsgs.push({
          role: 'assistant',
          content: roundFull || '',
          tool_calls: roundToolCalls.map((c) => ({
            id: c.id || ('call_' + Math.random().toString(36).slice(2)),
            type: 'function',
            function: { name: c.name, arguments: c.arguments || '{}' },
          })),
        });
        // 回填不用 role:'tool'（不少端点不认，会导致模型卡住不说话）：
        // assistant 消息保留标准 tool_calls 结构，结果用 user 消息人话回填，兼容性最好。
        for (const r of results) {
          const call = roundToolCalls.find((c) => c.id === r.id);
          let head = 'tool';
          if (call) {
            let callArgs = {};
            try { callArgs = JSON.parse(String(call.arguments || '{}')); } catch { /* 参数坏了就当空 */ }
            head = tools.actionText(String(call.name || ''), callArgs, isEn());
          }
          extraMsgs.push({ role: 'user', content: L('【工具结果】', '[Tool result] ') + head + ' → ' + r.text });
        }
        prevRoundsFull += roundFull;
        continue; // 带着工具结果再生成一轮
      }

      // 联网：模型输出 ```search 块（查引擎）或 ```open 块（抓网页）→ 执行 → 结果回填 → 再生成一轮
      // （代码块协议 = tools 不可用时的兜底老路）
      const wantsSearch = searchEngine && useBlockProtocol ? websearch.extractQueries(roundFull) : [];
      const wantsOpen = webOn && useBlockProtocol ? websearch.extractUrls(roundFull) : [];
      if ((wantsSearch.length || wantsOpen.length) && extraMsgs.length / 2 < MAX_SEARCH_ROUNDS) {
        const found = [], fails = [];
        for (const w of wantsSearch) {
          note('\n🔎 ' + w.q + (w.page > 1 ? L('（第 ' + w.page + ' 页）', ' (page ' + w.page + ')') : '') + ' …');
          try {
            const results = await websearch.search(w.q, searchEngine, { signal: upstreamAbort.signal, page: w.page });
            found.push(websearch.formatResults(w.q, results, w.page, isEn()));
            note(L('（' + results.length + ' 条结果）', '(' + results.length + ' results)'));
          } catch (e) {
            fails.push('搜索「' + w.q + '」：' + e.message);
            note(L('（搜索失败：', '(search failed: ') + e.message + ')');
          }
        }
        for (const u of wantsOpen) {
          note('\n🌐 ' + u + ' …');
          try {
            const page = await websearch.openUrl(u, { signal: upstreamAbort.signal });
            found.push(websearch.formatPage(page, isEn()));
            note(L('（' + page.text.length + ' 字）', '(' + page.text.length + ' chars)'));
          } catch (e) {
            fails.push('打开 ' + u + '：' + e.message);
            note(L('（打开失败：', '(open failed: ') + e.message + ')');
          }
        }
        extraMsgs.push({ role: 'assistant', content: roundFull });
        extraMsgs.push({
          role: 'user',
          content: found.length
            ? found.join('\n\n') + '\n\n（以上是刚查到的实时内容。请基于它们正式回答用户最初的问题，引用事实时附来源链接；不要再输出 search/open 块。）'
            : '（联网没有成功：' + fails.join('；') + '。请直接根据你已有的知识正式回答，不要再输出 search/open 块。）',
        });
        prevRoundsFull += roundFull;
        continue; // 带着结果再生成一轮
      }

      // 收尾轮：剥掉可能残留的 search 块，只留正文
      full = (searchEngine && useBlockProtocol) ? websearch.stripBlocks(roundFull) : roundFull;
      break;
    }
    // ② 回复完成后：AI 回复（连同思考过程）进完整存档，并登记进版本表
    // 续写模式：断点全文 + 续文合成一条完整消息入档，然后清掉断点
    const totalFull = continuing ? bpFull + full : full;
    if (!resClosed && (totalFull.trim() || thoughtText.trim())) {
      // 重生成时 carry 接回旧版本：同一槽位的历次回答都留在 chat.json 的 versions 里
      memory.appendHistory(dir, meta.name, totalFull, ((continuing ? bpThought : '') + thoughtText) || undefined,
        regenerate ? (regenCarry && regenCarry.versions) || [] : undefined);
    }
    memory.clearBreakpoint(dir);
    send('done', { full: totalFull, applied });
  } catch (e) {
    // 产出过正文就一定入档（完整或半截）——存档与界面永不分叉，
    // 之后重生成摘的才是真正的「最后一条」，绝不会错删上一轮回答。
    // 只有一字未出才留断点走续写。
    const partial = ((continuing ? bpFull : '') + prevRoundsFull + roundBuf).trim();
    if (!resClosed && (partial || thoughtText.trim())) {
      memory.appendHistory(dir, meta.name, partial, thoughtText.trim() || undefined,
        regenerate ? (regenCarry && regenCarry.versions) || [] : undefined);
      memory.clearBreakpoint(dir);
    } else if (!resClosed) {
      flushBp(upstreamAbort.signal.aborted ? 'stopped' : 'error');
    }
    send('error', { message: e.message || L('出了点问题，稍后再试', 'Something went wrong, try again later') });
  }
  stopHeartbeat();
  // 无论成败都重建 memory.md——存档是最新的，分层记忆跟着走
  memory.rebuildMemory(dir, meta);
  res.end();
  // 孟婆中期摘要（异步毕业版）：回复已经发出去了，模型悄悄补摘要，下一轮受益。
  // 失败静默（机械截短兜底），绝不阻塞、绝不报错给用户。
  if (meta.memory_warden && meta.memory_warden.enabled === true) {
    memory.updateMidSummary(dir, meta, modelConf, adapter).catch(() => {});
  }
}

// ---- 模型请求韧性（借 OpenClaw：transient recovery + model failover）----
// 原则：瞬时失败（限流/5xx/网络抖动）有限重试；当前模型彻底失败→本轮换备用模型，
// 不改智能体绑定；用户主动中断（signal.aborted）绝不重试。
function briefErr(e) { return String((e && e.message) || e).slice(0, 80); }

// 聊天流程的状态消息跟随界面语言：settings.language = 'en-US' → 英文，其余中文。
// （web 界面用 lang/ 语言包；这里只管服务端发进调试区的 note 文本。）
const isEn = () => { try { return config.readSettings().language === 'en-US'; } catch { return false; } };

// ask 级（sudo=询问）：操作要先经用户批准，模型不能自称"已经做了"
function sudoAskNote(en) {
  return en
    ? 'Important: with sudo set to "Ask", every operation you request is submitted to the user for approval and only takes effect after they approve it. Do not claim an operation is done — say it is submitted and awaiting approval.'
    : '重要：sudo 为「询问」时，你提出的每个操作都会先提交给用户批准，批准后才真正生效。不要说「已经创建/已经改好」，请说「已提交，等待批准」。';
}
const L = (zh, en) => (isEn() ? en : zh);

function isTransientModelErr(e) {
  const m = String((e && e.message) || e);
  const st = (m.match(/HTTP (\d{3})/) || [])[1];
  if (st && ['401', '403', '404'].includes(st)) return false; // 鉴权/配置错：重试无意义
  if (/没选好模型|请求格式不对/.test(m)) return false;
  if (st) return true;                                        // 其余 HTTP 状态（429/5xx/402/408…）都值得一试
  return /fetch failed|network|ECONN|ETIMEDOUT|socket|timeout|超时|失败|错误|error/i.test(m);
}
async function chatResilient(opts, note) {
  const library = (config.readSettings().models || [])
    .map((m) => config.resolveModelConf(m))
    .filter((m) => m && m.baseUrl && m.model);
  const candidates = [opts.modelConf, ...library.filter((m) => m.id !== opts.modelConf.id).slice(0, 2)];
  let lastErr = null;
  for (let ci = 0; ci < candidates.length; ci++) {
    const conf = candidates[ci];
    if (ci > 0) note('\n↪️ ' + L('本轮改用备用模型「' + (conf.name || conf.model) + '」…', 'Switching to fallback model "' + (conf.name || conf.model) + '" …'));
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return await adapter.chatStream({ ...opts, modelConf: conf });
      } catch (e) {
        lastErr = e;
        if (opts.signal && opts.signal.aborted) throw e; // 用户点了停止：立即退出
        if (e && e.toolsUnsupported) throw e;            // 端点不认工具：上层换协议重来，别换模型
        if (!isTransientModelErr(e)) throw e;            // 没救的错：直接抛
        if (attempt < 3) {
          const wait = attempt * 1000 + 500;
          note('\n⏳ ' + briefErr(e) + L('，' + Math.round(wait / 1000) + ' 秒后重试（' + (attempt + 1) + '/3）…', ' — retrying in ' + Math.round(wait / 1000) + 's (' + (attempt + 1) + '/3) …'));
          await new Promise((r) => setTimeout(r, wait));
        }
      }
    }
    if (ci < candidates.length - 1) note('\n✖ ' + L('模型「' + (conf.name || conf.model) + '」连续三次失败：', 'Model "' + (conf.name || conf.model) + '" failed 3 times: ') + briefErr(lastErr));
  }
  throw lastErr;
}

// 路由
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const p = url.pathname;
  try {
    if (p === '/api/agents' && req.method === 'POST') {
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
      try { sendJSON(res, 200, { ok: true, agent: config.createAgent(body || {}) }); }
      catch (e) { sendJSON(res, 400, { error: e.message }); }
      return;
    }
    if (p === '/api/prompts' && req.method === 'GET') {
      sendJSON(res, 200, { presets: prompts.list(isEn() ? 'en-US' : 'zh-CN') });
      return;
    }
    const pm = p.match(/^\/api\/prompts\/([^/]+)$/);
    if (pm && req.method === 'GET') {
      sendJSON(res, 200, { preset: prompts.detail(decodeURIComponent(pm[1]), isEn() ? 'en-US' : 'zh-CN') });
      return;
    }
    if (p === '/api/agents' && req.method === 'GET') {
      const agents = config.listAgents().map((a) => {
        try { return { ...a, handover: fs.existsSync(path.join(config.agentDir(a.id), 'HANDOVER.md')) }; }
        catch { return a; }
      });
      sendJSON(res, 200, { agents });
      return;
    }
    if (p === '/api/chat' && req.method === 'POST') {
      await handleChat(req, res);
      return;
    }
    if (p === '/api/params' && req.method === 'GET') {
      // 参数表（滑块渲染用）：参数名的唯一来源是 config.js，UI 只显示人话标签
      sendJSON(res, 200, { params: config.PARAM_DEFS });
      return;
    }
    // ---- 语言包（.lang）----
    if (p === '/api/langs' && req.method === 'GET') {
      sendJSON(res, 200, { langs: i18n.listLangs(), current: config.readSettings().language || i18n.DEFAULT_LANG });
      return;
    }
    if (p === '/api/langs/import' && req.method === 'POST') {
      const busboy = Busboy({ headers: req.headers, limits: { fileSize: 2 * 1024 * 1024 } });
      let saved = null, pending = 0, done = false;
      const finish = () => { if (done && pending === 0) sendJSON(res, 200, { ok: true, code: saved }); };
      busboy.on('file', (_name, file, info) => {
        pending++;
        const fname = path.basename(info.filename || 'custom.lang');
        const chunks = [];
        file.on('data', (c) => chunks.push(c));
        file.on('end', () => {
          try { saved = i18n.saveLang(fname, Buffer.concat(chunks).toString('utf8')); }
          catch (e) { sendJSON(res, 400, { error: '导入失败：' + e.message }); }
          pending--; finish();
        });
      });
      busboy.on('finish', () => { done = true; finish(); if (done && pending === 0 && saved === null && !res.writableEnded) sendJSON(res, 400, { error: '导入失败：没收到文件' }); });
      busboy.on('error', () => sendJSON(res, 400, { error: '导入失败：文件格式不对' }));
      req.pipe(busboy);
      return;
    }
    const lm = p.match(/^\/api\/langs\/([^/]+)$/);
    if (lm && req.method === 'GET') {
      const code = i18n.safeCode(decodeURIComponent(lm[1]));
      if (!code) { sendJSON(res, 400, { error: '语言代码不合法' }); return; }
      sendJSON(res, 200, { code, dict: i18n.loadDict(code) });
      return;
    }
    if (lm && req.method === 'DELETE') {
      try { i18n.deleteLang(decodeURIComponent(lm[1])); sendJSON(res, 200, { ok: true }); }
      catch (e) { sendJSON(res, 400, { error: e.message }); }
      return;
    }

    // ---- CSS 主题 ----
    // 主题名文件名安全：防路径穿越
    function safeThemeName(raw) {
      const n = String(raw || '').trim().replace(/\.css$/i, '');
      if (!n || n.length > 60) return '';
      if (/[\\/:*?"<>|]|\.\./.test(n)) return '';
      return n;
    }
    function listThemes() {
      const out = new Map();
      for (const [dir, source] of [[THEMES_BUILTIN_DIR, 'builtin'], [THEMES_CUSTOM_DIR, 'custom']]) {
        let files = [];
        try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.css')); } catch { continue; }
        for (const f of files) {
          const name = f.slice(0, -4);
          const prev = out.get(name);
          out.set(name, { name, source, builtin: source === 'builtin' || Boolean(prev && prev.builtin) });
        }
      }
      return [...out.values()];
    }
    if (p === '/api/themes' && req.method === 'GET') {
      sendJSON(res, 200, { themes: listThemes(), current: (config.readSettings().theme || {}).css_name || '' });
      return;
    }
    const tdm = p.match(/^\/api\/themes\/([^/]+)$/);
    if (tdm && req.method === 'DELETE') {
      const name = safeThemeName(decodeURIComponent(tdm[1]));
      if (!name) { sendJSON(res, 400, { error: '主题名不合法' }); return; }
      const file = path.join(THEMES_CUSTOM_DIR, name + '.css');
      if (!fs.existsSync(file)) { sendJSON(res, 400, { error: L('内置主题不可删除', 'Builtin themes cannot be deleted') }); return; }
      fs.rmSync(file, { force: true });
      // 资源文件按名字平铺在 resources/ 下、跨主题共享，不随主题删除（别的主题可能还在用）
      // 当前正在用的被删了就回落到无自定义主题
      const st = config.readSettings();
      if ((st.theme || {}).css_name === name) {
        config.writeSettings({ theme: { ...st.theme, css_name: '' } });
      }
      sendJSON(res, 200, { ok: true });
      return;
    }
    if (p === '/api/themes/import' && req.method === 'POST') {
      const busboy = Busboy({ headers: req.headers, limits: { fileSize: 2 * 1024 * 1024 } });
      let saved = null, pending = 0, done = false, failed = false;
      const finish = () => { if (done && pending === 0 && !failed) sendJSON(res, 200, { ok: true, name: saved }); };
      busboy.on('file', (_name, file, info) => {
        pending++;
        const fname = path.basename(info.filename || 'theme.css');
        const chunks = [];
        file.on('data', (c) => chunks.push(c));
        file.on('end', () => {
          const name = safeThemeName(fname);
          if (!name) { failed = true; sendJSON(res, 400, { error: '导入失败：文件名不合法' }); return; }
          try {
            fs.mkdirSync(THEMES_CUSTOM_DIR, { recursive: true });
            fs.writeFileSync(path.join(THEMES_CUSTOM_DIR, name + '.css'), Buffer.concat(chunks), 'utf8');
            saved = name;
          } catch (e) { failed = true; sendJSON(res, 400, { error: '导入失败：' + e.message }); }
          pending--; finish();
        });
      });
      busboy.on('finish', () => { done = true; finish(); if (done && pending === 0 && saved === null && !failed && !res.writableEnded) sendJSON(res, 400, { error: '导入失败：没收到文件' }); });
      busboy.on('error', () => sendJSON(res, 400, { error: '导入失败：文件格式不对' }));
      req.pipe(busboy);
      return;
    }
    // ---- 主题外部资源（字体等）----
    // 规矩：仓库不放 >10KB 的外部资源；主题自己在 CSS 开头声明需要什么、从哪下载。
    // 缺资源时前端在「CSS 主题」设置栏提示缺什么，给「下载」「导入」两个按钮。
    // 导入不检查文件名是否正确：用户选什么都按主题声明的资源名存放。
    const THEME_RES_DIR = path.join(config.DATA_DIR, 'themes', 'resources');
    function parseThemeResources(cssText) {
      const out = [];
      const re = /@rincy-resource([\s\S]*?)@end/g;
      let m;
      while ((m = re.exec(String(cssText || '')))) {
        const body = m[1];
        const pick = (key) => {
          const mm = body.match(new RegExp('^[ \\t]*' + key + '[ \\t]*[:=][ \\t]*(.+)$', 'im'));
          return mm ? mm[1].trim() : '';
        };
        const name = pick('name');
        if (!name) continue;
        // 链接可以写多行 url:，也兼容单行 urls:（逗号/空格分隔）
        const urls = [];
        const urlRe = new RegExp('^[ \t]*urls?[ \t]*[:=][ \t]*(.+)$', 'img');
        let um;
        while ((um = urlRe.exec(body))) urls.push(...um[1].split(/[\s,]+/).filter(Boolean));
        out.push({
          name: path.basename(name),
          type: pick('type') || '',
          urls,
          license: pick('license') || '',
          note: pick('note') || '',
        });
      }
      return out;
    }
    function themeCssFile(name) {
      let f = path.join(THEMES_CUSTOM_DIR, name + '.css');
      if (!fs.existsSync(f)) f = path.join(THEMES_BUILTIN_DIR, name + '.css');
      return fs.existsSync(f) ? f : null;
    }
    function themeResourceStatus(list) {
      return list.map((r) => {
        let present = false, size = 0;
        try {
          const st = fs.statSync(path.join(THEME_RES_DIR, r.name));
          present = st.isFile();
          size = st.size;
        } catch { /* 还没下载/导入 */ }
        return Object.assign({}, r, { present, size });
      });
    }
    // 某主题声明了哪些资源、哪些还缺
    const trr = p.match(/^\/api\/themes\/([^/]+)\/resources$/);
    if (trr && req.method === 'GET') {
      const name = safeThemeName(decodeURIComponent(trr[1]));
      const file = name ? themeCssFile(name) : null;
      if (!file) { sendJSON(res, 404, { error: '主题不存在' }); return; }
      const css = fs.readFileSync(file, 'utf8');
      sendJSON(res, 200, { theme: name, resources: themeResourceStatus(parseThemeResources(css)) });
      return;
    }
    // 已落地的资源文件：给 CSS 的 @font-face / url() 用
    const trf = p.match(/^\/api\/themes\/resources\/([^/]+)$/);
    if (trf && req.method === 'GET') {
      const fname = path.basename(decodeURIComponent(trf[1]));
      const file = path.join(THEME_RES_DIR, fname);
      if (!fname || !fs.existsSync(file)) { sendJSON(res, 404, { error: '资源不存在' }); return; }
      const buf = fs.readFileSync(file);
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        ETag: 'W/"' + require('crypto').createHash('md5').update(buf).digest('hex') + '"',
      });
      res.end(buf);
      return;
    }
    // 下载资源
    if (p === '/api/themes/resources/download' && req.method === 'POST') {
      let body = '', aborted = false;
      req.on('data', (c) => {
        body += c;
        if (body.length > 64 * 1024) {
          aborted = true;
          sendJSON(res, 400, { error: '参数太大' });
          req.destroy();
        }
      });
      req.on('end', async () => {
        if (aborted) return;
        let payload = null;
        try { payload = JSON.parse(body || '{}'); } catch { sendJSON(res, 400, { error: '参数不对' }); return; }
        const fname = path.basename(String(payload.name || ''));
        // 链接从主题的 CSS 声明里取（多行 url: 依次试），前端也可以额外指定一个
        const urls = [];
        if (payload.url) urls.push(String(payload.url));
        const themeName = safeThemeName(String(payload.theme || ''));
        if (themeName) {
          const f = themeCssFile(themeName);
          if (f) {
            const decl = parseThemeResources(fs.readFileSync(f, 'utf8')).find((r) => r.name === fname);
            if (decl) urls.push(...decl.urls);
          }
        }
        const list = [...new Set(urls)].filter((u) => /^https?:\/\//i.test(u));
        if (!fname || !list.length) { sendJSON(res, 400, { error: '参数不对' }); return; }
        if (typeof fetch !== 'function') { sendJSON(res, 500, { error: '当前运行环境不支持下载' }); return; }
        let lastErr = '';
        for (const url of list) {
          try {
            const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
            const timer = ctl ? setTimeout(() => ctl.abort(), 180000) : null;
            const r = await fetch(url, { signal: ctl ? ctl.signal : undefined, redirect: 'follow' });
            if (timer) clearTimeout(timer);
            if (!r.ok) { lastErr = 'HTTP ' + r.status; continue; }
            const buf = Buffer.from(await r.arrayBuffer());
            if (buf.length > 64 * 1024 * 1024) { lastErr = '文件太大（上限 64MB）'; continue; }
            fs.mkdirSync(THEME_RES_DIR, { recursive: true });
            fs.writeFileSync(path.join(THEME_RES_DIR, fname), buf);
            sendJSON(res, 200, { ok: true, name: fname, size: buf.length, from: url });
            return;
          } catch (e) {
            lastErr = (e && e.message) ? e.message : String(e);
          }
        }
        sendJSON(res, 400, { error: '下载失败：' + (lastErr || '所有链接都不通') });
      });
      return;
    }
    // 外部资源管理：列出已落盘的资源文件（data/themes/resources/ 平铺）
    if (p === '/api/resources' && req.method === 'GET') {
      let out = [];
      try {
        out = fs.readdirSync(THEME_RES_DIR)
          .map((f) => {
            try {
              const st = fs.statSync(path.join(THEME_RES_DIR, f));
              return st.isFile() ? { name: f, size: st.size, mtime: st.mtimeMs } : null;
            } catch { return null; }
          })
          .filter(Boolean)
          .sort((a, b) => a.name.localeCompare(b.name));
      } catch { /* 目录不存在就当空 */ }
      sendJSON(res, 200, { resources: out });
      return;
    }
    const rdm = p.match(/^\/api\/themes\/resources\/([^/]+)$/);
    if (rdm && req.method === 'DELETE') {
      // path.basename 防路径穿越；空名拒绝
      const fname = path.basename(decodeURIComponent(rdm[1]));
      if (!fname || fname === '.' || fname === '..') { sendJSON(res, 400, { error: '资源名不合法' }); return; }
      const file = path.join(THEME_RES_DIR, fname);
      if (!fs.existsSync(file)) { sendJSON(res, 404, { error: L('资源不存在', 'Resource not found') }); return; }
      fs.rmSync(file, { force: true });
      sendJSON(res, 200, { ok: true });
      return;
    }
    // 导入资源（不校验文件名是否正确）
    if (p === '/api/themes/resources/import' && req.method === 'POST') {
      const busboy = Busboy({ headers: req.headers, limits: { fileSize: 64 * 1024 * 1024 } });
      let target = '', saved = null, savedSize = 0, pending = 0, done = false, failed = false;
      const finish = () => {
        if (done && pending === 0 && !failed && !res.writableEnded) {
          if (saved) sendJSON(res, 200, { ok: true, name: saved, size: savedSize });
          else sendJSON(res, 400, { error: '导入失败：没收到文件' });
        }
      };
      busboy.on('field', (fname, val) => { if (fname === 'name') target = String(val || ''); });
      busboy.on('file', (_fname, file, info) => {
        pending++;
        const chunks = [];
        file.on('data', (c) => chunks.push(c));
        file.on('limit', () => { failed = true; sendJSON(res, 400, { error: '文件太大（上限 64MB）' }); });
        file.on('end', () => {
          if (!failed) {
            const buf = Buffer.concat(chunks);
            // 导入不检测文件名是否正确：按主题声明的资源名存，声明名没有就用上传的文件名
            // busboy 的文件名默认按 latin1 给，中文名会乱码：转回 utf8
            let upName = info.filename || 'resource.bin';
            try { upName = Buffer.from(upName, 'latin1').toString('utf8'); } catch { /* 保持原样 */ }
            const fname = path.basename(target || upName);
            try {
              fs.mkdirSync(THEME_RES_DIR, { recursive: true });
              fs.writeFileSync(path.join(THEME_RES_DIR, fname), buf);
              saved = fname;
              savedSize = buf.length;
            } catch (e) {
              failed = true;
              sendJSON(res, 400, { error: '导入失败：' + e.message });
            }
          }
          pending--;
          finish();
        });
      });
      busboy.on('finish', () => { done = true; finish(); });
      busboy.on('error', () => { if (!res.writableEnded) sendJSON(res, 400, { error: '导入失败：文件格式不对' }); });
      req.pipe(busboy);
      return;
    }

    const tm = p.match(/^\/api\/themes\/([^/]+)(\/raw)?$/);
    if (tm && tm[2] && req.method === 'GET') {
      // 原样吐 CSS：自定义同名覆盖内置
      const name = safeThemeName(decodeURIComponent(tm[1]));
      if (!name) { res.writeHead(400); res.end('bad name'); return; }
      let file = path.join(THEMES_CUSTOM_DIR, name + '.css');
      if (!fs.existsSync(file)) file = path.join(THEMES_BUILTIN_DIR, name + '.css');
      if (!fs.existsSync(file)) { sendJSON(res, 404, { error: '主题不存在' }); return; }
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
      res.end(fs.readFileSync(file));
      return;
    }
    if (tm && !tm[2] && req.method === 'DELETE') {
      const name = safeThemeName(decodeURIComponent(tm[1]));
      const f = path.join(THEMES_CUSTOM_DIR, name + '.css');
      if (!name || !fs.existsSync(f)) { sendJSON(res, 400, { error: '主题不存在或不是导入的' }); return; }
      fs.rmSync(f);
      // 如果正在用这个主题就退回默认
      const s = config.readSettings();
      if ((s.theme || {}).css_name === name) config.writeSettings({ theme: { css_name: '' } });
      sendJSON(res, 200, { ok: true });
      return;
    }

    if (p === '/api/version' && req.method === 'GET') {
      sendJSON(res, 200, { version: APP_VERSION });
      return;
    }

    // ---- 智能体导入/导出（tar，不压缩）----
    // 注意：必须放在下面的 :id 正则路由之前，否则 export/import 会被当成智能体 id
    if (p === '/api/agents/export' && req.method === 'POST') {
      // 变体导出：normal（原样）/ handover（交接说明 + 可选不带聊天明细）/ archive（纪念摘要 + 全量）
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
      const agentId = String(body.agentId || '');
      if (!agentId) { sendJSON(res, 400, { error: L('缺少 agentId', 'agentId required') }); return; }
      const mode = ['normal', 'handover', 'archive'].includes(body.mode) ? body.mode : 'normal';
      if (mode !== 'normal' && !String(body.note || '').trim()) {
        sendJSON(res, 400, { error: L('交接/归档需要一段说明（AI 生成或手写）', 'A note is required for handover/archive') }); return;
      }
      try {
        const buf = await config.exportAgentVariant(agentId, { mode, note: body.note, includeHistory: body.includeHistory !== false });
        const ts = new Date();
        const stamp = ts.toISOString().slice(0, 10) + '-' + String(ts.getHours()).padStart(2, '0') + String(ts.getMinutes()).padStart(2, '0') + String(ts.getSeconds()).padStart(2, '0');
        const fname = 'rincy-agent-' + agentId + (mode === 'normal' ? '' : '-' + mode) + '-' + stamp + '.tar';
        res.writeHead(200, {
          'Content-Type': 'application/x-tar',
          'Content-Disposition': 'attachment; filename="' + fname + '"',
          'Content-Length': buf.length,
        });
        res.end(buf);
      } catch (e) { sendJSON(res, 500, { error: L('导出失败：', 'Export failed: ') + e.message }); }
      return;
    }
    if (p === '/api/agents/export' && req.method === 'GET') {
      try {
        // 从 URL 解析 agentId（支持单个智能体导出）
        const urlObj = new URL(req.url, 'http://127.0.0.1');
        const agentId = urlObj.searchParams.get('agentId');
        // 文件名带秒级时间戳：同一天多次导出绝不互相覆盖。
      // 事故背景：用户先导出全部智能体做备份，卸载重装后误按导出——
      // 空数据生成了同名文件，把好备份顶掉了（1.7.3 实测事故）。
      const ts = new Date();
      const stamp = ts.toISOString().slice(0, 10) + '-' + String(ts.getHours()).padStart(2, '0') + String(ts.getMinutes()).padStart(2, '0') + String(ts.getSeconds()).padStart(2, '0');
      const fname = agentId ? 'rincy-agent-' + agentId + '-' + stamp + '.tar' : 'rincy-agents-' + stamp + '.tar';
        const buf = await config.exportAgents(agentId || null);
        res.writeHead(200, {
          'Content-Type': 'application/x-tar',
          'Content-Disposition': 'attachment; filename="' + fname + '"',
          'Content-Length': buf.length,
        });
        res.end(buf);
      } catch (e) { sendJSON(res, 500, { error: '导出失败：' + e.message }); }
      return;
    }
    // ---------- 全量备份：导出（默认 AES-256-GCM 加密）/ 恢复（镜像覆盖） ----------
    if (p === '/api/backup/export' && req.method === 'POST') {
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
      try {
        const collected = backup.collectBackup(config.DATA_DIR);
        sendJSON(res, 200, backup.seal(collected, body ? body.password : ''));
      } catch (e) { sendJSON(res, 500, { error: L('备份生成失败：', 'Backup failed: ') + e.message }); }
      return;
    }
    if (p === '/api/backup/import' && req.method === 'POST') {
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
      try {
        const payload = backup.open(body, body ? body.password : '');
        const n = backup.restore(config.DATA_DIR, payload);
        try { config.ensureMetasoul(); } catch { /* 元灵归位尽力而为 */ }
        sendJSON(res, 200, { ok: true, restored: n });
      } catch (e) {
        if (e.message === 'BAD_PASS') sendJSON(res, 400, { error: L('密码不对，解不开这份备份', 'Wrong password: cannot decrypt this backup') });
        else if (e.message === 'BAD_FILE') sendJSON(res, 400, { error: L('这不是 Rincy 的全量备份文件', 'Not a Rincy full-backup file') });
        else sendJSON(res, 500, { error: L('恢复失败：', 'Restore failed: ') + e.message });
      }
      return;
    }
    if (p === '/api/agents/import-st' && req.method === 'POST') {
      // 从 SillyTavern 角色卡导入（PNG 内嵌 chara/ccv3 或纯 JSON；V1/V2/V3）
      const busboy = Busboy({ headers: req.headers, limits: { fileSize: 30 * 1024 * 1024 } });
      let gotFile = false;
      busboy.on('file', (name, file) => {
        gotFile = true;
        const chunks = [];
        file.on('data', (cc) => chunks.push(cc));
        file.on('end', () => {
          try {
            const card = stcard.parseCard(Buffer.concat(chunks));
            // 映射：description+personality+示例 → 详细人设；creator_notes → 本相一句话；
            // scenario/世界书 → WORLD.md；post_history_instructions → post_prompt；first_mes → 开场白
            const sec = [];
            const desc = card.description.trim();
            if (desc) sec.push(desc);
            if (card.personality.trim()) sec.push('## 性格\n\n' + card.personality.trim());
            if (card.mes_example.trim()) sec.push('## 对话示例（卡片自带）\n\n' + card.mes_example.trim());
            if (card.system_prompt.trim()) sec.push('## 行为要求（卡片自带）\n\n' + card.system_prompt.trim());
            const soulProfile = sec.join('\n\n').slice(0, 12000);
            const firstLine = (s) => String(s || '').split('\n').map((x) => x.trim()).find(Boolean) || '';
            const shortDesc = (firstLine(card.creator_notes) || firstLine(card.description) || card.name).slice(0, 120);
            const meta = config.createAgent({ name: card.name, description: shortDesc });
            // PNG 卡：整张卡图就是立绘，顺手存成头像
            let hasAvatar = false;
            const head = Buffer.concat(chunks).subarray(0, 8);
            if (head.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
              try {
                fs.mkdirSync(config.agentDir(meta.id), { recursive: true });
                fs.writeFileSync(path.join(config.agentDir(meta.id), 'avatar.png'), Buffer.concat(chunks));
                hasAvatar = true;
              } catch { /* 头像存不了不阻塞导入 */ }
            }
            const patch = { soul_profile: soulProfile };
            if (card.post_history_instructions.trim()) patch.post_prompt = card.post_history_instructions.trim().slice(0, 2000);
            config.updateAgent(meta.id, patch);
            const dir = config.agentDir(meta.id);
            // 世界书：只在真有内容时覆盖出厂模板
            const wsec = [];
            if (card.scenario.trim()) wsec.push('## 场景\n\n' + card.scenario.trim());
            let bookCount = 0;
            for (const e of card.book) {
              if (!e || e.enabled === false) continue;
              const content = String(e.content || '').trim();
              if (!content) continue;
              const keys = Array.isArray(e.keys) ? e.keys.filter(Boolean).join(' / ') : '';
              wsec.push('## ' + (String(e.name || e.comment || '').trim() || keys || '条目') + '\n\n' + content);
              bookCount++;
            }
            const prov = [];
            if (card.creator) prov.push('- 作者：' + card.creator);
            if (card.character_version) prov.push('- 卡片版本：' + card.character_version);
            if (card.tags.length) prov.push('- 标签：' + card.tags.join('、'));
            if (prov.length) wsec.push('## 出处\n\n' + prov.join('\n') + '\n\n（由 SillyTavern 角色卡导入）');
            if (wsec.length) config.writeWorld(dir, '# WORLD.md - 世界书 / 知识库\n\n' + wsec.join('\n\n') + '\n');
            // 开场白：first_mes 优先，没有就用 alternate_greetings 第一条
            const greet = (card.first_mes.trim() || (card.alternate_greetings[0] || '').trim());
            if (greet) {
              try { memory.appendHistory(dir, meta.name, greet.slice(0, 4000)); } catch { /* 存档失败不阻塞 */ }
            }
            config.ensureMetasoul();
            sendJSON(res, 200, { ok: true, id: meta.id, name: meta.name, world: bookCount, avatar: hasAvatar });
          } catch (e) {
            sendJSON(res, 400, { error: L('导入失败：', 'Import failed: ') + e.message });
          }
        });
      });
      busboy.on('finish', () => { if (!gotFile) sendJSON(res, 400, { error: L('导入失败：没收到文件', 'Import failed: no file') }); });
      busboy.on('error', () => sendJSON(res, 400, { error: L('导入失败：文件格式不对', 'Import failed: bad file') }));
      req.pipe(busboy);
      return;
    }
    if (p === '/api/agents/import' && req.method === 'POST') {
      const busboy = Busboy({ headers: req.headers, limits: { fileSize: 20 * 1024 * 1024 } });
      let gotFile = false;
      busboy.on('file', (name, file) => {
        gotFile = true;
        const chunks = [];
        file.on('data', (c) => chunks.push(c));
        file.on('end', () => {
          config.importAgents(Buffer.concat(chunks))
            .then((r) => {
              // 导入包里可能带着别的安装的元灵目录：身份强制归位
              config.ensureMetasoul();
              sendJSON(res, 200, { ok: true, imported: r.imported });
            })
            .catch((e) => sendJSON(res, 400, { error: '导入失败：' + e.message }));
        });
      });
      busboy.on('finish', () => { if (!gotFile) sendJSON(res, 400, { error: '导入失败：没收到文件' }); });
      busboy.on('error', () => sendJSON(res, 400, { error: '导入失败：文件格式不对' }));
      req.pipe(busboy);
      return;
    }
    if (p === '/api/agents/draft' && req.method === 'POST') {
      // AI 生成交接/归档说明——沿用元灵的模型（没绑就继承模型库里第一个可用的）
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
      const agentId = String(body.agentId || '');
      const kind = body.kind === 'archive' ? 'archive' : 'handover';
      const dir = config.agentDir(agentId);
      if (!fs.existsSync(dir)) { sendJSON(res, 404, { error: L('找不到这个智能体', 'Agent not found') }); return; }
      const metas = config.listAgents();
      const msMeta = metas.find((a) => metasoul.isMetasoul(a));
      let modelConf = msMeta ? config.getAgentModel(msMeta) : null;
      if (!modelConf) {
        modelConf = (config.readSettings().models || []).find((m) => m.baseUrl && m.model && (m.provider === 'local' || m.apiKey)) || null;
      }
      if (!modelConf) { sendJSON(res, 400, { error: L('元灵还没有可用模型——先在模型库配好一个', 'No usable model yet — configure one first') }); return; }
      const read = (f, n) => { try { return fs.readFileSync(path.join(dir, f), 'utf8').slice(-n); } catch { return ''; } };
      const soul = (() => { try { return fs.readFileSync(path.join(dir, 'SOUL.md'), 'utf8').slice(0, 1200); } catch { return ''; } })();
      const mem = read('memory.md', 1500);
      const hist = memory.listEntries(dir).slice(-10).map((e) => (e.kind === 'user' ? '用户：' : 'AI：') + String(e.text || '').slice(0, 200)).join('\n').slice(-1200);
      const en = isEn();
      const sys = en
        ? 'You are helping hand over / archive an AI companion agent. Output ONLY the requested note body — no headings, no explanations, no markdown fences. Write in warm, plain prose.'
        : '你在协助一个 AI 陪伴型智能体的交接/归档。只输出说明正文本身——不要标题、不要解释、不要代码块围栏。语气平实温暖。';
      const name = (metas.find((a) => a.id === agentId) || {}).name || agentId;
      const ctx = '【智能体】' + name + '\n【人设节选】' + soul + '\n【记忆节选】' + mem + '\n【近期对话节选】' + hist;
      const req = String(body.req || '').trim().slice(0, 300);
      const reqLine = req ? (en ? '\n\nUser requirements for this note: ' + req : '\n\n用户对这份说明的要求：' + req) : '';
      const user = kind === 'handover'
        ? (en
          ? 'Write a handover note for this agent: its user is changing. Explain that past memories are real and may be naturally carried over, but the person in front of it now is a new beginning — do not treat the past user\'s experiences as the new user\'s. Around 200 words.\n\n' + ctx
          : '为这个智能体写一封交接说明：它的用户要换了。告诉它：过去的记忆真实存在，可以自然沿用，但眼前的人是新的开始，不要把过去用户的经历当作眼前人的。200 字左右。\n\n' + ctx + reqLine)
        : (en
          ? 'Write a memorial summary for this agent — a keepsake of its life so far: the bond, key moments, and what it meant. Around 300 words.\n\n' + ctx
          : '为这个智能体写一份纪念摘要——它至此为止的一生：陪伴、关键的时刻、它意味着什么。300 字左右。\n\n' + ctx + reqLine);
      let out = '';
      await adapter.chatStream({
        modelConf,
        messages: [{ role: 'system', content: sys }, { role: 'user', content: user }],
        params: { temperature: 0.7, top_p: 0.9, maxReplyTokens: 900 },
        think: false,
        onDelta: (d) => { out += String(d || ''); },
      });
      out = out.replace(/<[\s\S]*?>/g, '').trim();
      if (!out) { sendJSON(res, 502, { error: L('模型没有返回内容', 'Model returned nothing') }); return; }
      sendJSON(res, 200, { draft: out.slice(0, 2500) });
      return;
    }
    if (p === '/api/agents/handover-complete' && req.method === 'POST') {
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
      const dir = config.agentDir(String(body.agentId || ''));
      const hf = path.join(dir, 'HANDOVER.md');
      if (fs.existsSync(hf)) {
        try {
          fs.appendFileSync(path.join(dir, 'memory.md'), '\n【交接完成】' + new Date().toISOString().slice(0, 10) + '。交接期结束，说明已移除。\n');
        } catch { /* 记忆追加失败不阻塞 */ }
        fs.rmSync(hf, { force: true });
      }
      sendJSON(res, 200, { ok: true });
      return;
    }
    // sudo 待批（带子路径，先于通用动作正则）：
    //   GET  /api/agents/<id>/sudo/pending  —— 刷新页面后还能看到没批的请求
    //   POST /api/agents/<id>/sudo/approve  —— 允许并落盘
    //   POST /api/agents/<id>/sudo/deny     —— 拒绝，丢弃
    const sp = p.match(/^\/api\/agents\/([^/]+)\/sudo\/(pending|approve|deny)$/);
    if (sp) {
      const sid = sp[1], what = sp[2];
      const smeta = config.readAgent(sid);
      if (!smeta) { sendJSON(res, 404, { error: L('找不到这个智能体', 'Agent not found') }); return; }
      const sdir = config.agentDir(sid);
      if (what === 'pending' && req.method === 'GET') {
        sendJSON(res, 200, { pending: sudo.listPending(sdir) });
        return;
      }
      if (req.method === 'POST') {
        let body = {};
        try { body = JSON.parse(await readBody(req)) || {}; } catch { /* 空体按无 id 处理 */ }
        const pid = String(body.id || '').trim();
        if (!pid) { sendJSON(res, 400, { error: L('缺少请求编号', 'Missing request id') }); return; }
        const rec = sudo.takePending(sdir, pid);
        if (!rec) { sendJSON(res, 404, { error: L('这条请求已经不在了', 'That request is gone') }); return; }
        if (what === 'deny') {
          sendJSON(res, 200, { ok: true, denied: true });
          return;
        }
        // approve：现在才真落盘
        const r = metasoul.applyOps(rec.ops, config, smeta.name, isEn());
        sendJSON(res, 200, { ok: true, applied: r.applied, errors: r.errors, agent: smeta.name });
        return;
      }
      sendJSON(res, 405, { error: L('方法不支持', 'Method not allowed') });
      return;
    }
    // 编辑最后一条 AI 消息（ST 开场白/半截回复的修订）：POST /api/agents/<id>/history/edit-ai
    const hea = p.match(/^\/api\/agents\/([^/]+)\/history\/edit-ai$/);
    if (hea && req.method === 'POST') {
      let eb = {}; try { eb = JSON.parse(await readBody(req)) || {}; } catch { /* 空体按无处理 */ }
      const etext = String(eb.text || '').replace(/^\s+|\s+$/g, '');
      if (!etext) { sendJSON(res, 400, { error: L('消息不能为空', 'Message is empty') }); return; }
      const edir = config.agentDir(hea[1]);
      if (!fs.existsSync(path.join(edir, 'agent.json'))) { sendJSON(res, 404, { error: L('找不到这个智能体', 'Agent not found') }); return; }
      const ok = memory.editLastAI(edir, etext);
      if (!ok) { sendJSON(res, 400, { error: L('没有可编辑的 AI 消息', 'No AI message to edit') }); return; }
      memory.rebuildMemory(edir, config.readAgent(hea[1]));
      sendJSON(res, 200, { ok: true, full: etext });
      return;
    }
    // 头像（PNG 角色卡导入时落的图）：GET /api/agents/<id>/avatar
    const avi = p.match(/^\/api\/agents\/([^/]+)\/avatar$/);
    if (avi && req.method === 'GET') {
      try {
        const buf = fs.readFileSync(path.join(config.agentDir(avi[1]), 'avatar.png'));
        const etag = '"' + require('crypto').createHash('md5').update(buf).digest('hex') + '"';
        if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag }); res.end(); return; }
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': buf.length, ETag: etag, 'Cache-Control': 'private, max-age=300, must-revalidate' });
        res.end(buf);
      } catch { sendJSON(res, 404, { error: L('这个智能体没有头像', 'This agent has no avatar') }); }
      return;
    }
    // 世界书导入（带子路径，先于通用动作正则）：POST /api/agents/<id>/world/import
    const wi = p.match(/^\/api\/agents\/([^/]+)\/world\/import$/);
    if (wi && req.method === 'POST') {
      const id = wi[1];
      const meta = config.readAgent(id);
      if (!meta) { sendJSON(res, 404, { error: L('找不到这个智能体', 'Agent not found') }); return; }
      const dir = config.agentDir(id);
      const q = new URL(req.url, 'http://x').searchParams;
      const replaceMode = q.get('mode') === 'replace';
      const busboy = Busboy({ headers: req.headers, limits: { fileSize: 10 * 1024 * 1024 } });
      let pending = 0, done = false, imported = 0, skipped = [];
      // append：原文在前，导入内容依次追加（带来源标记）；replace：导入的第一份直接覆盖
      let acc = replaceMode ? '' : config.readWorld(dir);
      const finish = () => { if (done && pending === 0) { config.writeWorld(dir, acc); sendJSON(res, 200, { ok: true, imported, skipped, size: Buffer.byteLength(acc, 'utf8') }); } };
      busboy.on('file', (_name, file, info) => {
        const fname = path.basename(info.filename || '');
        // 扩展名不对：跳过但必须把流排干；pending 只在真正处理的文件上计数
        if (!/\.(md|markdown|txt)$/i.test(fname)) { skipped.push(fname); file.resume(); return; }
        pending++;
        const chunks = [];
        file.on('data', (c) => chunks.push(c));
        file.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8').replace(/\r\n/g, '\n').trim();
          if (text) {
            acc += (acc.trim() ? '\n\n---\n\n' : '') + '<!-- 导入自 ' + fname + ' -->\n\n' + text;
            imported++;
          } else skipped.push(fname);
          pending--; finish();
        });
      });
      busboy.on('finish', () => { done = true; finish(); if (done && pending === 0 && imported === 0 && skipped.length === 0 && !res.writableEnded) sendJSON(res, 400, { error: '导入失败：没收到文件' }); });
      busboy.on('error', () => sendJSON(res, 400, { error: '导入失败：文件格式不对' }));
      req.pipe(busboy);
      return;
    }
    const m = p.match(/^\/api\/agents\/([^/]+)(\/(history|params|memory-warden|behavior|flags|catchphrases|files|clear|text-fields|model|reset|fork|variant|prompt|world|usage|info))?$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const action = m[3] || null;
      const meta = config.readAgent(id);
      if (!meta) { sendJSON(res, 404, { error: L('找不到这个智能体', 'Agent not found') }); return; }

      if (action === 'history' && req.method === 'GET') {
        // 查看历史存档（界面"查看历史存档"入口；受 history.visible 控制）
        if (meta.history && meta.history.visible === false) { sendJSON(res, 403, { error: '这个智能体关闭了历史存档查看' }); return; }
        sendJSON(res, 200, { entries: memory.listEntries(config.agentDir(id)), breakpoint: memory.readBreakpoint(config.agentDir(id)) });
        return;
      }
      if (action === 'params' && req.method === 'POST') {
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
        const next = config.updateAgent(id, { params: body || {} });
        memory.rebuildMemory(config.agentDir(id), next); // context_recent_count 变了，重建分层
        sendJSON(res, 200, { ok: true, agent: next });
        return;
      }
      if (action === 'memory-warden' && req.method === 'POST') {
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
        const next = config.updateAgent(id, { memory_warden: body || {} });
        memory.rebuildMemory(config.agentDir(id), next);
        sendJSON(res, 200, { ok: true, agent: next });
        return;
      }
      if (action === 'usage') {
        if (!config.readAgent(id)) { sendJSON(res, 404, { error: L('找不到这个智能体', 'Agent not found') }); return; }
        const u = config.readUsage(config.agentDir(id));
        const total = u.uncached + u.cached + u.output;
        const hit = (u.cached + u.uncached) > 0 ? Math.round(u.cached / (u.cached + u.uncached) * 100) : null;
        sendJSON(res, 200, { ...u, total, hit });
        return;
      }
      if (action === 'world') {
        if (!config.readAgent(id)) { sendJSON(res, 404, { error: L('找不到这个智能体', 'Agent not found') }); return; }
        const wdir = config.agentDir(id);
        if (req.method === 'GET') {
          const content = config.readWorld(wdir);
          sendJSON(res, 200, { content, size: Buffer.byteLength(content, 'utf8'), untouched: config.isUntouchedWorld(content) });
          return;
        }
        if (req.method === 'POST') {
          let body;
          try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
          config.writeWorld(wdir, String(body?.content ?? ''));
          const content = config.readWorld(wdir);
          sendJSON(res, 200, { ok: true, content, size: Buffer.byteLength(content, 'utf8'), untouched: config.isUntouchedWorld(content) });
          return;
        }
        sendJSON(res, 405, { error: L('方法不支持', 'Method not allowed') });
        return;
      }
      if (action === 'prompt') {
        if (req.method === 'GET') {
          const meta = config.readAgent(id);
          if (!meta) { sendJSON(res, 404, { error: L('找不到这个智能体', 'Agent not found') }); return; }
          sendJSON(res, 200, { preset: meta.prompt_preset, custom: meta.prompt_custom, post: meta.post_prompt });
          return;
        }
        if (req.method === 'POST') {
          let body;
          try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
          const patch = {};
          if (body?.preset !== undefined) patch.prompt_preset = String(body.preset || 'classic');
          if (body?.custom !== undefined) patch.prompt_custom = String(body.custom || '');
          if (body?.post !== undefined) patch.post_prompt = String(body.post || '');
          const next = config.updateAgent(id, patch);
          if (!next) { sendJSON(res, 404, { error: L('找不到这个智能体', 'Agent not found') }); return; }
          sendJSON(res, 200, { ok: true, agent: next });
          return;
        }
        sendJSON(res, 405, { error: L('方法不支持', 'Method not supported') });
        return;
      }
      if (action === 'behavior' && req.method === 'POST') {
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
        const next = config.updateAgent(id, { behavior: body || {} }); // 重渲染 AGENTS.md
        sendJSON(res, 200, { ok: true, agent: next });
        return;
      }
      if (action === 'flags' && req.method === 'POST') {
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
        const patch = {};
        if (body && typeof body.self_edit === 'boolean') patch.soul = { self_edit: body.self_edit };
        if (body && typeof body.history_visible === 'boolean') patch.history = { visible: body.history_visible };
        if (body && typeof body.deep_think === 'boolean') patch.thinking = { enabled: body.deep_think };
        if (body && typeof body.web_search === 'boolean') patch.websearch = { enabled: body.web_search };
        if (body && (typeof body.sudo === 'boolean' || typeof body.sudo === 'string')) patch.sudo = body.sudo;
        sendJSON(res, 200, { ok: true, agent: config.updateAgent(id, patch) });
        return;
      }
      if (action === 'catchphrases' && req.method === 'POST') {
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
        const list = [...(meta.catchphrases || [])];
        const text = String(body?.text || '').trim();
        if (body?.action === 'add' && text) {
          if (!list.includes(text)) list.push(text);
        } else if (body?.action === 'remove' && text) {
          const i = list.indexOf(text);
          if (i >= 0) list.splice(i, 1);
        }
        const beforeFiles = config.capturePersona(config.agentDir(id));
        const next = config.updateAgent(id, { catchphrases: list }); // 重渲染 SOUL.md
        config.logPersonaChanges(next, beforeFiles, config.capturePersona(config.agentDir(id)), '用户');
        sendJSON(res, 200, { ok: true, agent: next });
        return;
      }
      if (action === 'text-fields' && req.method === 'POST') {
        // 文字配置统一接口：按 field 写对应 md 文件
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
        const mapping = {
          name: 'name',
          description: 'description',
          soul: 'soul_profile',            // 详细人设 → SOUL.md 正文
          address_user: 'address_user',     // 怎么称呼你 → SOUL.md
          speech_style: 'speech_style',     // 说话特征 → SOUL.md
          taboo: 'taboo',                   // 禁忌 → AGENTS.md
          extra_requirements: 'extra_requirements', // 额外要求 → AGENTS.md
          prompt_custom: 'prompt_custom',   // 自定义主提示词
          post_prompt: 'post_prompt',       // 历史之后的补充指令
        };
        const key = mapping[body?.field];
        if (!key) { sendJSON(res, 400, { error: '不认识的字段: ' + (body?.field || '') }); return; }
        const patch = { [key]: String(body?.value ?? '').trim() };
        const beforeFiles = config.capturePersona(config.agentDir(id));
        const next = config.updateAgent(id, patch); // 重渲染 SOUL.md / AGENTS.md / IDENTITY.md
        config.logPersonaChanges(next, beforeFiles, config.capturePersona(config.agentDir(id)), '用户');
        // 改名字要同时保证 IDENTITY 的 Name 也是新名字
        sendJSON(res, 200, { ok: true, agent: next });
        return;
      }
      if (action === 'model' && req.method === 'POST') {
        // 给当前对话选模型（模型库里的 model_id）
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
        const mid = String(body?.modelId || '');
        const models = config.readSettings().models;
        if (!mid) { sendJSON(res, 400, { error: '请先选一个模型' }); return; }
        if (!models.some((x) => x.id === mid)) { sendJSON(res, 400, { error: '这个模型已不存在' }); return; }
        sendJSON(res, 200, { ok: true, agent: config.updateAgent(id, { model_id: mid }) });
        return;
      }
      if (action === 'files' && req.method === 'GET') {
        // 查看原始配置文件（高级模式）
        const dir = config.agentDir(id);
        const read = (f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } };
        sendJSON(res, 200, {
          soul: read('SOUL.md'),
          agents: read('AGENTS.md'),
          identity: read('IDENTITY.md'),
          memory: read('memory.md'),
          changes: read('history/changes.md'),
        });
        return;
      }
      if (action === 'variant' && req.method === 'POST') {
        // 切换某条 AI 回复的历史版本（回复分支浏览）：原地替换存档条目并重建记忆
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
        const n = Number(body && body.n), idx = Number(body && body.idx);
        const agentDir = config.agentDir(id);
        const entry = memory.switchVersion(agentDir, n, idx);
        if (!entry) { sendJSON(res, 400, { error: '没有这个版本' }); return; }
        memory.rebuildMemory(agentDir, config.readAgent(id));
        sendJSON(res, 200, { ok: true, entry });
        return;
      }
      if (action === 'clear' && req.method === 'POST') {
        // 清空聊天记录（不删人设）
        memory.clearHistory(config.agentDir(id), meta);
        sendJSON(res, 200, { ok: true });
        return;
      }
      if (action === 'info' && req.method === 'GET') {
        // 用户名片 info.md：只给前端展示，不进提示词
        sendJSON(res, 200, { ok: true, md: config.readAgentInfo(id) });
        return;
      }
      if (action === 'info' && req.method === 'POST') {
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
        try { config.writeAgentInfo(id, body.md); sendJSON(res, 200, { ok: true }); }
        catch (e) { sendJSON(res, 400, { error: e.message }); }
        return;
      }
      if (action === 'fork' && req.method === 'POST') {
        // 复制/分支：完整拷贝人设与对话历史，得到独立的新智能体
        // 命名：Rin → Rin.<:1（.<: 是象形的 fork 符号，读作 fork）；再分支持续递增
        try {
          const created = config.duplicateAgent(id);
          sendJSON(res, 200, { ok: true, agent: created });
        } catch (e) { sendJSON(res, 400, { error: e.message }); }
        return;
      }
      if (action === 'reset' && req.method === 'POST') {
        // 元灵重置：不能删除，但可以恢复出厂（清掉被写回/改坏的文件，按内置模板重建）
        if (!meta.builtin || !metasoul.isMetasoul(meta)) { sendJSON(res, 403, { error: '只有元灵支持重置' }); return; }
        fs.rmSync(config.agentDir(id), { recursive: true, force: true });
        config.ensureMetasoul();
        sendJSON(res, 200, { ok: true });
        return;
      }
      if (!action && req.method === 'DELETE') {
        // 删除智能体：元灵（builtin）在 config.deleteAgent 里拒绝
        try {
          config.deleteAgent(id);
          sendJSON(res, 200, { ok: true });
        } catch (e) {
          sendJSON(res, 403, { error: e.message });
        }
        return;
      }
      if (!action && req.method === 'GET') {
        sendJSON(res, 200, { agent: meta });
        return;
      }
      sendJSON(res, 405, { error: '方法不支持' });
      return;
    }
    if (p === '/api/bg/upload' && req.method === 'POST') {
      // 背景图上传：位图（png/jpg/webp/gif）或矢量（svg），10MB 上限，存 data/，同时只留一张
      const busboy = Busboy({ headers: req.headers, limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
      let gotFile = false;
      busboy.on('file', (name, file, info) => {
        gotFile = true;
        const chunks = [];
        let truncated = false;
        file.on('limit', () => { truncated = true; file.resume(); });
        file.on('data', (cc) => chunks.push(cc));
        file.on('end', () => {
          if (truncated) { sendJSON(res, 400, { error: L('图片超过 10MB 上限', 'Image exceeds the 10MB limit') }); return; }
          try {
            const buf = Buffer.concat(chunks);
            // 魔数嗅探定类型，别信客户端给的文件名
            let ext = '';
            if (buf.length > 8 && buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) ext = 'png';
            else if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ext = 'jpg';
            else if (buf.length > 6 && buf.subarray(0, 6).toString('latin1').startsWith('GIF8')) ext = 'gif';
            else if (buf.length > 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') ext = 'webp';
            else {
              const head = buf.subarray(0, 512).toString('utf8').replace(/^\uFEFF/, '').trim();
              if (head.startsWith('<') && /<svg[\s>]/i.test(head)) ext = 'svg';
            }
            if (!ext) { sendJSON(res, 400, { error: L('不支持的图片格式（认 png/jpg/webp/gif/svg）', 'Unsupported image format (png/jpg/webp/gif/svg only)') }); return; }
            let out = buf;
            if (ext === 'svg') {
              // SVG 可能藏脚本：剥掉 <script> 块与 on* 事件属性，响应再加 CSP 双保险
              let txt = buf.toString('utf8').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<script[^>]*\/?>/gi, '').replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
              out = Buffer.from(txt, 'utf8');
            }
            // 同名清理：背景图只留一张
            const dir = config.DATA_DIR;
            try { for (const f of fs.readdirSync(dir)) if (/^bg-\d+\.(png|jpg|jpeg|webp|gif|svg)$/.test(f)) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* 尽力而为 */ } } } catch { /* 目录可能还没建 */ }
            const fname = 'bg-' + Date.now() + '.' + ext;
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, fname), out);
            config.writeSettings({ background: { file: fname } });
            sendJSON(res, 200, { ok: true, file: fname, url: '/api/bg/image?v=' + Date.now(), background: config.readSettings().background });
          } catch (e) {
            sendJSON(res, 500, { error: L('保存失败：', 'Save failed: ') + e.message });
          }
        });
      });
      busboy.on('finish', () => { if (!gotFile) sendJSON(res, 400, { error: L('没收到文件', 'No file received') }); });
      busboy.on('error', () => sendJSON(res, 400, { error: L('文件格式不对', 'Bad file') }));
      req.pipe(busboy);
      return;
    }
    if (p === '/api/bg/image' && req.method === 'GET') {
      // 背景图读取：带 ETag 走 304；SVG 加 CSP 防脚本执行（<img> 引用本就忽略脚本，双保险）
      const bg = (config.readSettings().background || {});
      if (!bg.file) { sendJSON(res, 404, { error: L('没有背景图', 'No background image') }); return; }
      try {
        const buf = fs.readFileSync(config.bgFilePath(bg.file));
        const etag = '"' + require('crypto').createHash('md5').update(buf).digest('hex') + '"';
        if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag }); res.end(); return; }
        const ct = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' }[bg.file.split('.').pop()] || 'application/octet-stream';
        const headers = { 'Content-Type': ct, 'Content-Length': buf.length, ETag: etag, 'Cache-Control': 'private, max-age=300, must-revalidate', 'X-Content-Type-Options': 'nosniff' };
        if (ct === 'image/svg+xml') headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'";
        res.writeHead(200, headers);
        res.end(buf);
      } catch { sendJSON(res, 404, { error: L('背景图文件丢了，请重新上传', 'Background file is gone, please upload again') }); }
      return;
    }
    if (p === '/api/bg/clear' && req.method === 'POST') {
      try {
        const dir = config.DATA_DIR;
        try { for (const f of fs.readdirSync(dir)) if (/^bg-\d+\.(png|jpg|jpeg|webp|gif|svg)$/.test(f)) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* 尽力而为 */ } } } catch { /* 尽力而为 */ }
        config.writeSettings({ background: { file: '' } });
        sendJSON(res, 200, { ok: true });
      } catch (e) { sendJSON(res, 500, { error: L('清除失败：', 'Clear failed: ') + e.message }); }
      return;
    }
    if (p === '/api/settings') {
      if (req.method === 'GET') { sendJSON(res, 200, { settings: config.readSettings() }); return; }
      if (req.method === 'POST') {
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
        sendJSON(res, 200, { ok: true, settings: config.writeSettings(body || {}) });
        return;
      }
    }
    // ── 接口（provider）两级管理 ──
    if (p === '/api/providers' && req.method === 'POST') {
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
      try { const pr = config.addProvider(body || {}); sendJSON(res, 200, { ok: true, provider: pr }); }
      catch (e) { sendJSON(res, 400, { error: e.message }); }
      return;
    }
    const prm = p.match(/^\/api\/providers\/([^/]+)$/);
    if (prm && (req.method === 'PUT' || req.method === 'PATCH')) {
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
      try { const pr = config.updateProvider(decodeURIComponent(prm[1]), body || {}); sendJSON(res, 200, { ok: true, provider: pr }); }
      catch (e) { sendJSON(res, 404, { error: e.message }); }
      return;
    }
    if (prm && req.method === 'DELETE') {
      try { config.deleteProvider(decodeURIComponent(prm[1])); sendJSON(res, 200, { ok: true }); }
      catch (e) { sendJSON(res, 404, { error: e.message }); }
      return;
    }
    if (p === '/api/models/fetch' && req.method === 'POST') {
      // 拉取提供商的可用模型列表：OpenAI 兼容走 GET {base}/models，
      // 失败再试 Ollama 的 {base}/api/tags。服务端代理——浏览器直连会被 CORS 拦。
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
      const base = String(body.baseUrl || '').trim().replace(/\/+$/, '');
      if (!base || !/^https?:\/\//.test(base)) { sendJSON(res, 400, { error: L('接口地址不对', 'Invalid base URL') }); return; }
      const headers = { 'User-Agent': 'rincy/1.7' };
      if (body.apiKey) headers.Authorization = 'Bearer ' + body.apiKey;
      const ids = [];
      const tryFetch = async (url, hs) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 8000);
        try {
          const r = await fetch(url, { headers: hs, signal: ctrl.signal });
          if (!r.ok) return null;
          const ct = (r.headers.get('content-type') || '');
          if (!ct.includes('json')) return null;
          return await r.json();
        } catch { return null; } finally { clearTimeout(timer); }
      };
      let sufs = [];
      if (/\/v\d+[a-z]*$/i.test(base)) sufs = ['/models'];
      else sufs = ['/v1/models', '/models'];
      for (const suf of sufs) {
        const j = await tryFetch(base + suf, headers);
        if (j && Array.isArray(j.data)) { for (const m of j.data) { if (m && m.id) ids.push(m.id); } break; }
      }
      if (!ids.length) {
        const j = await tryFetch(base + '/api/tags', {});
        if (j && Array.isArray(j.models)) for (const m of j.models) { if (m && m.name) ids.push(m.name); }
      }
      if (!ids.length) { sendJSON(res, 502, { error: L('没拉到模型列表（地址或密钥不对？）', 'No model list returned (check URL or key?)') }); return; }
      sendJSON(res, 200, { models: [...new Set(ids)].sort().slice(0, 200) });
      return;
    }
    if (p === '/api/models') {
      if (req.method === 'GET') { sendJSON(res, 200, { models: config.readSettings().models }); return; }
      if (req.method === 'POST') {
        // 全局设置里添加一个模型
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
        const m = config.addModel(body || {});
        sendJSON(res, 200, { ok: true, model: m });
        return;
      }
    }
    const mm = p.match(/^\/api\/models\/([^/]+)$/);
    if (mm && req.method === 'DELETE') {
      config.deleteModel(decodeURIComponent(mm[1]));
      sendJSON(res, 200, { ok: true });
      return;
    }
    if (mm && (req.method === 'PUT' || req.method === 'PATCH')) {
      // 修改模型
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { sendJSON(res, 400, { error: L('请求格式不对', 'Bad request') }); return; }
      try {
        const m = config.updateModel(decodeURIComponent(mm[1]), body || {});
        sendJSON(res, 200, { ok: true, model: m });
      } catch (e) {
        sendJSON(res, 404, { error: e.message });
      }
      return;
    }
    if (p.startsWith('/api/')) { sendJSON(res, 404, { error: '接口不存在' }); return; }
    serveStatic(req, res, p);
  } catch (e) {
    // 纪律：这里的 catch 是最后防线，绝不能让进程死掉——
    // SSE 已开头就往流里发 error 事件并收尾；没开头才回 500 JSON。
    console.error(tL('[server] 请求处理失败：', '[server] Request handling failed:'), e);
    if (res.headersSent) {
      try { res.write(`event: error\ndata: ${JSON.stringify({ message: '服务器出了点问题：' + e.message })}\n\n`); } catch { /* 连接已断 */ }
      try { res.end(); } catch { /* 连接已断 */ }
    } else {
      sendJSON(res, 500, { error: '服务器出了点问题：' + e.message });
    }
  }
});

// 启动自动快照：agents/ 非空时把全部智能体打包进 data/.autosave/，
// 滚动保留最近两份（agents-autosave.tar + agents-autosave.prev.tar）。
// 这是最后一道保险：误清空/误导出/误删单个智能体，应用内永远有
// 最近两次启动时的完整快照（人设/对话/记忆全在）。卸载仍会丢——
// 所以重要时刻仍应手动导出 tar。
(async () => {
  try {
    const agentsList = fs.existsSync(config.AGENTS_DIR) ? fs.readdirSync(config.AGENTS_DIR).filter((d) => {
      try { return fs.statSync(path.join(config.AGENTS_DIR, d)).isDirectory(); } catch { return false; }
    }) : [];
    if (!agentsList.length) return;
    const snapDir = path.join(config.DATA_DIR, '.autosave');
    fs.mkdirSync(snapDir, { recursive: true });
    const cur = path.join(snapDir, 'agents-autosave.tar');
    const prev = path.join(snapDir, 'agents-autosave.prev.tar');
    try { if (fs.existsSync(cur)) fs.copyFileSync(cur, prev); } catch { /* 保留失败不阻塞 */ }
    const buf = await config.exportAgents(null);
    const tmp = cur + '.writing';
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, cur);
    console.log(tL('[autosave] 智能体快照已更新（' + agentsList.length + ' 个）', '[autosave] Agent snapshot updated (' + agentsList.length + ' agents)'));
  } catch (e) { console.error(tL('[autosave] 快照失败（不阻塞启动）：', '[autosave] Snapshot failed (startup not blocked):'), e.message); }
})();

// 一次性清理：老版本渲染进 SOUL.md 的"## 边界"（自带的边界/安全提示）。
// 边界改由用户自己写（taboo / extra_requirements 仍可编辑），机器写的那段删掉。
try { const n = config.migrateLegacyPrompts(); if (n) console.log(tL(`[prompt] 已清理 ${n} 个旧人设里的自带边界段`, `[prompt] Cleaned ${n} legacy built-in boundary section(s) from personas`)); } catch (e) { /* 尽力而为 */ }

// 一次性清理：午夜/樱花自 1.6.0 起是内置颜色集，不再以 CSS 主题形式存在。
// 老设备升级后 themes/ 里可能还残留这两个文件，会把颜色集和 CSS 主题搞混。
for (const stale of ['midnight.css', 'sakura.css']) {
  try { fs.rmSync(path.join(__dirname, '..', 'themes', stale), { force: true }); } catch { /* 尽力而为 */ }
}

// 端口起不来时给人话提示，而不是让异常被上面的兜底吞掉、服务却没在监听
server.on('error', (e) => {
  const code = e && e.code;
  if (code === 'EACCES') {
    console.error(tL(`端口 ${PORT} 绑定失败：普通用户不能占用 80/443 这类特权端口。`,
      `Cannot bind port ${PORT}: regular users cannot take privileged ports such as 80/443.`));
    console.error(tL(`换个普通端口就行：rincy -p 3000（Termux 上也可先提权：su -c "rincy -p ${PORT}"）。`,
      `Just use a normal port: rincy -p 3000 (on Termux you can also elevate first: su -c "rincy -p ${PORT}").`));
  } else if (code === 'EADDRINUSE') {
    console.error(tL(`端口 ${PORT} 已被占用。换一个：rincy -p 3001。`,
      `Port ${PORT} is already in use. Pick another one: rincy -p 3001.`));
  } else {
    console.error(tL(`服务启动失败：`, `Failed to start the server:`), e);
  }
  process.exit(1);
});

server.listen(PORT, () => {
  const url = `http://127.0.0.1:${PORT}`;
  console.log(tL(`Rincy 已启动：${url}`, `Rincy is running: ${url}`));
  try { tips.printStartupTip(); } catch { /* 提示失败不阻塞 */ }
  // 启动后自动开浏览器（RINY_OPEN=1 时；--no-open 可关掉）
  if (process.env.RINCY_OPEN === '1') {
    const how = browser.openUrl(url);
    if (how) console.log(tL(`已用 ${how} 打开浏览器。`, `Opened in the browser via ${how}.`));
    else console.log(tL(`浏览器没自动打开，请手动访问：${url}`, `Could not open the browser automatically — please visit: ${url}`));
  }
});

// ---------- 进程级保命（聊天应用的纪律：任何情况都不许整个服务死掉） ----------
// 背景：SSE 流式中客户端断开（刷新页面/中止请求）时，往已销毁的套接字写数据
// 会触发流上的 error 事件——它不在任何 try/catch 的调用栈里，直接杀死进程。
// 设备上实测：服务反复崩溃-复活，用户点发送正好撞上死窗口，全部失败。
process.on('uncaughtException', (e) => {
  console.error(tL('[server] 未捕获异常（已吞掉，服务继续）：', '[server] Uncaught exception (swallowed, service continues):'), e);
});
process.on('unhandledRejection', (e) => {
  console.error(tL('[server] 未处理的 Promise 拒绝（已吞掉，服务继续）：', '[server] Unhandled promise rejection (swallowed, service continues):'), e);
});
server.on('clientError', (err, socket) => {
  try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch { socket.destroy(); }
});
