// stcard.js — SillyTavern 角色卡导入（PNG 内嵌 / 纯 JSON；V1 / V2 / V3 规格）
//
// ST 卡片格式：
//   PNG  → tEXt/iTXt 块，keyword 为 'chara'（V1/V2，base64 JSON）或 'ccv3'（V3，base64 JSON）
//   JSON → 直接解析；V2/V3 有 {spec, data} 包裹，V1 字段平铺在顶层
// 失败纪律：解析不了就抛带人话的错，调用方决定怎么提示；不写半个文件。
'use strict';
const zlib = require('zlib');

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// base64 → JSON（容忍 URL-safe 变体与缺损 padding——网上传的卡经常被截尾）
function b64ToJSON(b64) {
  let s = String(b64 || '').trim().replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  while (s.length % 4) s += '=';
  return JSON.parse(Buffer.from(s, 'base64').toString('utf8'));
}

// 扫 PNG chunk，收集 chara / ccv3 文本块（V3 优先）
function parsePNG(buf) {
  if (buf.length < 8 + 12 || !buf.subarray(0, 8).equals(PNG_SIG)) throw new Error('不是 PNG 文件');
  const out = { chara: null, ccv3: null };
  let off = 8;
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'tEXt') {
      const nul = data.indexOf(0);
      if (nul > 0) {
        const key = data.toString('latin1', 0, nul);
        if (key === 'chara' && !out.chara) out.chara = data.toString('latin1', nul + 1);
        if (key === 'ccv3' && !out.ccv3) out.ccv3 = data.toString('latin1', nul + 1);
      }
    } else if (type === 'iTXt') {
      const nul = data.indexOf(0);
      if (nul > 0) {
        const key = data.toString('latin1', 0, nul);
        let p = nul + 1;
        const compFlag = data[p];
        p += 2; // 压缩标志 + 压缩方法
        p = data.indexOf(0, p) + 1; // 语言标签
        p = data.indexOf(0, p) + 1; // 翻译后关键字
        let val = data.subarray(p);
        if (compFlag === 1) {
          try { val = zlib.inflateSync(val); } catch { val = Buffer.alloc(0); }
        }
        const s = val.toString('latin1');
        if (key === 'chara' && !out.chara) out.chara = s;
        if (key === 'ccv3' && !out.ccv3) out.ccv3 = s;
      }
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  return out;
}

// V1 平铺 / V2·V3 {spec, data} → 统一字段；缺的给空串，调用方好写
function normalizeCard(raw) {
  const wrapped = raw && typeof raw === 'object' && raw.data && typeof raw.data === 'object';
  const d = wrapped ? raw.data : raw;
  if (!d || typeof d !== 'object') throw new Error('卡片里没有角色数据');
  const name = String(d.name || '').trim();
  if (!name) throw new Error('卡片没有角色名');
  return {
    name,
    description: htmlToText(d.description),
    personality: htmlToText(d.personality),
    scenario: htmlToText(d.scenario),
    first_mes: htmlToText(d.first_mes),
    mes_example: htmlToText(d.mes_example),
    system_prompt: htmlToText(d.system_prompt),
    post_history_instructions: htmlToText(d.post_history_instructions),
    creator_notes: htmlToText(d.creator_notes || d.creatorcomment || ''),
    creator: String(d.creator || ''),
    character_version: String(d.character_version || ''),
    tags: Array.isArray(d.tags) ? d.tags.map((t) => String(t)) : [],
    alternate_greetings: Array.isArray(d.alternate_greetings) ? d.alternate_greetings.map(htmlToText) : [],
    book: d.character_book && Array.isArray(d.character_book.entries) ? d.character_book.entries : [],
  };
}


// HTML → 可读纯文本：ST 卡的开场白/描述常带整段装饰 HTML（渐变框、details 折叠），
// Rincy 气泡按 markdown 渲染且会转义 HTML——原样塞进去就是一坨源码 + 溢出。
// 块级标签边界转换行，剥掉全部标签与样式，解常见实体，压掉多余空行。
function htmlToText(s) {
  let t = String(s || '');
  if (!/<[a-zA-Z!/][^>]*>/.test(t)) return t; // 没有 HTML 原样返回
  t = t
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<summary[^>]*>/gi, '\n')
    .replace(/<details[^>]*>/gi, '\n')
    .replace(/<hr[^>]*>/gi, '\n———\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/?(div|p|h[1-6]|li|tr|table|thead|tbody|details|summary|section|article|blockquote|font|span|b|i|u|em|strong)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/&hellip;/gi, '…')
    .replace(/[ \t]+/g, ' ');
  t = t.split('\n').map((l) => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return t;
}

// 入口：Buffer（PNG 或 JSON）→ 规整后的卡片对象
function parseCard(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const head = b.subarray(0, 64).toString('utf8').replace(/^\uFEFF/, '').trim();
  if (head.startsWith('{')) return normalizeCard(JSON.parse(b.toString('utf8')));
  const { chara, ccv3 } = parsePNG(b);
  const raw = ccv3 || chara;
  if (!raw) throw new Error('PNG 里没有内嵌角色卡（chara / ccv3 数据块）');
  return normalizeCard(b64ToJSON(raw));
}

module.exports = { parseCard, parsePNG, normalizeCard, b64ToJSON, htmlToText };
