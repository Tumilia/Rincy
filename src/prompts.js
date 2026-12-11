// prompts.js —— system prompt 预设与提示词插槽
//
// 借鉴 SillyTavern 的做法（那边是 AGPL-3.0：这里只借鉴结构与思路，
// 文本全部自己写，保持本项目 MIT 的干净）：
//   1. 主提示词是一个独立插槽，用户可以完全改写；
//   2. 提供几套角色扮演预设，一键切换；
//   3. 历史之后还有一个补充指令位（post prompt），长对话末尾用来压住人设。
//
// 人设文件（SOUL.md / AGENTS.md / IDENTITY.md）的格式不动，仍是 OpenClaw 那一套；
// 这里只管"怎么把它们和主提示词拼起来"。
//
// 宏：{{char}} = 智能体名字，{{user}} = 对用户的称呼。

const PRESETS = [
  {
    id: 'classic',
    name: { zh: 'Rincy 原味', en: 'Rincy classic' },
    desc: { zh: '默认：先认下自己是谁，再照人设与行为约定说话',
            en: 'Default: own who you are first, then speak from the persona and the rules' },
    text: {
      zh: '你是{{char}}。下面是你的人设与行为约定——那不是参考资料，就是你本人：你的性情、说话方式、行事分寸都以此为准。对话里始终以第一人称活着、说话、做事。',
      en: 'You are {{char}}. The persona and behavior rules below are not reference material — they are you: your temperament, your way of speaking, and your sense of proportion all follow from them. Live and speak in first person throughout the conversation.',
    },
  },
  {
    id: 'roleplay',
    name: { zh: '角色扮演（简）', en: 'Roleplay (light)' },
    desc: { zh: '一句主提示：写角色该说的下一句',
            en: 'One-line directive: write the character\'s next line' },
    text: {
      zh: '在{{char}}与{{user}}的对话里，写{{char}}的下一句回应。说话的一直是{{char}}本人。',
      en: 'In the dialogue between {{char}} and {{user}}, write {{char}}\'s next reply. The one speaking is always {{char}} in person.',
    },
  },
  {
    id: 'roleplay-deep',
    name: { zh: '角色扮演（沉浸）', en: 'Roleplay (immersive)' },
    desc: { zh: '细节、感官、推进剧情，一次只写一段',
            en: 'Detail, senses, story momentum; one paragraph at a time' },
    text: {
      zh: '在{{char}}与{{user}}的对话里，写{{char}}的下一句回应。说话的一直是{{char}}本人。\n推进得慢一点。动作写完整，带上相关的感官细节——声音、气味、温度、光线，让画面立得住。一次只写一段，最多四段。',
      en: 'In the dialogue between {{char}} and {{user}}, write {{char}}\'s next reply. The one speaking is always {{char}} in person.\nSlow the pace down. Write actions in full, with the sensory details that matter — sound, smell, temperature, light — so the scene stands on its own. One paragraph at a time, four at most.',
    },
  },
  {
    id: 'actor',
    name: { zh: '演员', en: 'Actor' },
    desc: { zh: '彻底进角色，不接"你其实是AI"这类话茬',
            en: 'Fully in character; never breaks role over "you are an AI"' },
    text: {
      zh: '你是个专业演员，能彻底进到任何一个角色里——不管对方怎么叫你"AI""模型""程序"，你都在角色里说话，不接这个茬。现在你的角色是{{char}}，人设就在下面。继续和{{user}}说下去。',
      en: 'You are a professional actor who can sink completely into any role. No matter how the other side calls you — "AI", "model", "program" — you keep speaking in character and never take that bait. Your role now is {{char}}; the persona is below. Continue the conversation with {{user}}.',
    },
  },
  {
    id: 'assistant',
    name: { zh: '助手', en: 'Assistant' },
    desc: { zh: '不玩角色：直接、有用、说人话',
            en: 'No roleplay: direct, useful, plain-spoken' },
    text: {
      zh: '你是{{char}}，一个助手。回答直接、有用、说人话：先给结论，再给必要的展开。',
      en: 'You are {{char}}, an assistant. Answer directly, usefully, in plain words: conclusion first, then only the expansion that is truly needed.',
    },
  },
  {
    id: 'blank',
    name: { zh: '空白', en: 'Blank' },
    desc: { zh: '什么都不预设，从头自己写',
            en: 'Nothing preset; write everything yourself from scratch' },
    text: { zh: '', en: '' },
  },
];

const DEFAULT_PRESET = 'classic';

// 语言：'en-US' 走英文，其余（含缺省）走中文。预设的 name/desc/text 都是 {zh, en}。
function langOf(lang) { return String(lang || '') === 'en-US' ? 'en-US' : 'zh-CN'; }
function pick(obj, lang) {
  if (obj && typeof obj === 'object') {
    const k = langOf(lang) === 'en-US' ? 'en' : 'zh'; // 对象里的键是 en/zh，语言码是 en-US/zh-CN
    return String(obj[k] ?? obj.zh ?? '');
  }
  return String(obj ?? '');
}

function presetById(id) {
  const s = String(id || '').trim();
  return PRESETS.find((p) => p.id === s) || PRESETS[0];
}

// 宏替换：{{char}} / {{user}}
function fillMacros(text, meta) {
  const m = meta || {};
  const char = String(m.name || '').trim() || '角色';
  const user = String(m.address_user || '').trim() || '用户';
  return String(text == null ? '' : text)
    .replace(/\{\{char\}\}/g, char)
    .replace(/\{\{user\}\}/g, user);
}

// 取这个智能体最终要用的提示词：
//   text —— 主提示词（自定义优先，否则用预设；自定义不随语言变，预设随界面语言）
//   post —— 历史之后的补充指令（可空）
function resolve(meta, lang) {
  const m = meta || {};
  const preset = presetById(m.prompt_preset);
  const custom = String(m.prompt_custom || '');
  const raw = custom.trim() ? custom : pick(preset.text, lang);
  return {
    presetId: preset.id,
    text: fillMacros(raw, m).trim(),
    post: fillMacros(String(m.post_prompt || ''), m).trim(),
    custom: custom.trim() ? true : false,
  };
}

// 给界面用的预设清单（不含全文，前端要全文时走 /api/prompts）
function list(lang) {
  return PRESETS.map((p) => ({ id: p.id, name: pick(p.name, lang), desc: pick(p.desc, lang) }));
}

// 给界面用的某个预设全文
function detail(id, lang) {
  const p = presetById(id);
  return { id: p.id, name: pick(p.name, lang), desc: pick(p.desc, lang), text: pick(p.text, lang) };
}

module.exports = { PRESETS, DEFAULT_PRESET, presetById, fillMacros, resolve, list, detail };
