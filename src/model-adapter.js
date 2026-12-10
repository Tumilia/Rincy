// model-adapter.js — 统一 OpenAI Chat Completion / Ollama 调用
// 两种协议一个壳：云端走 OpenAI 官方接口，本地走 Ollama 的 OpenAI 兼容端点（/v1/chat/completions）。
// 流式输出默认开（SSE）。零第三方依赖，只用全局 fetch（Node 18+ 内置）。
// 失败抛人话错误，由 server 发到流里——不吞消息。
'use strict';

// 拼出 OpenAI 兼容的 chat/completions 端点。容忍各种 baseUrl 写法：
//   .../v1/chat/completions → 原样（用户已给完整端点）
//   .../v1、.../v4、.../api/paas/v4、.../v1beta → 拼 /chat/completions
//     （一些平台如 z.ai 用 /v4，Gemini 兼容层用 /v1beta——版本段不局限于 1）
//   ...（如 api.openai.com）→ 拼 /v1/chat/completions
function endpointOf(baseUrl) {
  const b = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!b) return '';
  if (/\/chat\/completions$/i.test(b)) return b;
  if (/\/v\d+[a-z]*$/i.test(b)) return `${b}/chat/completions`;
  return `${b}/v1/chat/completions`;
}

function chatEndpoint(baseUrl) {
  const b = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!b) return '';
  if (/\/chat\/completions$/i.test(b)) return b;
  if (/\/v\d+[a-z]*$/i.test(b)) return `${b}/chat/completions`;
  return `${b}/v1/chat/completions`;
}

// ---------- 关思考（thinking off）的字段族 ----------
// 参考 OpenClaw 的 thinkingFormat 分族（packages/ai/src/transports/openai-completions-direct-policy.ts）：
//   通用 OpenAI 兼容端点 → reasoning_effort（OpenAI 官方系用 'none'，不少中转认 'off'）
//   智谱 / DeepSeek 原生   → thinking:{type:'disabled'}
//   Qwen 原生              → enable_thinking:false
//   Together               → reasoning:{enabled:false}
// 旧实现一律发 enable_thinking:false——非 Qwen 端点直接忽略它，模型照样思考，
// "关闭思考"形同虚设（用户实测）。现在按候选序列降级：端点 400 点名不认时
// 换下一个候选重发，命中的候选按端点缓存，后续请求直发，不再吃 400。
const OFF_FIELDS_CANDIDATES = [
  { reasoning_effort: 'off' },
  { reasoning_effort: 'none' },
  { thinking: { type: 'disabled' } },
  { enable_thinking: false },
];
const OFF_FIELD_NAMES = ['reasoning_effort', 'thinking', 'enable_thinking', 'reasoning'];
const offProfileCache = new Map(); // 端点+模型 → 命中的候选序号（-1 = 该端点不认任何关思考字段）
const usageCache = new Map();      // 端点+模型 → false = 该端点不认 stream_options，别再发（true/缺失 = 可以发）

// 从 400 报错正文里认出"端点不认的参数名"。
// 认出的名字必须确实是我们发过的字段，否则按普通失败处理（别把参数乱剥）。
function namedUnsupportedParams(detail, body) {
  const text = String(detail || '');
  if (!text) return [];
  const looksLikeParamError = /unsupported parameter|unrecognized request argument|invalid[_ ]?value|unknown (request )?(parameter|argument)|not supported|does not support|unexpected (parameter|argument)|extra fields?/i.test(text);
  if (!looksLikeParamError) return [];
  const names = new Set();
  for (const m of text.matchAll(/[`'"]([a-zA-Z_][a-zA-Z0-9_]{1,40})[`'"]/g)) names.add(m[1]);
  // 裸名（OpenAI 风格："Unrecognized request argument supplied: thinking"）只认我们自己管的字段
  for (const k of OFF_FIELD_NAMES.concat(['tools', 'tool_choice', 'stream_options'])) {
    if (k in body && new RegExp('(?<![a-zA-Z0-9_])' + k + '(?![a-zA-Z0-9_])').test(text)) names.add(k);
  }
  return [...names].filter((n) => n in body);
}

// 发起流式聊天。onDelta(text) 逐段回调正式回答；onThought(text) 回调思考过程（reasoning 模型）。返回完整回复文本。
async function chatStream({ modelConf, messages, params, onDelta, onThought, onToolCalls, onToolsDisabled, onUsage, signal, think = true, tools = null }) {
  const mc = modelConf || {};
  const provider = mc.provider === 'local' ? 'local' : 'cloud';
  const baseUrl = String(mc.baseUrl || '').replace(/\/+$/, '');
  const apiKey = String(mc.apiKey || '');
  const model = String(mc.model || '');

  // 报错跟随界面语言（英文界面绝不漏中文）；这两条会进重试提示，所以必须在源头双语
  const en = (() => { try { return require('./config').readSettings().language === 'en-US'; } catch { return false; } })();
  if (!model) throw new Error(en
    ? 'No model selected for this chat. Pick one in Settings on the left first.'
    : '这个对话还没选好模型。先在左边设置里挑一个，再聊。');
  if (provider === 'cloud' && !apiKey) throw new Error(en
    ? 'This cloud model has no API key yet. Fill it in Settings first.'
    : '这个云端模型还没填密钥。先在设置里补上，再聊。');

  const body = {
    model,
    messages,
    stream: true,
    temperature: params.temperature,
    max_tokens: params.maxReplyTokens,
    top_p: params.top_p,
    frequency_penalty: params.frequency_penalty,
    // 工具调用：给了就带上（标准 OpenAI function calling）。端点不认会被剥掉重发（见下）。
    ...(tools && tools.length ? { tools, tool_choice: 'auto' } : {}),
    // 词元用量：端点认 stream_options.include_usage 才会在流尾回 usage 一帧。
    // 严格端点会 400 点名 → 剥掉并按端点记住（usageCache），后续不再发。
  };
  const usageCacheKey = endpointOf(baseUrl) + '|' + model;
  if (usageCache.get(usageCacheKey) !== false) body.stream_options = { include_usage: true };

  // 关思考：按端点族选字段族（见 OFF_FIELDS_CANDIDATES 注释）。命中过的端点直接复用。
  const offCacheKey = endpointOf(baseUrl) + '|' + model;
  let offIdx = offProfileCache.has(offCacheKey) ? offProfileCache.get(offCacheKey) : 0;
  let offEnabled = think !== false;           // true = 不需要关 / 已确定用哪个字段
  const applyOffFields = (b) => {
    if (offEnabled || think !== false) return;
    const cand = OFF_FIELDS_CANDIDATES[offIdx];
    if (cand) Object.assign(b, cand);
  };
  applyOffFields(body);

  const headers = { 'Content-Type': 'application/json' };
  if (provider === 'cloud') headers.Authorization = `Bearer ${apiKey}`;

  // 两级超时，把"网络不通"和"模型慢"区分开，绝不永远停在"思考中"：
  // ① 25 秒等不到响应头 → 大概率端点被拦（实测：握手通、GET 秒回、
  //    但推理请求的响应被网络静默吞掉）——快速失败并说清楚；
  // ② 5 分钟总上限 → 流式进行中太慢才放弃。
  // 调用方传了 signal 就同时尊重它。
  const ctrl = new AbortController();
  let phase = '连接中';
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', () => ctrl.abort(), { once: true });
  }
  const headersTimer = setTimeout(() => { phase = '等待响应'; ctrl.abort(); }, 25 * 1000);
  const overallTimer = setTimeout(() => { phase = '响应超时'; ctrl.abort(); }, 5 * 60 * 1000);
  if (typeof headersTimer.unref === 'function') headersTimer.unref();
  if (typeof overallTimer.unref === 'function') overallTimer.unref();

  let res;
  const endpoint = chatEndpoint(baseUrl) || `${baseUrl}/v1/chat/completions`;
  const doFetch = (bodyObj) => fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(bodyObj),
    signal: ctrl.signal,
  });
  try {
    res = await doFetch(body);
    // 响应头到了：清掉"连不上"判定，只留总上限
    clearTimeout(headersTimer);
  } catch (e) {
    clearTimeout(headersTimer);
    clearTimeout(overallTimer);
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
      if (phase === '等待响应') {
        throw new Error(en
          ? 'Cannot reach the model endpoint: no response bytes within 25s. Inference requests to "' + baseUrl + '" are being blocked (handshake OK, responses dropped). Switch to a CN-reachable endpoint (e.g. open.bigmodel.cn) or set up a proxy.'
          : '连不上模型端点：25 秒内没有任何响应字节。'
          + '你的网络到「' + baseUrl + '」的推理请求被拦了（握手能通但响应收不到）。'
          + '换一个国内可达的接口（如智谱 open.bigmodel.cn），或给手机配代理。');
      }
      if (phase === '响应超时') {
        throw new Error(en
          ? 'The model said nothing for 5 minutes, giving up. Try again, or lower the "reply length" setting.'
          : '模型 5 分钟都没回话，先放弃了。可以再试一次，或把「回答长度」调小一点。');
      }
      throw new Error(en
        ? 'Failed to connect to the model endpoint (' + (baseUrl || 'unknown address') + ').'
        : '连接模型端点失败（' + (baseUrl || '未知地址') + '）。');
    }
    throw new Error(en ? 'Cannot reach the model API: ' + (e?.message || e) : '连不上模型接口：' + (e?.message || e));
  }
  // （总上限定时器在读循环的 finally 里清理——此处绝不能再 getReader，会把流锁死）

  // —— 400 兜底：剥掉端点不认的参数重发 ——
  // 严格校验端点会点名不认识的参数（NVIDIA: "Unsupported parameter(s): `enable_thinking`"；
  // OpenAI: "Unrecognized request argument supplied: reasoning_effort"）。
  // 点名的确实是我们发过的才剥——剥完原样重试没意义（服务端校验不会因为多等一秒改主意）。
  // 关思考字段被点名 → 换下一个候选继续试（命中的候选按端点缓存，见 OFF_FIELDS_CANDIDATES）。
  if (!res.ok || !res.body) {
    for (let attempt = 0; attempt < 6; attempt++) {
      let detail = '';
      try { detail = (await res.text()).slice(0, 400); } catch { /* 读不到就略过 */ }
      const named = res.status === 400 ? namedUnsupportedParams(detail, body) : [];
      if (!named.length) {
        throw new Error(en ? `Model request failed (HTTP ${res.status})${detail ? ': ' + detail : ''}` : `模型请求失败（HTTP ${res.status}）${detail ? '：' + detail : ''}`);
      }
      const droppedTools = 'tools' in body && named.includes('tools');
      for (const n of named) delete body[n];
      if (named.includes('stream_options')) usageCache.set(usageCacheKey, false);
      // 端点不认 tools → 交给上层改用「代码块协议」重跑这一轮（别让整个聊天瘫掉）
      if (droppedTools) {
        clearTimeout(overallTimer);
        const err = new Error('TOOLS_UNSUPPORTED');
        err.toolsUnsupported = true;
        throw err;
      }
      // 关思考字段被点名：换下一个候选字段族（off → none → thinking:{disabled} → enable_thinking）
      const offRejected = think === false && !offEnabled && named.some((n) => OFF_FIELD_NAMES.includes(n));
      if (offRejected) {
        offIdx += 1;
        if (offIdx >= OFF_FIELDS_CANDIDATES.length) {
          offEnabled = true; // 该端点不认任何关思考字段：放弃关思考，别把聊天搞崩
          offProfileCache.set(offCacheKey, -1);
        } else {
          applyOffFields(body);
        }
      }
      try {
        res = await doFetch(body);
      } catch (e) {
        clearTimeout(overallTimer);
        throw new Error(en ? 'Cannot reach the model API: ' + (e?.message || e) : '连不上模型接口：' + (e?.message || e));
      }
      if (res.ok && res.body) {
        // 命中了：把这次用的候选记下来，下次直接发，不再吃 400
        if (think === false && !offEnabled) offProfileCache.set(offCacheKey, offIdx);
        break;
      }
      if (res.status !== 400) {
        let d2 = '';
        try { d2 = (await res.text()).slice(0, 300); } catch { /* 略过 */ }
        throw new Error(en ? `Model request failed (HTTP ${res.status})${d2 ? ': ' + d2 : ''}` : `模型请求失败（HTTP ${res.status}）${d2 ? '：' + d2 : ''}`);
      }
      // 还是 400：继续下一轮（剥掉被点名的字段再试）
      if (attempt === 5) {
        throw new Error(en ? `Model request failed (HTTP 400)${detail ? ': ' + detail : ''}` : `模型请求失败（HTTP 400）${detail ? '：' + detail : ''}`);
      }
    }
  }

  // 解析 SSE：data: {...}\n\n。
  // 注意 reasoning 云模型（如 NVIDIA 上的 DeepSeek）会先吐一段思考过程
  // （delta.reasoning_content），最后才给正式回答（delta.content）。
  // 只把 content 当正式回复推给用户；思考过程不展示。若 content 为空
  // （多是 maxReplyTokens 被思考过程耗尽），给一个人话提示而非空回复。
  // 注意：getReader() 只能调用一次——再调会抛 "ReadableStream is locked"。
  const reader = res.body.getReader();
  const clearOverall = () => clearTimeout(overallTimer);
  reader.closed.then(clearOverall, clearOverall); // 流结束/中断时清掉 5 分钟总上限
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '',
    thought = '';
  let lastUsage = null; // 流尾 usage 帧（prompt/completion tokens 及缓存命中明细）
  // ---- 思考标签剥离（流式状态机） ----
  // 有的模型不走 delta.reasoning_content，而是把思考混在 content 里输出
  // （think 标签那套约定；enable_thinking 也压不住）。这里把标签内外的内容分开：
  // 标签外 → 正式回答（onDelta / full）；标签内 → 思考（onThought / thought）。
  // 标签名用拼接构造：与 server 端 THINK_GUIDE 教给模型的约定保持一致，
  // 也避免任何生成/构建管线把字面量标签从源码里吞掉（1.4.2 起的老毛病）。
  // 「使用还是提到」的判定借鉴 OpenClaw markdown-core 的 reasoning-tag 语义：
  //   · 回答还没露出过可见文本时，行内开标签=真开（进入思考）；
  //   · 回答已经开讲后，开标签先看缓冲区剩余里有没有配对的闭标签：
  //     有 → 当结构化穿插，照常切换；没有 → 模型只是"提到"了约定，抹掉字样不翻转；
  //   · 闭标签：思考态里第一个就是真闭（与 OpenClaw depth 递减一致）；
  //     思考态外的闭标签一律当提到，抹掉、不翻转；
  //   · 流结束还停在思考态（模型被截断）→ 内容归思考区，不冒充正文。
  const THINK_OPEN = '<' + 'think' + '>', THINK_CLOSE = '<' + '/think' + '>';
  let thinkMode = false;    // false=标签外（正式回答），true=标签内（思考）
  let visibleEver = false;  // 正式回答是否已经露出过非空白文本
  let thinkCarry = '';
  // buf 尾部最长有多少字符是某个标签的前缀（用于跨分片识别半截标签）
  const partialTail = (buf) => {
    let best = 0;
    for (const tag of [THINK_OPEN, THINK_CLOSE]) {
      for (let n = Math.min(tag.length - 1, buf.length); n > best; n--) {
        if (buf.endsWith(tag.slice(0, n))) { best = n; break; }
      }
    }
    return best;
  };
  const feedContent = (text) => {
    let buf = thinkCarry + text;
    thinkCarry = '';
    let out = '', th = '';
    const emit = (chunk) => {
      if (!chunk) return;
      if (thinkMode) th += chunk;
      else {
        out += chunk;
        if (/\S/.test(chunk)) visibleEver = true; // 回答开讲了：此后的开标签按「提到」审
      }
    };
    while (buf) {
      const io = buf.indexOf(THINK_OPEN);
      const ic = buf.indexOf(THINK_CLOSE);
      let i = -1, tag = null;
      if (io !== -1 && (ic === -1 || io < ic)) { i = io; tag = THINK_OPEN; }
      else if (ic !== -1) { i = ic; tag = THINK_CLOSE; }
      if (i === -1) {
        const keep = partialTail(buf);
        if (keep > 0) {
          emit(buf.slice(0, buf.length - keep));
          thinkCarry = buf.slice(buf.length - keep);
        } else {
          emit(buf);
        }
        buf = '';
      } else {
        const before = buf.slice(0, i);
        const rest = buf.slice(i + tag.length);
        // 回答是否已经开讲：此前发出去过正文，或标签前这段（即将发出）不是纯空白
        const started = visibleEver || /\S/.test(before);
        let real = false;
        if (tag === THINK_CLOSE) {
          real = thinkMode; // 思考态里第一个闭标签=真闭；思考态外=提到
        } else if (thinkMode) {
          real = false;     // 思考里再写开标签=提到
        } else if (!started) {
          real = true;      // 回答还没开讲：这就是模型开始思考
        } else {
          // 回答开讲后的开标签：缓冲区剩余里有配对闭标签才当结构化穿插；
          // 没有就当「提到」——正文永不因它吞字（闭标签跨片时降级为可见，可接受）
          real = rest.includes(THINK_CLOSE);
        }
        emit(before);
        buf = rest;         // 标签字符本身绝不进输出（提到也抹掉）
        if (real) thinkMode = !thinkMode;
      }
    }
    if (out) { full += out; onDelta(out); }
    if (th) {
      thought += th;
      // 无论开关，只要模型输出了思考过程就外发；source 标出是标签剥离出来的
      if (onThought) onThought(th, { source: 'tag' });
    }
  };
  // ---- 工具调用累积 ----
  // OpenAI 兼容的流式 tool_calls：function.arguments 是分片到达的 JSON 字符串，
  // 按 index 拼起来才是完整参数；function.name 通常一片到齐（拼接也安全）。
  const toolAcc = new Map(); // index → { id, name, args }
  let toolFired = false;
  const fireToolCalls = () => {
    if (toolFired) return;
    const calls = [...toolAcc.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => ({ id: v.id, name: v.name, arguments: v.args }));
    if (!calls.length) return;
    toolFired = true;
    if (typeof onToolCalls === 'function') {
      try { onToolCalls(calls); } catch { /* 回调失败不吞掉主流程 */ }
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith('data:')) continue;
        const payload = t.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const json = JSON.parse(payload);
          const delta = json.choices?.[0]?.delta || {};
          if (json.usage) lastUsage = json.usage; // OpenAI 系：流尾单独一帧（choices 空数组）带 usage；有的端点每帧都带（取最后一帧即可）
          if (delta.content) feedContent(delta.content);
          if (delta.reasoning_content) {
            thought += delta.reasoning_content;
            // 原生思考通道：模型自己就在那儿思考，没有被任何提示词改造过
            if (onThought) onThought(delta.reasoning_content, { source: 'native' });
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = Number.isInteger(tc?.index) ? tc.index : 0;
              let acc = toolAcc.get(idx);
              if (!acc) { acc = { id: '', name: '', args: '' }; toolAcc.set(idx, acc); }
              if (tc?.id) acc.id = String(tc.id);
              if (tc?.function) {
                if (tc.function.name) acc.name += String(tc.function.name);
                if (tc.function.arguments) acc.args += String(tc.function.arguments);
              }
            }
          }
          // 端点说完了这轮是工具调用 → 参数已经齐了，立刻把动作推给上层，别等流收尾
          if (json.choices?.[0]?.finish_reason === 'tool_calls') fireToolCalls();
        } catch { /* 忽略无法解析的行（心跳/注释） */ }
      }
    }
  } finally {
    clearOverall();
    // 收尾：半截标签没等到另一半的尾巴按当前模式归位，绝不让字符凭空消失
    if (thinkCarry) {
      if (thinkMode) { thought += thinkCarry; if (onThought) onThought(thinkCarry); }
      else { full += thinkCarry; onDelta(thinkCarry); }
      thinkCarry = '';
    }
    // 流正常收尾但没有 finish_reason='tool_calls'（有些端点不发）→ 这里兜底触发
    fireToolCalls();
  }
  // 思考吐了一堆但正式回答为空 → 很可能是"回答长度"太小被思考吃光
  // （模型只是在调工具、还没正式作答时不算——那一轮由上层接着跑）
  if (!full && thought && !toolFired) {
    throw new Error('这次没生成正式回答（模型把思考用足了额度）。试试在右边把「回答长度」调大一点。');
  }
  // 词元用量回调：兼容 OpenAI（prompt_tokens_details.cached_tokens）与
  // DeepSeek 原生（prompt_cache_hit_tokens / prompt_cache_miss_tokens）两种形状。
  // 拿不到 usage（端点不支持/没回）就静默跳过——用量提示是增强，不是承诺。
  if (onUsage && lastUsage) {
    const p = Number(lastUsage.prompt_tokens) || 0;
    const cached = Number((lastUsage.prompt_tokens_details && lastUsage.prompt_tokens_details.cached_tokens)
      ?? lastUsage.prompt_cache_hit_tokens) || 0;
    const uncached = Number(lastUsage.prompt_cache_miss_tokens) || Math.max(p - cached, 0);
    const output = Number(lastUsage.completion_tokens) || 0;
    if (p > 0 || output > 0) {
      try { onUsage({ uncached, cached, output }); } catch { /* 用量统计失败绝不影响聊天 */ }
    }
  }
  return full;
}

module.exports = { chatStream };
