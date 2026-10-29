// ---------- 全量备份（含 API 密钥等敏感内容，默认 AES-256-GCM 加密） ----------
// 格式：{ app:'rincy', kind:'full-backup', v:1, created, enc, [kdf/salt/iv/tag], data }
// enc:'aes-256-gcm' 时 data=base64(密文)，key=scrypt(password, salt, 32)；
// enc:'none' 时 data=明文对象（password 留空时）。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAGIC = { app: 'rincy', kind: 'full-backup', v: 1 };
const SKIP_FILES = new Set(['breakpoint.json']); // 瞬态断点不进备份

function collectBackup(dataDir) {
  let settings = null;
  try { settings = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')); } catch { /* 没有就 null */ }
  const agents = {};
  const agentsDir = path.join(dataDir, 'agents');
  let list = [];
  try { list = fs.readdirSync(agentsDir, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { /* 一个都没有 */ }
  for (const d of list) {
    const files = {};
    const walk = (rel) => {
      const full = path.join(agentsDir, d.name, rel);
      let ents = [];
      try { ents = fs.readdirSync(full, { withFileTypes: true }); } catch { return; }
      for (const ent of ents) {
        const r = rel ? rel + '/' + ent.name : ent.name;
        if (ent.isDirectory()) walk(r);
        else if (!SKIP_FILES.has(ent.name)) {
          try { files[r] = fs.readFileSync(path.join(full, ent.name), 'utf8'); } catch { /* 读不了就跳过 */ }
        }
      }
    };
    walk('');
    agents[d.name] = files;
  }
  return { settings, agents };
}

function seal(backup, password) {
  const created = new Date().toISOString();
  const payload = { settings: backup.settings, agents: backup.agents };
  if (!password) return { ...MAGIC, created, enc: 'none', data: payload };
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(String(password), salt, 32);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plain = Buffer.from(JSON.stringify(payload), 'utf8');
  const data = Buffer.concat([cipher.update(plain), cipher.final()]);
  return {
    ...MAGIC, created, enc: 'aes-256-gcm', kdf: 'scrypt',
    salt: salt.toString('base64'), iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64'),
  };
}

function open(envelope, password) {
  if (!envelope || envelope.app !== MAGIC.app || envelope.kind !== MAGIC.kind) throw new Error('BAD_FILE');
  if (envelope.enc === 'none') return envelope.data || { settings: null, agents: {} };
  if (envelope.enc !== 'aes-256-gcm') throw new Error('BAD_ENC');
  try {
    const salt = Buffer.from(envelope.salt, 'base64');
    const iv = Buffer.from(envelope.iv, 'base64');
    const key = crypto.scryptSync(String(password || ''), salt, 32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    const plain = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]);
    return JSON.parse(plain.toString('utf8'));
  } catch { throw new Error('BAD_PASS'); }
}

// 镜像式恢复：agents 目录整个换成备份里的；settings.json 整写
function restore(dataDir, payload) {
  let n = 0;
  const agentsDir = path.join(dataDir, 'agents');
  fs.mkdirSync(agentsDir, { recursive: true });
  for (const ent of fs.readdirSync(agentsDir, { withFileTypes: true })) {
    if (ent.isDirectory()) fs.rmSync(path.join(agentsDir, ent.name), { recursive: true, force: true });
  }
  for (const [id, files] of Object.entries(payload.agents || {})) {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) continue; // 目录名白名单，防路径穿越
    const base = path.join(agentsDir, id);
    for (const [rel, content] of Object.entries(files || {})) {
      const full = path.join(base, rel);
      if (full !== base && !full.startsWith(base + path.sep)) continue; // 防穿越
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, String(content), 'utf8');
    }
    n++;
  }
  if (payload.settings) {
    fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify(payload.settings, null, 2), 'utf8');
  }
  return n;
}

module.exports = { collectBackup, seal, open, restore };
