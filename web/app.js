// app.js — Rincy 前端
// 三屏布局（菜单/对话/调试）；调试屏每一项都对应后端真实参数，改动实时生效。
// 滑块 + 编辑框双向绑定；UI 只显示人话标签，参数名一个字不露。
'use strict';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);
const app = $('#app');

const state = {
  previewSet: null, // 颜色集预览中的 id（只临时应用，不落保存）
  agents: [], currentId: null, paramDefs: [], settings: null, params: {}, agent: null };

// ---------- i18n：.lang 语言包（内置 zh-CN/en-US + 用户导入） ----------
// 字典 = 当前语言覆盖 + en-US 打底；缺键回落英文，再回落键名。
// 纪律（用户定）：宁可裸英文，不能裸中文——英文界面绝不允许漏出中文。
const i18nState = { lang: 'zh-CN', dict: {}, base: {} };

function t(key, vars) {
  let s = i18nState.dict[key] !== undefined ? i18nState.dict[key] : (i18nState.base[key] !== undefined ? i18nState.base[key] : key);
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.split('{' + k + '}').join(String(v));
  return s;
}

async function loadLangDict(code) {
  i18nState.lang = code || 'zh-CN';
  const [cur, base] = await Promise.all([
    api('/api/langs/' + encodeURIComponent(i18nState.lang)).catch(() => ({ dict: {} })),
    api('/api/langs/en-US').catch(() => ({ dict: {} })), // 底座永远是英文：缺键漏英文不漏中文
  ]);
  i18nState.dict = cur.dict || {};
  i18nState.base = base.dict || {};
}

// 把字典铺到静态 DOM：data-i18n=文本 / data-i18n-ph=占位符 / data-i18n-title=悬停提示
function applyI18n() {
  document.documentElement.lang = i18nState.lang;
  $$('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  $$('[data-i18n-ph]').forEach((el) => { el.placeholder = t(el.dataset.i18nPh); });
  $$('[data-i18n-title]').forEach((el) => { el.title = t(el.dataset.i18nTitle); });
}

async function changeLanguage(code) {
  const { settings } = await api('/api/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ language: code }),
  });
  state.settings = settings;
  await loadLangDict(settings.language);
  applyI18n();
  renderLangList(); // 选项里的语言名要用新字典里的称呼
  await refreshAgents();
  if (state.agent) renderAgentModel();
}

function renderLangList() {
  const sel = $('#sel-lang');
  const current = (state.settings && state.settings.language) || 'zh-CN';
  api('/api/langs').then(({ langs }) => {
    sel.innerHTML = '';
    for (const l of langs) {
      const o = document.createElement('option');
      o.value = l.code;
      o.textContent = l.name + (l.custom ? ' ⭐' : '');
      sel.append(o);
    }
    sel.value = current;
  }).catch(() => {});
}

async function api(path, opts) {
  // 15 秒兜底：服务无响应（常见于应用被系统后台冻结）时快速失败并提示，
  // 绝不让 init 无声挂住、把整个界面卡成"点什么都不动"
  let ctrl = null, timer = null;
  if (typeof AbortController !== 'undefined') {
    ctrl = new AbortController();
    timer = setTimeout(function () { ctrl.abort(); }, 15000);
    opts = Object.assign({}, opts, { signal: ctrl.signal });
  }
  try {
    const res = await fetch(path, opts);
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || t('common.request_fail', { code: res.status }));
    return json;
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error(t('common.svc_no_reply'));
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ---------- 折叠交互（状态存 localStorage，刷新保持） ----------
function isNarrow() { return window.matchMedia('(max-width: 767px)').matches; }

function setMenu(open, persist = true) {
  app.classList.toggle('menu-open', open);
  $('#btn-menu-arrow').textContent = open ? '‹' : '›';
  if (persist) saveState();
  syncOverlay();
}
function setDebug(open, persist = true) {
  app.classList.toggle('debug-open', open);
  if (persist) saveState();
  syncOverlay();
}
// 手机端互斥：开一个抽屉时另一个自动关
function openMenu() { setMenu(true); if (isNarrow()) setDebug(false); }
function openDebug() { setDebug(true); if (isNarrow()) setMenu(false); }

// 手机端：任一抽屉打开就显示遮罩（盖住对话屏），全关则隐藏
function syncOverlay() {
  const open = app.classList.contains('menu-open') || app.classList.contains('debug-open');
  $('#overlay').hidden = !(isNarrow() && open);
}

function saveState() {
  localStorage.setItem('rincy-ui', JSON.stringify({
    menuOpen: app.classList.contains('menu-open'),
    debugOpen: app.classList.contains('debug-open'),
  }));
}

function loadState() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('rincy-ui') || 'null'); } catch { saved = null; }
  const menuOpen = typeof (saved && saved.menuOpen) === 'boolean' ? saved.menuOpen : false;
  const debugOpen = typeof (saved && saved.debugOpen) === 'boolean' ? saved.debugOpen : false;
  setMenu(menuOpen, false);
  setDebug(debugOpen, false);
}

// 聊天头小头像：有 PNG 卡头像显示图片，否则藏掉（只留文字标题）
function syncChatAva(agent) {
  const cav = $('#chat-ava');
  if (!cav) return;
  if (agent && agent.has_avatar) {
    cav.innerHTML = '<img src="/api/agents/' + encodeURIComponent(agent.id) + '/avatar?v=1" alt="">';
    cav.hidden = false;
  } else { cav.hidden = true; cav.innerHTML = ''; }
}

// ---------- 菜单屏：智能体列表（头像 + 名字 + 状态小圆点） ----------
function renderAgents() {
  const list = $('#agent-list');
  list.innerHTML = '';
  if (!state.agents.length) {
    const empty = document.createElement('div');
    empty.className = 'menu-empty';
    empty.textContent = t('menu.empty');
    list.append(empty);
  }
  // 元灵（内置）置顶，其余按创建时间倒序（后端已排好）
  const sorted = [...state.agents].sort((a, b) => (b.builtin ? 1 : 0) - (a.builtin ? 1 : 0));
  for (const a of sorted) {
    const item = document.createElement('button');
    item.className = 'agent-item' + (a.id === state.currentId ? ' active' : '');

    const avatar = document.createElement('span');
    avatar.className = 'avatar';
    if (a.has_avatar) {
      const im = document.createElement('img');
      im.src = `/api/agents/${a.id}/avatar?v=1`;
      im.alt = '';
      avatar.prepend(im);
    } else avatar.textContent = a.name.slice(0, 1);
    const dot = document.createElement('span');
    dot.className = 'dot dot-ok'; // 绿色 = 正常
    avatar.append(dot);

    const name = document.createElement('span');
    name.className = 'agent-name';
    name.textContent = a.name;

    item.append(avatar, name);

    if (a.builtin) {
      const badge = document.createElement('span');
      badge.className = 'builtin-badge';
      badge.textContent = t('menu.builtin_badge');
      item.append(badge);
    }

    const expBtn = document.createElement('button');
    expBtn.className = 'icon-btn small';
    expBtn.style.marginLeft = 'auto';
    expBtn.textContent = '↓';
    expBtn.title = t('common.export_agent');
    expBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openExportDialog(a.id);
    });
    item.append(expBtn);

    // 交接期标记：一键完成交接（折一行进记忆并移除说明）
    if (a.handover) {
      const hoBtn = document.createElement('button');
      hoBtn.className = 'icon-btn small';
      hoBtn.textContent = '✓';
      hoBtn.title = t('exp.complete');
      hoBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          await api('/api/agents/handover-complete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agentId: a.id }) });
          toast(t('exp.done'));
          refreshAgents();
        } catch (err) { alert(err.message); }
      });
      item.append(hoBtn);
    }

    // 元灵不能删（后端也会拒绝），只有普通智能体显示删除按钮
    if (!a.builtin) {
      const delBtn = document.createElement('button');
      delBtn.className = 'icon-btn small del-agent';
      delBtn.textContent = '×';
      delBtn.title = t('common.delete_agent_title');
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteAgentItem(a).catch((err) => alert(err.message));
      });
      item.append(delBtn);
    }

    item.addEventListener('click', () => selectAgent(a.id).catch((e) => alert(e.message)));
    list.append(item);
  }
}

async function deleteAgentItem(a) {
  if (!confirm(t('common.confirm_delete_agent', { name: a.name }))) return;
  const rec = streams.get(a.id);
  if (rec && !rec.finished) { rec.stopRequested = true; if (rec.abort) rec.abort.abort(); streams.delete(a.id); }
  await api('/api/agents/' + encodeURIComponent(a.id), { method: 'DELETE' });
  await refreshAgents();
  if (state.currentId === a.id) {
    state.currentId = null;
    state.agent = null;
    $('#chat-title').textContent = '';
    const cav = $('#chat-ava'); if (cav) { cav.hidden = true; cav.innerHTML = ''; }
    $('#chat-messages').innerHTML = '';
    const next = [...state.agents].sort((x, y) => (y.builtin ? 1 : 0) - (x.builtin ? 1 : 0))[0];
    if (next) await selectAgent(next.id);
  }
}

// ---------- 智能体选择与调试屏渲染 ----------
async function selectAgent(id) {
  state.currentId = id;
  const [{ agent }, { settings }] = await Promise.all([api(`/api/agents/${id}`), api('/api/settings')]);
  state.settings = settings;
  state.agent = agent;
  state.params = agent.params || {};
  $('#chat-title').textContent = agent.name;
  syncChatAva(agent);
  renderAgents();
  renderSliders();
  renderSwitches(agent);
  renderQuickToggles();
  renderChoices(agent);
  renderTextFields(agent);
  renderCatchphrases(agent.catchphrases || []);
  renderAgentModel();
  await loadWorld();
  await loadHistory();
  loadUsage();
  loadSudoPending();
}

// ---------- 滑块 + 编辑框双向绑定（改动实时生效，不点保存） ----------
let saveTimer = null;
function queueParamSave(name, value) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (!state.currentId) return;
    try {
      const { agent } = await api(`/api/agents/${state.currentId}/params`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [name]: Number(value) }),
      });
      state.params = agent.params;
    } catch (e) { console.error(e.message); }
  }, 300);
}

function renderSliders() {
  for (const p of state.paramDefs) {
    const els = $$(`[data-param="${p.name}"]`);
    if (!els.length) continue;
    for (const el of els) {
      el.min = p.min; el.max = p.max; el.step = p.step;
      el.value = state.params[p.name] !== undefined ? state.params[p.name] : p.def;
    }
  }
}

function bindSliders() {
  for (const p of state.paramDefs) {
    const slider = document.querySelector(`input[type="range"][data-param="${p.name}"]`);
    const num = document.querySelector(`input[type="number"][data-param="${p.name}"]`);
    if (!slider || !num) continue;

    const fmt = (v) => (Number(slider.step) < 1 ? Number(v).toFixed(2) : String(Math.round(v)));

    // 双向绑定：滑块拖动 → 编辑框同步；编辑框输入 → 滑块同步（越界拉回）
    slider.addEventListener('input', () => { num.value = fmt(slider.value); });
    num.addEventListener('input', () => {
      let v = Number(num.value);
      if (!Number.isFinite(v)) return;
      v = Math.min(Number(slider.max), Math.max(Number(slider.min), v));
      slider.value = v;
    });

    // 松手记一条设定历史（300ms 防抖，拖完只加一条）
    let recordTimer = null;
    const record = () => {
      clearTimeout(recordTimer);
      recordTimer = setTimeout(() => {
        const mid = (Number(slider.min) + Number(slider.max)) / 2;
        const word = Number(slider.value) >= mid
          ? t('param.' + p.name + '.right')
          : t('param.' + p.name + '.left');
        addHistory(t('common.just_now'), t('hist.param_set', { label: t('param.' + p.name + '.label'), word }));
      }, 300);
    };
    slider.addEventListener('change', () => { queueParamSave(p.name, slider.value); record(); });
    num.addEventListener('change', () => { queueParamSave(p.name, num.value); record(); });
  }
}

// ---------- 开关（孟婆 / 权限） ----------
function renderSwitches(agent) {
  $('#sw-mengpo').checked = (agent.memory_warden && agent.memory_warden.enabled) === true;
  $('#speed-row').hidden = !$('#sw-mengpo').checked; // 孟婆关闭时遗忘速度不显示
  $('#sel-speed').value = (agent.memory_warden && agent.memory_warden.speed) || 'standard';
  $('#sw-self-edit').checked = (agent.soul && agent.soul.self_edit) === true;
  $('#sel-sudo').value = agent.sudo === true ? 'allow' : (agent.sudo === 'allow' || agent.sudo === 'ask' ? agent.sudo : 'deny');
  $('#sw-history-visible').checked = (agent.history && agent.history.visible) !== false;
  $('#sw-deep-think').checked = !(agent.thinking && agent.thinking.enabled === false);
  $('#sw-web-search').checked = !!(agent.websearch && agent.websearch.enabled === true);
  const rm = $('#btn-reset-metasoul'); if (rm) rm.hidden = !agent.builtin; // 只有元灵显示重置
  const db = $('#btn-del-agent'); if (db) db.hidden = !!agent.builtin; // 元灵不能删
}

// 聊天框下方的快速开关（与抽屉里的开关同一份状态：agent.thinking/websearch）
function renderQuickToggles() {
  const a = state.agent;
  const think = $('#qt-think'), web = $('#qt-web');
  if (!a) { if (think) think.hidden = true; if (web) web.hidden = true; return; }
  if (think) { think.hidden = false; think.classList.toggle('on', !(a.thinking && a.thinking.enabled === false)); }
  if (web) { web.hidden = false; web.classList.toggle('on', !!(a.websearch && a.websearch.enabled === true)); }
}
function bindSwitches() {
  $('#sw-mengpo').addEventListener('change', async () => {
    $('#speed-row').hidden = !$('#sw-mengpo').checked;
    if (!state.currentId) return;
    try {
      const { agent } = await api(`/api/agents/${state.currentId}/memory-warden`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: $('#sw-mengpo').checked }),
      });
      addHistory(t('common.just_now'), t($('#sw-mengpo').checked ? 'memory.warden.on' : 'memory.warden.off'));
      state.params = agent.params;
    } catch (e) { alert(e.message); }
  });
  $('#sel-speed').addEventListener('change', async () => {
    if (!state.currentId) return;
    try {
      await api(`/api/agents/${state.currentId}/memory-warden`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ speed: $('#sel-speed').value }),
      });
      addHistory(t('common.just_now'), t('memory.speed_set', { word: t('memory.speed.' + $('#sel-speed').value) }));
    } catch (e) { alert(e.message); }
  });
  $('#sw-web-search').addEventListener('change', async () => {
    if (!state.currentId) return;
    try {
      const { agent } = await api(`/api/agents/${state.currentId}/flags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ web_search: $('#sw-web-search').checked }),
      });
      state.agent = agent;
      addHistory(t('common.just_now'), t('perm.web_search'));
    } catch (e) { alert(e.message); }
  });
  $('#sel-sudo').addEventListener('change', async () => {
    if (!state.currentId) return;
    const lv = $('#sel-sudo').value;
    try {
      const { agent } = await api(`/api/agents/${state.currentId}/flags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sudo: lv }),
      });
      state.agent = agent;
      if (lv !== 'deny') toast(t('perm.sudo_on'));
    } catch (e) { alert(e.message); }
  });
  $('#sw-deep-think').addEventListener('change', async () => {
    if (!state.currentId) return;
    try {
      const { agent } = await api(`/api/agents/${state.currentId}/flags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deep_think: $('#sw-deep-think').checked }),
      });
      state.agent = agent;
      addHistory(t('common.just_now'), t($('#sw-deep-think').checked ? 'perm.deep_think' : 'perm.deep_think'));
    } catch (e) { alert(e.message); }
  });
  $('#sw-self-edit').addEventListener('change', async () => {
    if (!state.currentId) return;
    try {
      await api(`/api/agents/${state.currentId}/flags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ self_edit: $('#sw-self-edit').checked }),
      });
      addHistory(t('common.just_now'), t($('#sw-self-edit').checked ? 'behavior.self_edit.on' : 'behavior.self_edit.off'));
    } catch (e) { alert(e.message); }
  });
  $('#sw-history-visible').addEventListener('change', async () => {
    if (!state.currentId) return;
    try {
      await api(`/api/agents/${state.currentId}/flags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ history_visible: $('#sw-history-visible').checked }),
      });
    } catch (e) { alert(e.message); }
  });
}

// ---------- 三档选择（行为：表情/主动提问/回答格式） ----------
function renderChoices(agent) {
  const b = agent.behavior || {};
  $$('[data-behavior]').forEach((row) => {
    const key = row.dataset.behavior;
    row.querySelectorAll('.tag-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.value === (b[key] !== undefined ? b[key] : ''));
    });
  });
}

function bindChoices() {
  $$('[data-behavior]').forEach((row) => {
    const key = row.dataset.behavior;
    row.querySelectorAll('.tag-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        row.querySelectorAll('.tag-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        if (!state.currentId) return;
        try {
          await api(`/api/agents/${state.currentId}/behavior`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ [key]: btn.dataset.value }),
          });
          addHistory(t('common.just_now'), t('behavior.changed', { field: row.previousElementSibling ? row.previousElementSibling.textContent : key, value: btn.textContent }));
        } catch (e) { alert(e.message); }
      });
    });
  });
}

// ---------- 口头禅（添加后显示为可删除标签；写进人设文件） ----------
function renderCatchphrases(list) {
  const box = $('#catch-tags');
  box.innerHTML = '';
  for (const phrase of list) {
    const chip = document.createElement('span');
    chip.className = 'tag-chip';
    const label = document.createElement('span');
    label.textContent = phrase;
    const del = document.createElement('button');
    del.textContent = '×';
    del.title = t('common.delete');
    del.addEventListener('click', async () => {
      if (!state.currentId) return;
      try {
        const { agent } = await api(`/api/agents/${state.currentId}/catchphrases`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'remove', text: phrase }),
        });
        renderCatchphrases(agent.catchphrases || []);
      } catch (e) { alert(e.message); }
    });
    chip.append(label, del);
    box.append(chip);
  }
}

async function addCatchphrase() {
  const input = $('#catch-input');
  const text = input.value.trim();
  if (!text || !state.currentId) return;
  try {
    const { agent } = await api(`/api/agents/${state.currentId}/catchphrases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'add', text }),
    });
    input.value = '';
    renderCatchphrases(agent.catchphrases || []);
  } catch (e) { alert(e.message); }
}

// ---------- 文字配置（身份/说话方式/行为文本域） ----------
// blur 时保存（打字不下发），保存成功在字段旁闪一下"已保存"
const textFieldToAgentKey = {
  name: 'name',
  description: 'description',
  soul: 'soul_profile',
  address_user: 'address_user',
  speech_style: 'speech_style',
  taboo: 'taboo',
  extra_requirements: 'extra_requirements',
};

function renderTextFields(agent) {
  const a = agent || {};
  const v = {
    name: a.name || '',
    description: a.description || '',
    soul: a.soul_profile || '',
    address_user: a.address_user || '',
    speech_style: a.speech_style || '',
    taboo: a.taboo || '',
    extra_requirements: a.extra_requirements || '',
    prompt_custom: a.prompt_custom || '',
    post_prompt: a.post_prompt || '',
  };
  $$('[data-textfield]').forEach((el) => {
    const k = el.dataset.textfield;
    if (k in v) el.value = v[k];
  });
  syncPromptPreset(a);
  // 调试屏信息栏：同一份 agent.json 资料（name/description），与设定区输入框保持同步
  const dn = $('#dbg-name'), dd = $('#dbg-desc');
  if (dn) dn.value = a.name || '';
  if (dd) dd.value = a.description || '';
}

function flashSaved(el) {
  const hint = (el.closest('.field') && el.closest('.field').querySelector('.saved-hint'));
  if (!hint) return;
  hint.textContent = t('common.saved');
  clearTimeout(hint._t);
  hint._t = setTimeout(() => { hint.textContent = ''; }, 1500);
}

function bindTextField(el) {
  el.addEventListener('blur', async () => {
    if (!state.currentId) { flashSaved(el); return; }
    const field = el.dataset.textfield;
    try {
      const { agent } = await api(`/api/agents/${state.currentId}/text-fields`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ field, value: el.value }),
      });
      state.agent = agent;
      state.agents = state.agents
        .map((x) => (x.id === agent.id ? agent : x))
        .filter(Boolean);
      // 改名字：菜单列表 + 对话标题立即刷新，不等切智能体
      if (field === 'name') {
        $('#chat-title').textContent = agent.name;
        syncChatAva(agent);
        renderAgents();
      }
      flashSaved(el);
    } catch (e) { alert(e.message); }
  });
}

function bindTextFields() {
  $$('[data-textfield]').forEach(bindTextField);
}

// ---------- 提示词：预设下拉 ----------
let promptPresets = [];

async function loadPromptPresets() {
  const sel = $('#sel-prompt-preset');
  if (!sel) return;
  try {
    const d = await api('/api/prompts');
    promptPresets = (d && d.presets) || [];
  } catch { promptPresets = []; }
  sel.innerHTML = '';
  for (const p of promptPresets) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.name;
    sel.append(o);
  }
  sel.onchange = async () => {
    if (!state.currentId) return;
    try {
      const { agent } = await api(`/api/agents/${state.currentId}/prompt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preset: sel.value }),
      });
      state.agent = agent;
      state.agents = state.agents.map((x) => (x.id === agent.id ? agent : x)).filter(Boolean);
      showPromptPresetDesc(sel.value);
      toast(t('common.saved'));
    } catch (e) { alert(e.message); }
  };
}

function showPromptPresetDesc(id) {
  const el = $('#prompt-preset-desc');
  if (!el) return;
  const p = promptPresets.find((x) => x.id === id);
  el.textContent = p ? (p.desc || '') : '';
}

function syncPromptPreset(agent) {
  const sel = $('#sel-prompt-preset');
  if (!sel) return;
  const cur = (agent && agent.prompt_preset) || 'classic';
  if (!sel.options.length && promptPresets.length) {
    sel.innerHTML = '';
    for (const p of promptPresets) {
      const o = document.createElement('option');
      o.value = p.id;
      o.textContent = p.name;
      sel.append(o);
    }
  }
  sel.value = cur;
  showPromptPresetDesc(cur);
}

// ---------- 系统：当前对话选用的模型（模型库在全局设置里管理） ----------
function renderAgentModel() {
  const sel = $('#sel-agent-model');
  sel.innerHTML = '';
  const models = (state.settings && state.settings.models) || [];
  if (!models.length) {
    const o = document.createElement('option');
    o.value = ''; o.textContent = t('system.model_empty');
    sel.append(o);
  } else {
    const provMap = new Map(((state.settings && state.settings.providers) || []).map((p) => [p.id, p]));
    for (const m of models) {
      const o = document.createElement('option');
      o.value = m.id;
      const p = provMap.get(m.providerId);
      o.textContent = (p ? p.name + ' · ' : '') + (m.name || m.model || m.id);
      sel.append(o);
    }
  }
  sel.value = (state.agent && state.agent.model_id) || '';
  // 元灵没显式选模型时，后端会自动继承模型库里第一个可用模型——如实显示
  if ((state.agent && state.agent.builtin) && !(state.agent && state.agent.model_id) && models.length) {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = t('system.model_auto');
    sel.append(o);
    sel.value = '';
  }
}

function bindAgentModel() {
  $('#sel-agent-model').addEventListener('change', async () => {
    if (!state.currentId) return;
    try {
      const { agent } = await api(`/api/agents/${state.currentId}/model`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId: $('#sel-agent-model').value }),
      });
      state.agent = agent;
    } catch (e) { alert(e.message); }
  });
}

// ---------- 颜色集（color set）：主题色的升级形态 ----------
// 一个颜色集 = 一整束颜色变量（背景/面板/文本/边框/主色），相当于一个 class。
// 每套必须给全 8 个核心变量——切换时整束覆盖，绝不残留上一套的颜色。
// 午夜/樱花由此从 CSS 主题转正为内置颜色集；CSS 主题则退居框样式/布局层。
const COLOR_SETS = {
  'rin-warmgray-light': {
    name: 'Rin WarmGray Light',
    vars: {
      '--bg-base': '#ffffff', '--bg-panel': '#f9fafb',
      '--label-primary': '#0f1115', '--label-secondary': '#61666b', '--label-tertiary': '#81858c',
      '--border-light': 'rgba(0,0,0,.06)', '--border-medium': 'rgba(0,0,0,.12)',
      '--accent': '#544d4c',
    },
  },
  'rin-warmgray-dark': {
    name: 'Rin WarmGray Dark',
    vars: {
      '--bg-base': '#171614', '--bg-panel': '#201e1b',
      '--label-primary': '#e8e4df', '--label-secondary': '#a39d95', '--label-tertiary': '#6f6a63',
      '--border-light': 'rgba(255,255,255,.07)', '--border-medium': 'rgba(255,255,255,.14)',
      '--accent': '#8a7f76',
    },
  },
  'midnight': {
    name: 'midnight',
    vars: {
      '--bg-base': '#0b1020', '--bg-panel': '#131a2e',
      '--label-primary': '#e6ebff', '--label-secondary': '#9aa7d0', '--label-tertiary': '#5f6c96',
      '--border-light': '#232c47', '--border-medium': '#35406b',
      '--accent': '#7c8cff',
    },
  },
  // theSift —— 取自《我的世界》2027 年新维度「筛界 / The Sift」的配色。
  // 八支颜色对应维度里的实体元素（依 Minecraft Wiki: The Sift）：
  //   Sift stone  深青岩石  #30605B / #5F8E8B   → 正文、次要文本（石头当字）
  //   Sift dirt   深粉泥土  #A94C59 / #BF8C90   → 主色、深描边（泥土当主色）
  //   Sift grass  鲑粉草地  #F77789 / #EFA3A8   → 淡描边、状态告警点
  //   高空雾霭              #AABCCF             → 辅助文本
  //   天蓝                  #73B8E8             → 底色（用户指定；非图中天空色，
  //                                               图中天空/雾气实为 #AABCCF）
  'theSift': {
    name: 'theSift',
    vars: {
      '--bg-base': '#73B8E8',                  // 天蓝当底色
      '--bg-panel': '#EDF2F7',                 // 冷调浅面板：气泡/卡片仍保持易读
      // 底色定成天蓝后，石头色压在它上面只有 2.8:1，看不清，
      // 所以正文/次要/辅助各压暗一档（仍是同一支石头色的延伸）。
      '--label-primary': '#1E403C',            // 筛界石压暗：正文（底色上 5.26:1 AA）
      '--label-secondary': '#2F5E59',          // 筛界石：次要文本（3.4:1）
      '--label-tertiary': '#3A6862',           // 筛界石浅档：辅助文本（2.9:1）
      '--border-light': 'rgba(247,119,137,.14)',  // 筛界草淡描边
      '--border-medium': 'rgba(191,140,144,.32)', // 筛界土深描边
      '--accent': '#A94C59',                   // 筛界土做主色（白字 5.43:1 AA）
      '--dot-ok': '#5F8E8B',                   // 筛界石亮面
      '--dot-warn': '#EFA3A8',                 // 浅鲑粉草
      '--dot-err': '#A94C59',                  // 筛界土
      '--dot-run': '#73B8E8',                  // 天蓝
    },
  },
  // chatGreen：微信那套绿 —— 聊天底色 #EDEDED、主色 #07C160、灰 #BFBFBF
  'chatGreen': {
    name: 'chatGreen',
    vars: {
      '--bg-base': '#EDEDED',
      '--bg-panel': '#F7F7F7',
      '--label-primary': '#222222',
      '--label-secondary': '#666666',
      '--label-tertiary': '#BFBFBF',
      '--border-light': 'rgba(0,0,0,.06)',
      '--border-medium': '#BFBFBF',
      '--accent': '#07C160',
      '--dot-ok': '#07C160',
      '--dot-run': '#07C160',
    },
  },
  // shadowOf：用户指定的琥珀暗影四色 —— 纯黑底、暗金棕面板、琥珀主色、暖米文本
  'shadowOf': {
    name: 'shadowOf',
    vars: {
      '--bg-base': '#000000', '--bg-panel': '#131105',
      '--label-primary': '#FFD9AF', '--label-secondary': '#b3987b', '--label-tertiary': '#7a6853',
      '--border-light': '#26220d', '--border-medium': '#4F4800',
      '--accent': '#B86600',
    },
  },
  // snow：黑白打底 + 饱和度阶梯的浅蓝 —— 冷白面板、蓝灰文本、饱和天蓝主色
  'snow': {
    name: 'snow',
    vars: {
      '--bg-base': '#ffffff', '--bg-panel': '#f3f7fb',
      '--label-primary': '#0c1117', '--label-secondary': '#3d4c5c', '--label-tertiary': '#8296a9',
      '--border-light': '#e8eef4', '--border-medium': '#d3dfe9',
      '--accent': '#2e7fd6',
    },
  },
  'sakura': {
    name: 'sakura',
    vars: {
      '--bg-base': '#fff7f9', '--bg-panel': '#fdeef2',
      '--label-primary': '#43302e', '--label-secondary': '#8c6f6d', '--label-tertiary': '#b39a98',
      '--border-light': 'rgba(180,110,120,.14)', '--border-medium': 'rgba(180,110,120,.26)',
      '--accent': '#e2698b',
    },
  },
};
const DEFAULT_SET = 'rin-warmgray-light';
// 旧预设色板的颜色保留为"自定义主色"，迁移时不丢
const LEGACY_ACCENTS = { default: '#6366f1', ocean: '#0ea5e9', forest: '#10b981', sunset: '#f59e0b', rose: '#ec4899', warmgray: '#544d4c' };

function findColorSet(id) {
  if (COLOR_SETS[id]) return COLOR_SETS[id];
  const customs = (state.settings && state.settings.theme && state.settings.theme.custom_sets) || [];
  const hit = customs.find((c) => c && c.id === id);
  return hit ? { name: hit.name, vars: hit.vars } : null;
}

function applyTheme(theme) {
  const th = theme || {};
  const set = findColorSet(th.set) || COLOR_SETS[DEFAULT_SET];
  const vars = { ...set.vars };
  // 自定义主色：只覆盖 accent，其余颜色仍来自颜色集
  if (th.accent) vars['--accent'] = th.accent;
  for (const k of Object.keys(vars)) document.documentElement.style.setProperty(k, vars[k]);
}

// ---------- CSS 主题（.css 导入，选择即时生效） ----------
async function applyCssTheme(name) {
  const el = document.getElementById('custom-theme');
  if (!name) { if (el) el.remove(); return; }
  try {
    // 主题 CSS 是动态拉的，不带 ?v= 的话浏览器会拿旧缓存
    // （1.13.0 新增 pixel 主题时踩过：改了主题样式却看不到变化）。
    const res = await fetch('/api/themes/' + encodeURIComponent(name) + '/raw?v=' + encodeURIComponent(window.__RINCY_PAYLOAD_VERSION__ || 'dev'));
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const css = await res.text();
    let style = el;
    if (!style) { style = document.createElement('style'); style.id = 'custom-theme'; document.head.append(style); }
    style.textContent = css;
  } catch { if (el) el.remove(); }
}

async function renderCssThemeList() {
  const sel = $('#sel-css-theme');
  try {
    const { themes, current } = await api('/api/themes');
    sel.innerHTML = '';
    const none = document.createElement('option');
    none.value = ''; none.textContent = t('settings.no_css');
    sel.append(none);
    for (const th of themes) {
      const o = document.createElement('option');
      o.value = th.name;
      o.textContent = th.name + (th.custom ? ' ⭐' : '');
      sel.append(o);
    }
    sel.value = current || '';
  } catch { /* 列表拉不到就不动 */ }
  refreshThemeResources();
}

// 删除自定义 CSS 主题（内置主题不可删）：确认后调 DELETE，当前主题被删则回落
async function deleteCssTheme() {
  const sel = $('#sel-css-theme');
  const name = sel ? sel.value : '';
  if (!name) return;
  const opt = sel.selectedOptions[0];
  if (opt && !opt.textContent.includes('⭐')) { toast(t('settings.css_builtin_nodelete'), { err: true }); return; }
  if (!confirm(t('settings.css_del_confirm', { name }))) return;
  try {
    await api('/api/themes/' + encodeURIComponent(name), { method: 'DELETE' });
    toast(t('settings.css_del_ok', { name }));
    const st = (state.settings && state.settings.theme) || {};
    if (st.css_name === name) {
      await reloadSettings();
      applyCssTheme('');
    }
    await renderCssThemeList();
  } catch (e) { toast(t('common.delete_fail', { e: e.message }), { err: true }); }
}

// ---- 主题外部资源（字体等）----
// 主题在 CSS 开头用 @rincy-resource 声明需要什么、从哪下载；
// 这里查一下缺不缺，缺了在设置栏提示，并给「下载」「导入」两个按钮。
async function refreshThemeResources() {
  const box = $('#theme-res-box');
  const msg = $('#theme-res-msg');
  const sel = $('#sel-css-theme');
  if (!box || !msg || !sel) return;
  const name = sel.value;
  if (!name) { box.hidden = true; state.themeMissing = []; return; }
  let data = null;
  try { data = await api('/api/themes/' + encodeURIComponent(name) + '/resources'); } catch { return; }
  const missing = ((data && data.resources) || []).filter((r) => !r.present);
  state.themeMissing = missing;
  if (!missing.length) { box.hidden = true; return; }
  msg.textContent = t('settings.theme_res_missing', { names: missing.map((r) => r.name).join('、') });
  box.hidden = false;
}

// ── 外部资源管理：列出 / 更换 / 删除 / 添加 ──
async function openResMgr() {
  $('#res-mgr-dialog').showModal();
  await renderResMgrList();
}

async function renderResMgrList() {
  const box = $('#res-mgr-list');
  if (!box) return;
  box.innerHTML = '';
  let items = [];
  try { items = (await api('/api/resources')).resources || []; } catch (e) { box.textContent = e.message; return; }
  if (!items.length) { box.textContent = t('resmgr.empty'); return; }
  const fmt = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1024).toFixed(1) + ' KB';
  for (const r of items) {
    const row = document.createElement('div');
    row.className = 'model-item';
    const info = document.createElement('div');
    info.className = 'model-info';
    const nm = document.createElement('div');
    nm.className = 'model-name';
    nm.textContent = r.name;
    const sub = document.createElement('div');
    sub.className = 'model-sub';
    sub.textContent = fmt(r.size);
    info.append(nm, sub);
    // 更换：导入同名文件覆盖
    const rep = document.createElement('button');
    rep.className = 'icon-btn'; rep.style.marginLeft = 'auto'; rep.textContent = '⇄'; rep.title = t('resmgr.replace');
    rep.addEventListener('click', () => pickResMgrFile(r.name));
    const del = document.createElement('button');
    del.className = 'icon-btn'; del.textContent = '×'; del.title = t('common.delete');
    del.addEventListener('click', async () => {
      if (!confirm(t('resmgr.del_confirm', { name: r.name }))) return;
      try {
        await api('/api/themes/resources/' + encodeURIComponent(r.name), { method: 'DELETE' });
        toast(t('resmgr.deleted', { name: r.name }));
        await renderResMgrList();
        refreshThemeResources();
      } catch (e) { alert(e.message); }
    });
    row.append(info, rep, del);
    box.append(row);
  }
}

// 选文件 → POST import（name 指定目标名：更换同名资源 or 新增）
function pickResMgrFile(targetName) {
  const input = $('#res-mgr-file');
  input.value = '';
  input.onchange = async () => {
    const f = input.files && input.files[0];
    if (!f) return;
    const fd = new FormData();
    if (targetName) fd.append('name', targetName);
    fd.append('file', f, f.name);
    try {
      const r = await api('/api/themes/resources/import', { method: 'POST', body: fd });
      toast(t('resmgr.saved', { name: (r && r.name) || f.name }));
      await renderResMgrList();
      refreshThemeResources();
    } catch (e) { toast(t('resmgr.failed', { msg: e.message }), { err: true }); }
  };
  input.click();
}

// 下载外部资源前先确认：把资源名和下载链接摆出来给用户看（安全考虑）
function openResourceDownloadConfirm(res) {
  return new Promise((resolve) => {
    const dlg = $('#res-download-dialog');
    const info = $('#res-download-info');
    if (!dlg || !info) { resolve(true); return; }
    info.textContent = '';
    const addLine = (cls, text) => {
      const d = document.createElement('div');
      d.className = cls;
      d.textContent = text;   // 不用 innerHTML：资源名/URL 来自 CSS 文件，可能带恶意内容
      info.appendChild(d);
    };
    addLine('res-line-name', t('settings.theme_res_confirm_name', { name: res.name }));
    for (const u of (res.urls || [])) addLine('res-line-url', u);
    if (res.license) addLine('res-line-meta', t('settings.theme_res_confirm_license', { license: res.license }));
    if (res.note) addLine('res-line-meta', t('settings.theme_res_confirm_note', { note: res.note }));
    addLine('res-line-meta', t('settings.theme_res_confirm_hint'));

    const ok = $('#btn-res-download-ok');
    const cancel = $('#btn-res-download-cancel');
    const done = (v) => {
      ok.removeEventListener('click', onOk);
      cancel.removeEventListener('click', onCancel);
      dlg.removeEventListener('close', onCancel);
      resolve(v);
    };
    // 先 resolve 再 close：close 会触发 'close' 事件，会被当成取消
    const onOk = () => { done(true); dlg.close(); };
    const onCancel = () => { done(false); };
    ok.addEventListener('click', onOk);
    cancel.addEventListener('click', onCancel);
    dlg.addEventListener('close', onCancel);
    dlg.showModal();
  });
}

async function downloadThemeResource() {
  let missing = (state.themeMissing || []);
  if (!missing.length) {
    // 不依赖调用顺序：自己再查一次缺什么
    try {
      const name = $('#sel-css-theme').value;
      if (name) {
        const d = await api('/api/themes/' + encodeURIComponent(name) + '/resources');
        missing = ((d && d.resources) || []).filter((r) => !r.present);
        state.themeMissing = missing;
      }
    } catch { /* 查不到就按没有处理 */ }
  }
  const withUrl = missing.find((r) => (r.urls || []).length);
  if (!withUrl) { toast(t('settings.theme_res_no_url'), { err: true }); return; }
  // 安全：下载前把资源名和链接摆出来，用户确认了才下
  const ok = await openResourceDownloadConfirm(withUrl);
  if (!ok) return;
  toast(t('settings.theme_res_downloading', { name: withUrl.name }));
  try {
    await api('/api/themes/resources/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: withUrl.name, theme: $('#sel-css-theme').value }),
    });
    toast(t('settings.theme_res_ok', { name: withUrl.name }));
    await refreshThemeResources();
  } catch (e) {
    toast(t('settings.theme_res_failed', { msg: e.message }), { err: true });
  }
}

async function importThemeResource(file) {
  const missing = (state.themeMissing || []);
  const target = missing[0];
  if (!target) return;
  const fd = new FormData();
  fd.append('name', target.name);
  fd.append('file', file, file.name);
  try {
    await api('/api/themes/resources/import', { method: 'POST', body: fd });
    toast(t('settings.theme_res_ok', { name: target.name }));
    await refreshThemeResources();
  } catch (e) {
    toast(t('settings.theme_res_failed', { msg: e.message }), { err: true });
  }
}

function saveCssTheme(name) {
  const curTheme = (state.settings && state.settings.theme) || {};
  api('/api/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ theme: { ...curTheme, css_name: name } }),
  }).then(async ({ settings }) => {
    state.settings = settings;
    await applyCssTheme(name);
    await renderCssThemeList();
  }).catch((e) => alert(e.message));
}

async function uploadFile(url, file) {
  const fd = new FormData();
  fd.append('file', file);
  const res = await fetch(url, { method: 'POST', body: fd });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || ('HTTP ' + res.status));
  return json;
}

function bindLangAndCssTheme() {
  $('#sel-lang').addEventListener('change', () => changeLanguage($('#sel-lang').value).catch((e) => alert(e.message)));
  $('#btn-import-lang').addEventListener('click', () => $('#import-lang-file').click());
  $('#import-lang-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const { code } = await uploadFile('/api/langs/import', file);
      await renderLangList();
      await changeLanguage(code); // 导入即切换，立见效果
      toast(t('common.import_ok', { n: 1 }));
    } catch (err) { alert(t('common.import_fail', { e: err.message })); }
    e.target.value = '';
  });
  $('#sel-css-theme').addEventListener('change', () => saveCssTheme($('#sel-css-theme').value));
  // 主题换完/导入完都重新看一眼缺不缺资源
  $('#sel-css-theme').addEventListener('change', () => setTimeout(refreshThemeResources, 300));
  $('#btn-import-theme').addEventListener('click', () => $('#import-theme-file').click());
  $('#btn-theme-del').addEventListener('click', () => deleteCssTheme().catch((e) => alert(e.message)));
  const resMgrBtn = $('#btn-res-mgr');
  if (resMgrBtn) resMgrBtn.addEventListener('click', () => openResMgr().catch((e) => alert(e.message)));
  const resMgrClose = $('#btn-res-mgr-close');
  if (resMgrClose) resMgrClose.addEventListener('click', () => $('#res-mgr-dialog').close());
  const resMgrAdd = $('#btn-res-mgr-add');
  if (resMgrAdd) resMgrAdd.addEventListener('click', () => pickResMgrFile(null));
  $('#btn-theme-res-download').addEventListener('click', downloadThemeResource);
  $('#btn-theme-res-import').addEventListener('click', () => $('#theme-res-file').click());
  $('#theme-res-file').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) importThemeResource(f);
    e.target.value = '';
  });
  $('#import-theme-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const { name } = await uploadFile('/api/themes/import', file);
      saveCssTheme(name); // 导入即应用
      toast(t('common.import_ok', { n: 1 }));
    } catch (err) { alert(t('common.import_fail', { e: err.message })); }
    e.target.value = '';
  });
}

// ---------- 轻提示（右上角，自动消失） ----------
// 当前该显示浮层的容器：最上层打开的 <dialog>（top layer），否则 body
function toastHost() {
  const open = Array.from(document.querySelectorAll('dialog[open]'));
  return open.length ? open[open.length - 1] : document.body;
}

function toast(msg, opts) {
  const o = opts || {};
  const el = document.createElement('div');
  el.className = 'toast' + (o.err ? ' err' : '');
  el.textContent = msg;
  // 右上角 ×：报错框也能手动关掉（自动消失仍保留）
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'toast-close';
  btn.setAttribute('aria-label', t('common.close'));
  btn.textContent = '\u00d7';
  let gone = false;
  const dismiss = () => {
    if (gone) return;
    gone = true;
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  };
  btn.addEventListener('click', (e) => { e.stopPropagation(); dismiss(); });
  el.appendChild(btn);
  // <dialog> 走浏览器 top layer：挂在 body 上的 toast 会被设置弹窗盖住（看着像"弹窗在设置下面"）。
  // 所以挂到当前最上层的打开的 dialog 里，没有打开的 dialog 才挂 body。
  toastHost().append(el);
  setTimeout(() => el.classList.add('show'), 10);
  setTimeout(dismiss, o.ms || (o.err ? 6000 : 3200));
  return el;
}

function renderSettingsDialog() {
  renderThemeUI();
  renderModelList();
}

function csetCard(cs, id, active, isCustom) {
  const card = document.createElement('button');
  card.className = 'cset-card' + (active ? ' active' : '');
  const ball = document.createElement('span');
  ball.className = 'cset-ball';
  ball.style.background = 'linear-gradient(135deg, ' + cs.vars['--bg-base'] + ' 49%, ' + cs.vars['--accent'] + ' 51%)';
  ball.style.borderColor = cs.vars['--border-medium'];
  const label = document.createElement('span');
  label.className = 'cset-name';
  label.textContent = cs.name || id; // 色集无需 i18n：直接显示 name
  card.append(ball, label);
  card.addEventListener('click', () => { state.previewSet = null; saveTheme({ set: id }); });
  // 预览：临时应用不上保存；预览中再点 = 恢复当前保存的颜色集
  const prev = document.createElement('span');
  prev.className = 'cset-act';
  prev.textContent = '👁';
  prev.title = t('theme.preview');
  prev.addEventListener('click', (e) => {
    e.stopPropagation();
    const th = (state.settings && state.settings.theme) || {};
    if (state.previewSet === id) {
      state.previewSet = null;
      applyTheme(th);
    } else {
      state.previewSet = id;
      applyTheme({ set: id, accent: th.accent });
    }
  });
  card.insertAdjacentElement('beforeend', prev);
  if (isCustom) {
    const edit = document.createElement('span');
    edit.className = 'cset-act';
    edit.textContent = '✎';
    edit.title = t('theme.custom_edit');
    edit.addEventListener('click', (e) => { e.stopPropagation(); openCsetEditor(cs); });
    const del = document.createElement('span');
    del.className = 'cset-act';
    del.textContent = '✕';
    del.title = t('theme.custom_del');
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      const th = (state.settings && state.settings.theme) || {};
      const rest = (th.custom_sets || []).filter((c) => c.id !== id);
      const patch = { custom_sets: rest };
      if (th.set === id) patch.set = DEFAULT_SET;
      saveTheme(patch);
    });
    card.append(edit, del);
  }
  return card;
}

function renderThemeUI() {
  // 局部变量叫 th，绝不叫 t——全局 t() 是翻译函数，遮蔽它就是 't is not a function'
  const th = (state.settings && state.settings.theme) || {};
  // 颜色集卡片：内置 + 自定义 + 新建入口；色块预览 = 该集的面板色+主色双色球
  const row = $('#cset-row');
  row.innerHTML = '';
  for (const id of Object.keys(COLOR_SETS)) {
    row.append(csetCard(COLOR_SETS[id], id, th.set === id, false));
  }
  for (const cs of th.custom_sets || []) {
    row.append(csetCard(cs, cs.id, th.set === cs.id, true));
  }
  // 新建颜色集入口卡
  const add = document.createElement('button');
  add.className = 'cset-card cset-add';
  add.textContent = '＋ ' + t('theme.custom_new');
  add.addEventListener('click', () => openCsetEditor(null));
  row.append(add);
  const custom = !!(th.accent);
  $('#theme-custom-chec').checked = custom;
  const cur = findColorSet(th.set) || COLOR_SETS[DEFAULT_SET];
  $('#theme-custom-input').value = th.accent || cur.vars['--accent'];
}

// ── 自定义颜色集编辑器（新建 / 编辑复用同一面板）
const COLOR_VAR_LABELS = [
  ['--bg-base', 'theme.var.bg'], ['--bg-panel', 'theme.var.panel'],
  ['--label-primary', 'theme.var.label1'], ['--label-secondary', 'theme.var.label2'],
  ['--label-tertiary', 'theme.var.label3'], ['--border-light', 'theme.var.border1'],
  ['--border-medium', 'theme.var.border2'], ['--accent', 'theme.var.accent'],
];
let editingCsetId = null;

function openCsetEditor(cs) {
  editingCsetId = cs ? cs.id : null;
  $('#cset-name-input').value = cs ? cs.name : '';
  for (const [k] of COLOR_VAR_LABELS) {
    const input = $('#cset-' + k.slice(2));
    if (input) input.value = (cs && cs.vars[k]) || '#888888';
  }
  $('#cset-editor').classList.add('open');
  $('#cset-editor-title').textContent = cs ? t('theme.custom_edit') : t('theme.custom_new');
  syncCsetSrcFromForm();
}

// ── 颜色集源代码框：与上方表单双向联动 ──
// 表单 → 源码（textarea 未被用户聚焦时才刷新，避免打断编辑）
function syncCsetSrcFromForm() {
  const ta = $('#cset-src');
  if (!ta || document.activeElement === ta) return;
  const lines = [];
  for (const [k] of COLOR_VAR_LABELS) {
    const input = $('#cset-' + k.slice(2));
    lines.push(k + ': ' + (input && input.value ? input.value : '#888888'));
  }
  ta.value = lines.join('\n');
}

// 源码 → 表单：解析成功写回颜色输入与名称；失败报错不动
function applyCsetSrc() {
  const ta = $('#cset-src');
  const hint = $('#cset-src-hint');
  const parsed = {};
  let count = 0;
  for (const line of String(ta.value || '').split('\n')) {
    const m = line.match(/^\s*(--[\w-]+)\s*:\s*(.+?)\s*;?\s*$/);
    if (!m) continue; // 空行/注释/其他内容跳过
    parsed[m[1]] = m[2];
    count++;
  }
  if (!count) { hint.textContent = t('theme.src_bad_shape'); return false; }
  for (const [k] of COLOR_VAR_LABELS) {
    const input = $('#cset-' + k.slice(2));
    if (!input) continue;
    const v = parsed[k];
    if (v !== undefined) input.value = v; // 没写的行保留表单现值
  }
  hint.textContent = t('theme.src_applied');
  clearTimeout(hint._t); hint._t = setTimeout(() => { hint.textContent = ''; }, 2000);
  syncCsetSrcFromForm();
  return true;
}

// 编辑面板预览：把表单当前值（未保存的改动也算）临时刷到页面上看效果
function previewCsetForm() {
  for (const [k] of COLOR_VAR_LABELS) {
    const input = $('#cset-' + k.slice(2));
    if (input && input.value) document.documentElement.style.setProperty(k, input.value);
  }
}

function copyCsetSrc() {
  const ta = $('#cset-src');
  const hint = $('#cset-src-hint');
  const done = () => { hint.textContent = t('common.copied'); clearTimeout(hint._t); hint._t = setTimeout(() => { hint.textContent = ''; }, 1500); };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(ta.value).then(done).catch(() => { ta.select(); document.execCommand('copy'); done(); });
  } else { ta.select(); document.execCommand('copy'); done(); }
}

function closeCsetEditor() {
  $('#cset-editor').classList.remove('open');
  editingCsetId = null;
  applyTheme((state.settings && state.settings.theme) || {}); // 取消/关面板：从预览恢复到已保存的样子
}

function saveCsetEditor() {
  const name = ($('#cset-name-input').value || '').trim() || t('theme.custom_name');
  const vars = {};
  for (const [k] of COLOR_VAR_LABELS) {
    const input = $('#cset-' + k.slice(2));
    vars[k] = input && input.value ? input.value : '#888888';
  }
  const th = (state.settings && state.settings.theme) || {};
  const list = [...(th.custom_sets || [])];
  let setTo = th.set;
  if (editingCsetId) {
    const i = list.findIndex((c) => c.id === editingCsetId);
    if (i >= 0) list[i] = { ...list[i], name, vars }; else list.push({ id: editingCsetId, name, vars });
    if (th.set === editingCsetId) setTo = editingCsetId;
  } else {
    const id = 'c' + Date.now().toString(36);
    list.push({ id, name, vars });
    setTo = id;
  }
  saveTheme({ custom_sets: list, set: setTo });
  closeCsetEditor();
}

function saveTheme(patch) {
  api('/api/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ theme: { ...((state.settings && state.settings.theme) || {}), ...patch } }),
  }).then(({ settings }) => {
    state.settings = settings;
    applyTheme(settings.theme);
    renderThemeUI();
    const h = $('#theme-saved');
    h.textContent = t('common.saved');
    clearTimeout(h._t); h._t = setTimeout(() => { h.textContent = ''; }, 1500);
  }).catch((e) => alert(e.message));
}

// ---------- 搜索引擎库（全局设置；联网搜索用哪个引擎在这里管） ----------
let aeEditId = null; // null = 添加模式；非 null = 正在编辑的引擎 id

function searchConfig() {
  return (state.settings && state.settings.search) || { engines: [], active: '' };
}

async function postSearch(next) {
  const { settings } = await api('/api/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ search: next }),
  });
  state.settings = settings;
  renderEngineList();
}

function renderEngineList() {
  const box = $('#engine-list');
  box.innerHTML = '';
  const { engines, active } = searchConfig();
  if (!engines.length) {
    const empty = document.createElement('div');
    empty.className = 'model-empty';
    empty.textContent = t('engine.empty');
    box.append(empty);
    return;
  }
  for (const e of engines) {
    const row = document.createElement('div');
    row.className = 'model-item' + (e.id === active ? ' current' : '');
    row.style.cursor = 'pointer';
    row.title = t('engine.set_active');
    const info = document.createElement('div');
    info.className = 'model-info';
    const nm = document.createElement('div');
    nm.className = 'model-name';
    nm.textContent = (e.id === active ? '✓ ' : '') + (e.name || t('system.unnamed'));
    const sub = document.createElement('div');
    sub.className = 'model-sub';
    sub.textContent = e.url_template || '';
    info.append(nm, sub);
    const edit = document.createElement('button');
    edit.className = 'icon-btn';
    edit.style.marginLeft = 'auto';
    edit.textContent = '✎';
    edit.title = t('common.edit');
    edit.addEventListener('click', (ev) => { ev.stopPropagation(); openEditEngineDialog(e); });
    const del = document.createElement('button');
    del.className = 'icon-btn';
    del.textContent = '×';
    del.title = t('common.delete');
    del.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      if (!confirm(t('common.confirm_delete_engine'))) return;
      const cfg = searchConfig();
      const engines2 = cfg.engines.filter((x) => x.id !== e.id);
      if (!engines2.length) { alert(t('engine.last_one')); return; }
      const active2 = cfg.active === e.id ? engines2[0].id : cfg.active;
      try { await postSearch({ engines: engines2, active: active2 }); } catch (err) { alert(err.message); }
    });
    row.addEventListener('click', async () => {
      if (e.id === searchConfig().active) return;
      const cfg = searchConfig();
      try { await postSearch({ engines: cfg.engines, active: e.id }); } catch (err) { alert(err.message); }
    });
    row.append(info, edit, del);
    box.append(row);
  }
}

function fillEngineForm(e) {
  $('#ae-name').value = e.name || '';
  $('#ae-url').value = e.url_template || '';
  $('#ae-parser').value = e.parser || 'bing';
  $('#ae-ua').value = e.ua || '';
}

function openEditEngineDialog(e) {
  aeEditId = e.id;
  $('#ae-title').textContent = t('enginedlg.edit');
  fillEngineForm(e);
  $('#add-engine-dialog').showModal();
}

async function saveEngine() {
  const name = $('#ae-name').value.trim();
  const url_template = $('#ae-url').value.trim();
  const parser = $('#ae-parser').value;
  const ua = $('#ae-ua').value.trim();
  if (!url_template.includes('%s')) { alert(t('enginedlg.need_url')); return; }
  const cfg = searchConfig();
  const engines = [...(cfg.engines || [])];
  if (aeEditId) {
    const i = engines.findIndex((x) => x.id === aeEditId);
    if (i >= 0) engines[i] = { ...engines[i], name: name || engines[i].name, url_template, parser, ua };
  } else {
    const id = 'se-' + Date.now().toString(36);
    engines.push({ id, name: name || '搜索引擎', url_template, parser, ua });
    const active = cfg.active || id;
    await postSearch({ engines, active });
    aeEditId = null;
    $('#add-engine-dialog').close();
    return;
  }
  await postSearch({ engines, active: cfg.active });
  aeEditId = null;
  $('#add-engine-dialog').close();
}

function bindEngineDialog() {
  $('#btn-add-engine').addEventListener('click', () => {
    aeEditId = null;
    $('#ae-title').textContent = t('enginedlg.add');
    fillEngineForm({ name: '', url_template: 'https://www.bing.com/search?q=%s', parser: 'bing', ua: '' });
    $('#add-engine-dialog').showModal();
  });
  $('#btn-ae-save').addEventListener('click', () => saveEngine().catch((e) => alert(e.message)));
}

async function loadSettings() {
  const { settings } = await api('/api/settings');
  state.settings = settings;
  try { applyBg(settings.background); } catch { /* DOM 未就绪就跳过 */ }
}



// ── 以下函数在 snapshot17 模型区重写时被连坐误删，自 snapshot16 原样还原 ──

function applyBg(bg) {
  const b = bg || (state.settings && state.settings.background) || {};
  let layer = document.getElementById('bg-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'bg-layer';
    (document.body || document.documentElement).appendChild(layer);
  }
  const root = document.documentElement;
  if (!b.file) { root.classList.remove('bg-on'); layer.style.backgroundImage = ''; return; }
  layer.style.backgroundImage = 'url("/api/bg/image?v=' + encodeURIComponent(b.file) + '")';
  layer.style.backgroundSize = '';
  layer.style.backgroundRepeat = 'no-repeat';
  layer.style.backgroundPosition = 'center';
  let angle = 0;
  if (b.fit === 'fit-height') layer.style.backgroundSize = 'auto 100%';
  else if (b.fit === 'fit-width') layer.style.backgroundSize = '100% auto';
  else if (b.fit === 'stretch') layer.style.backgroundSize = '100% 100%';
  else if (b.fit === 'tile') {
    const px = Number(b.tile) || 240;
    layer.style.backgroundSize = px + 'px auto';
    layer.style.backgroundRepeat = 'repeat';
    angle = Number(b.angle) || 0; // 旋转只在平铺模式生效
  }
  root.style.setProperty('--bg-angle', angle + 'deg');
  root.classList.add('bg-on');
}

async function saveBg(patch) {
  const { settings } = await api('/api/settings', { method: 'POST', body: JSON.stringify({ background: patch }) });
  state.settings = settings;
  applyBg(settings.background);
}

function renderBgUI() {
  const b = (state.settings && state.settings.background) || {};
  const fit = $('#bg-fit');
  if (fit) fit.value = b.fit || 'fit-height';
  const tile = $('#bg-tile');
  if (tile) { tile.value = Number(b.tile) || 240; const v = $('#bg-tile-val'); if (v) v.textContent = tile.value + 'px'; }
  const row = $('#bg-tile-row');
  if (row) row.style.display = (b.fit === 'tile' && b.file) ? 'flex' : 'none';
  const angleEl = $('#bg-angle');
  if (angleEl) angleEl.value = Number(b.angle) || 0;
  const av = $('#bg-angle-val');
  if (av) av.textContent = (Number(b.angle) || 0) + '\u00b0';
  const arow = $('#bg-angle-row');
  if (arow) arow.style.display = (b.fit === 'tile' && b.file) ? 'flex' : 'none';
}

async function refreshThemesAfterMetasoul() {
  try {
    const { settings } = await api('/api/settings');
    state.settings = settings;
    applyTheme(settings.theme);
    try { applyBg(settings.background); } catch { /* 忽略 */ }
  } catch { /* 拉不到就下次再刷 */ }
  try { await renderCssThemeList(); } catch { /* 同上 */ }
  // 颜色集卡片也在设置对话框里：开着的时候同步重渲染，否则刚建的主题要重开才出现
  try { renderThemeUI(); } catch { /* 元素未就绪时忽略 */ }
}

function openSettingsDialog() {
  renderSettingsDialog();
  try { renderBgUI(); } catch { /* 元素未就绪时忽略 */ }
  renderEngineList();
  showSettingsZone('theme'); // 每次打开回到「主题」分区
  $('#settings-dialog').showModal();
}

function showSettingsZone(zone) {
  $$('#sett-tabs .sett-tab').forEach((b) => b.classList.toggle('active', b.dataset.zone === zone));
  $$('#settings-dialog .sett-section[data-zone]').forEach((sec) => {
    sec.hidden = sec.dataset.zone !== zone;
  });
}

function bindSettingsDialog() {
  // 主题：自定义颜色集编辑器
  $('#cset-save').addEventListener('click', saveCsetEditor);
  $('#cset-cancel').addEventListener('click', closeCsetEditor);
  // 源代码框三件事：表单改动 → 源码跟随（未聚焦时）；应用源码 → 写回表单并保存；复制
  for (const [k] of COLOR_VAR_LABELS) {
    const input = $('#cset-' + k.slice(2));
    if (input) input.addEventListener('input', syncCsetSrcFromForm);
  }
  $('#cset-name-input').addEventListener('input', syncCsetSrcFromForm);
  $('#btn-cset-src-copy').addEventListener('click', copyCsetSrc);
  $('#btn-cset-src-apply').addEventListener('click', () => { if (applyCsetSrc()) saveCsetEditor(); });
  $('#btn-cset-preview').addEventListener('click', previewCsetForm);
  // 主题：自定义主色（只覆盖当前颜色集的 accent）
  $('#theme-custom-chec').addEventListener('change', () => {
    if ($('#theme-custom-chec').checked) {
      saveTheme({ accent: $('#theme-custom-input').value });
    } else {
      saveTheme({ accent: '' });
    }
  });
  $('#theme-custom-input').addEventListener('input', () => {
    if ($('#theme-custom-chec').checked) saveTheme({ accent: $('#theme-custom-input').value });
  });
}

// ---------- 导出智能体：普通 / 交接 / 归档 ----------
const expState = { agentId: null, mode: 'normal' };
const EXP_DESC = { normal: 'exp.desc_normal', handover: 'exp.desc_handover', archive: 'exp.desc_archive' };

function ensureExportDialog() {
  let d = $('#export-mode-dialog');
  if (!d) {
    buildExportDialog();
    bindExportDialog();
    $('#export-mode-dialog').dataset.bound = '1';
    return;
  }
  // 静态页面自带的对话框此前一次都不绑（绑定只挂在自愈新建分支）——
  // 交接/归档/AI生成/导出全部按不动（1.9.3 实测）。幂等补绑。
  if (!d.dataset.bound) {
    bindExportDialog();
    d.dataset.bound = '1';
  }
}

function buildExportDialog() {
  document.body.insertAdjacentHTML('beforeend', '<dialog id="export-mode-dialog">' +
    '<h3>' + t('exp.title') + '</h3>' +
    '<div class="preset-row" id="exp-mode-row">' +
    '<button class="preset-card active" data-mode="normal">' + t('exp.mode_normal') + '</button>' +
    '<button class="preset-card" data-mode="handover">' + t('exp.mode_handover') + '</button>' +
    '<button class="preset-card" data-mode="archive">' + t('exp.mode_archive') + '</button>' +
    '</div>' +
    '<div class="field-tip" id="exp-desc">' + t('exp.desc_normal') + '</div>' +
    '<div id="exp-x-options" style="display:none">' +
    '<div class="exp-ai-row">' +
    '<button class="pill-btn small ghost" id="btn-exp-ai">' + t('exp.ai_draft') + '</button>' +
    '<label class="exp-radio"><input type="radio" name="exp-hist" value="full" checked><span>' + t('exp.hist_full') + '</span></label>' +
    '<label class="exp-radio"><input type="radio" name="exp-hist" value="summary"><span>' + t('exp.hist_summary') + '</span></label>' +
    '</div>' +
    '<input class="field" id="exp-ai-req" placeholder="' + t('exp.ai_req_ph') + '" style="margin-bottom:6px">' +
    '<textarea class="field" id="exp-note" rows="5" placeholder="' + t('exp.note_ph') + '"></textarea>' +
    '</div>' +
    '<div class="dialog-btns">' +
    '<button class="pill-btn small ghost" onclick="this.closest(\'dialog\').close()">' + t('common.cancel') + '</button>' +
    '<button class="pill-btn small" id="btn-exp-go">' + t('exp.go') + '</button>' +
    '</div></dialog>');
  bindExportDialog();
}

function openExportDialog(agentId) {
  ensureExportDialog();
  expState.agentId = agentId;
  expState.mode = 'normal';
  $$('#exp-mode-row .preset-card').forEach((c) => c.classList.toggle('active', c.dataset.mode === 'normal'));
  $('#exp-desc').textContent = t(EXP_DESC.normal);
  $('#exp-x-options').style.display = 'none';
  $('#exp-note').value = '';
  if ($('#exp-ai-req')) $('#exp-ai-req').value = '';
  $('#export-mode-dialog').showModal();
}

function bindExportDialog() {
$$('#exp-mode-row .preset-card').forEach((card) => {
  card.addEventListener('click', () => {
    $$('#exp-mode-row .preset-card').forEach((c) => c.classList.remove('active'));
    card.classList.add('active');
    expState.mode = card.dataset.mode;
    $('#exp-desc').textContent = t(EXP_DESC[expState.mode]);
    $('#exp-x-options').style.display = expState.mode === 'normal' ? 'none' : '';
    $('#exp-note').value = '';
  });
});
$('#btn-exp-ai').addEventListener('click', async () => {
  const btn = $('#btn-exp-ai');
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = t('exp.ai_working');
  try {
    const r = await api('/api/agents/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: expState.agentId, kind: expState.mode, req: (($('#exp-ai-req') || {}).value || '').trim() }),
    });
    $('#exp-note').value = r.draft || '';
  } catch (err) { alert(err.message); } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
});
$('#btn-exp-go').addEventListener('click', async () => {
  const base = (typeof apiBase === 'function') ? apiBase() : ''; // base 是各 handler 的局部量，这里也要自带
  const payload = { agentId: expState.agentId, mode: expState.mode };
  if (expState.mode !== 'normal') {
    payload.note = $('#exp-note').value.trim();
    if (!payload.note) { alert(t('exp.need_note')); return; }
    payload.includeHistory = (document.querySelector('input[name="exp-hist"]:checked') || {}).value !== 'summary';
  }
  const btn = $('#btn-exp-go');
  btn.disabled = true;
  try {
    const res = await fetch(base + '/api/agents/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.error || 'HTTP ' + res.status);
    }
    const cd = res.headers.get('Content-Disposition') || '';
    const fname = (cd.match(/filename="([^"]+)"/) || [])[1] || 'rincy-agent.tar';
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fname;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    $('#export-mode-dialog').close();
  } catch (err) { alert(err.message); } finally { btn.disabled = false; }
});
}


// ---------- 设置页杂项绑定（snapshot17 重写模型区时从旧 bindAddModelDialog 拆出还原） ----------
function bindSettingsExtras() {
  // 全量导出智能体（tar，不压缩）
  $('#btn-export-agents').addEventListener('click', async () => {
    try {
      const base = (typeof apiBase === 'function') ? apiBase() : '';
      const res = await fetch(base + '/api/agents/export');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const blob = await res.blob();
      const cd = res.headers.get('content-disposition') || '';
      const fm = cd.match(/filename="?([^";]+)"?/);
      const fname = (fm && fm[1]) || ('rincy-agents-' + new Date().toISOString().slice(0, 10) + '.tar');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = fname;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    } catch (e) { alert(t('common.export_fail', { e: e.message })); }
  });
  // 全量备份：导出（默认加密，密码可改）
  $('#btn-backup-export').addEventListener('click', async () => {
    try {
      const base = (typeof apiBase === 'function') ? apiBase() : '';
      const pass = ($('#backup-pass') || {}).value || '';
      const res = await fetch(base + '/api/backup/export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pass }) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || ('HTTP ' + res.status));
      const blob = new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'rincy-full-backup-' + new Date().toISOString().slice(0, 10) + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    } catch (e) { alert(t('common.export_fail', { e: e.message })); }
  });
  // 全量备份：恢复（整库覆盖，先确认）
  $('#btn-backup-import').addEventListener('click', () => $('#backup-file').click());
  $('#backup-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      let env;
      try { env = JSON.parse(text); } catch { throw new Error(t('settings.backup_bad_file')); }
      if (!confirm(t('settings.backup_confirm'))) { e.target.value = ''; return; }
      const base = (typeof apiBase === 'function') ? apiBase() : '';
      const pass = ($('#backup-pass') || {}).value || '';
      const res = await fetch(base + '/api/backup/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...env, password: pass }) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || ('HTTP ' + res.status));
      alert(t('settings.backup_ok', { n: json.restored || 0 }));
      location.reload();
    } catch (err) { alert(t('common.import_fail', { e: err.message })); }
    e.target.value = '';
  });
  // 导入智能体
  $('#btn-import-agents').addEventListener('click', () => $('#import-agents-file').click());
  $('#import-agents-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const base = (typeof apiBase === 'function') ? apiBase() : '';
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(base + '/api/agents/import', { method: 'POST', body: fd });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || ('HTTP ' + res.status));
      alert(t('common.import_ok', { n: json.imported || 0 }));
      location.reload();
    } catch (err) { alert(t('common.import_fail', { e: err.message })); }
    e.target.value = '';
  });
  // 从 SillyTavern 导入角色卡（PNG / JSON）
  $('#btn-import-st').addEventListener('click', () => $('#import-st-file').click());
  $('#import-st-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const base = (typeof apiBase === 'function') ? apiBase() : '';
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(base + '/api/agents/import-st', { method: 'POST', body: fd });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || ('HTTP ' + res.status));
      alert(t('st.import_ok', { name: json.name || '' }));
      location.reload();
    } catch (err) { alert(t('common.import_fail', { e: err.message })); }
    e.target.value = '';
  });
  // ---------- 背景图控件 ----------
  $('#btn-bg-upload').addEventListener('click', () => $('#bg-file').click());
  $('#bg-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const base = (typeof apiBase === 'function') ? apiBase() : '';
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(base + '/api/bg/upload', { method: 'POST', body: fd });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || ('HTTP ' + res.status));
      state.settings = json.background ? { ...(state.settings || {}), background: json.background } : state.settings;
      applyBg(json.background);
      alert(t('settings.bg_ok'));
    } catch (err) { alert(t('common.import_fail', { e: err.message })); }
    e.target.value = '';
  });
  $('#btn-bg-clear').addEventListener('click', async () => {
    try { await api('/api/bg/clear', { method: 'POST' }); } catch { /* 服务端已尽力 */ }
    state.settings = { ...(state.settings || {}), background: { file: '', fit: 'fit-height', tile: 240 } };
    applyBg(state.settings.background);
    alert(t('settings.bg_cleared'));
  });
  $('#bg-fit').addEventListener('change', async (e) => {
    await saveBg({ fit: e.target.value });
    renderBgUI();
  });
  $('#bg-tile').addEventListener('input', (e) => {
    const v = $('#bg-tile-val'); if (v) v.textContent = e.target.value + 'px';
  });
  $('#bg-tile').addEventListener('change', async (e) => {
    await saveBg({ tile: Number(e.target.value) || 240 });
  });
  $('#bg-angle').addEventListener('input', (e) => {
    const v = $('#bg-angle-val'); if (v) v.textContent = e.target.value + '\u00b0';
    document.documentElement.style.setProperty('--bg-angle', e.target.value + 'deg'); // 实时预览
  });
  $('#bg-angle').addEventListener('change', async (e) => {
    await saveBg({ angle: Number(e.target.value) || 0 });
  });
  // ---------- 调试屏信息栏（agent.json 的名字/简介，仅给人看） ----------
  // 与设定区 tf-name/tf-desc 同一份数据：任一处编辑保存后，另一处同步刷新。
  const bindDbgField = (id, twinSel, field) => {
    const el = $(id); if (!el) return;
    el.addEventListener('blur', async () => {
      if (!state.currentId) return;
      try {
        const { agent } = await api(`/api/agents/${state.currentId}/text-fields`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ field, value: el.value }),
        });
        if (agent) {
          state.agent = agent;
          state.agents = state.agents.map((x) => (x.id === agent.id ? agent : x)).filter(Boolean);
          renderAgentList();
        }
        const twin = $(twinSel);
        if (twin && twin !== document.activeElement) twin.value = el.value;
        flashSaved(el);
      } catch (err) { alert(err.message); }
    });
  };
  bindDbgField('#dbg-name', '#tf-name', 'name');
  bindDbgField('#dbg-desc', '#tf-desc', 'description');
  // ---------- 操作栏：删除智能体（元灵隐藏） ----------
  const delBtn = $('#btn-del-agent');
  if (delBtn) {
    delBtn.addEventListener('click', () => {
      const a = state.agent;
      if (!a) return;
      deleteAgentItem(a).catch((err) => alert(err.message));
    });
  }
}

async function reloadSettings() {
  const { settings } = await api('/api/settings');
  state.settings = settings;
}

// ═══════════ 模型提供商管理（DSH 式交互移植，MIT, © DeepSeek）═══════════
// 行卡 + 内联编辑 + 密钥校验 + 模型行（ID/显示名）+ 候选弹窗（搜索/勾选/采纳）
// + 删除确认 + 保存提示。一次只展开一张卡（addOpen 与 editing 互斥）。
const dsm = { editing: null, addOpen: false, saved: '', busy: false, drafts: new Map() };

const DSM_PRESETS = [
  { v: '', base: '', label: () => t('modeldlg.provider_custom') },
  { v: 'openrouter', base: 'https://openrouter.ai/api/v1' },
  { v: 'openai', base: 'https://api.openai.com/v1' },
  { v: 'zai', base: 'https://open.bigmodel.cn/api/paas/v4', label: () => t('provider.zai') },
  { v: 'dashscope', base: 'https://dashscope.aliyuncs.com/compatible-mode/v1', label: () => t('provider.dashscope') },
  { v: 'deepseek', base: 'https://api.deepseek.com/v1' },
  { v: 'ollama', base: 'http://127.0.0.1:11434' },
];

// 密钥校验（DSH apiKeyFailure 同规则）：可打印 ASCII；env 行/引号包裹判非法
const DSM_LEGAL_KEY = /^[\x21-\x7E]+$/;
const DSM_ENV_LINE = /^[A-Z][A-Z0-9_]*=[^=]/;
function dsmKeyFailure(draft) {
  if (draft.length === 0) return void 0; // 空 = 保留已存
  const value = draft.trim();
  if (value.length === 0) return 'mdl.keyBlank';
  if (DSM_ENV_LINE.test(value) || (draft[0] === '"' && draft.endsWith('"')) || (draft[0] === "'" && draft.endsWith("'"))) return 'mdl.keyIllegalCharacters';
  if (!DSM_LEGAL_KEY.test(value)) return 'mdl.keyIllegalCharacters';
  return void 0;
}

function dsmModelsOf(pid) {
  return ((state.settings && state.settings.models) || []).filter((m) => m.providerId === pid);
}

// ── 全量渲染：标题 + 提示 + 行卡列表 + 添加卡 ──
function renderModelList() {
  const box = $('#model-list');
  if (!box) return;
  box.innerHTML = '';
  const provs = (state.settings && state.settings.providers) || [];
  const sec = document.createElement('div');
  sec.className = 'dsm-section';
  const title = document.createElement('h2');
  title.className = 'dsm-title';
  title.textContent = t('mdl.title');
  const intro = document.createElement('p');
  intro.className = 'dsm-intro';
  intro.textContent = t('mdl.intro');
  sec.append(title, intro);
  if (dsm.saved) {
    const note = document.createElement('p');
    note.className = 'dsm-savedNotice';
    note.setAttribute('role', 'status');
    note.textContent = t('mdl.savedProvider', { provider: dsm.saved });
    sec.append(note);
  }
  const rows = document.createElement('ul');
  rows.className = 'dsm-rows';
  for (const p of provs) rows.append(dsmRowCard(p));
  sec.append(rows);
  // 添加卡：内联展开或虚线按钮
  sec.append(dsmAddBlock());
  box.append(sec);
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// ── 行卡：identity（名称 + 密钥点）+ actions + 内联编辑器 ──
function dsmRowCard(p) {
  const li = el('li', 'dsm-rowCard');
  const head = el('div', 'dsm-rowHead');
  const identity = el('div', 'dsm-rowIdentity');
  identity.append(el('span', 'dsm-rowName', p.name || p.id));
  const configured = Boolean(p.apiKey);
  const dot = el('span', 'dsm-credentialDot ' + (configured ? 'dsm-dotConfigured' : 'dsm-dotMissing'));
  dot.title = t(configured ? 'mdl.keyStored' : 'mdl.keyBlank');
  identity.append(dot);
  head.append(identity);
  const actions = el('div', 'dsm-rowActions');
  const edit = el('button', 'dsm-iconButton', '✎');
  edit.type = 'button'; edit.title = t('mdl.edit');
  edit.addEventListener('click', () => { dsm.editing = p.id; dsm.addOpen = false; renderModelList(); });
  const del = el('button', 'dsm-iconButton dsm-iconDanger', '🗑');
  del.type = 'button'; del.title = t('mdl.remove');
  del.addEventListener('click', () => dsmConfirmDelete(p));
  actions.append(edit, del);
  head.append(actions);
  li.append(head);
  if (dsm.editing === p.id) li.append(dsmEditor(p));
  return li;
}

// ── 删除确认（destructive Modal）──
function dsmConfirmDelete(p) {
  const dlg = document.createElement('dialog');
  dlg.className = 'dsm-dialog';
  dlg.append(el('h3', 'dsm-dialogTitle', t('mdl.deleteTitle', { provider: p.name || p.id })));
  dlg.append(el('p', 'dsm-dialogBody', t('mdl.deleteDescription', { provider: p.name || p.id })));
  const foot = el('div', 'dsm-editorActions');
  const cancel = el('button', 'dsm-secondaryButton', t('mdl.cancel'));
  cancel.type = 'button';
  cancel.addEventListener('click', () => dlg.close());
  const del = el('button', 'dsm-dangerButton', t('mdl.deleteConfirm', { provider: p.name || p.id }));
  del.type = 'button';
  del.addEventListener('click', async () => {
    del.disabled = true;
    try {
      await api('/api/providers/' + encodeURIComponent(p.id), { method: 'DELETE' });
      await reloadSettings(); dsm.editing = null; renderModelList(); renderAgentModel();
      dlg.close(); dlg.remove();
    } catch (e) { alert(e.message); del.disabled = false; }
  });
  foot.append(cancel, del);
  dlg.append(foot);
  document.body.append(dlg);
  dlg.showModal();
  dlg.addEventListener('close', () => dlg.remove());
}

// ── 编辑器 / 创建卡（同构：pd 为 null 即创建）──
function dsmEditor(p) {
  const card = el('div', 'dsm-editor');
  const models = p ? dsmModelsOf(p.id).map((m) => ({ model: m.model, name: m.name || '' })) : [];
  const draft = { name: p ? (p.name || '') : '', baseUrl: p ? (p.baseUrl || '') : '', apiKey: '', models, failure: '' };
  const redraw = () => {
    card.innerHTML = '';
    // 头：显示名称（创建卡标题用文案）
    const head = el('div', 'dsm-editorHeader');
    head.append(el('span', 'dsm-editorTitle', p ? (p.name || p.id) : t('mdl.add')));
    card.append(head);
    // 显示名称
    card.append(dsmField(t('provdlg.name_ph'), draft.name, (v) => { draft.name = v; }));
    // Base URL
    card.append(dsmField(t('mdl.baseUrl'), draft.baseUrl, (v) => { draft.baseUrl = v; }, 'https://api.deepseek.com/v1'));
    // API Key（写式：空白 = 保留）
    const kf = dsmField(t('mdl.keyInput'), draft.apiKey, (v) => { draft.apiKey = v; }, p ? t('mdl.keyStored') : t('mdl.keyPlaceholder'), true);
    card.append(kf);
    // 模型目录
    card.append(dsmCatalog(draft, redraw));
    if (draft.failure) card.append(el('p', 'dsm-error', draft.failure));
    // footer
    const foot = el('div', 'dsm-editorActions');
    const cancel = el('button', 'dsm-secondaryButton', t('mdl.cancel'));
    cancel.type = 'button';
    cancel.addEventListener('click', () => { dsm.editing = null; dsm.addOpen = false; renderModelList(); });
    const submit = el('button', 'dsm-primaryButton', dsm.busy ? t('mdl.applying') : t(p ? 'mdl.apply' : 'mdl.create'));
    submit.type = 'button';
    submit.addEventListener('click', () => dsmSubmit(p, draft, redraw));
    foot.append(cancel, submit);
    card.append(foot);
  };
  redraw();
  return card;
}

function dsmField(label, value, onInput, placeholder, password) {
  const wrap = el('div', 'dsm-field');
  wrap.append(el('span', 'dsm-fieldLabel', label));
  const input = el('input', 'dsm-input');
  input.type = password ? 'password' : 'text';
  input.value = value || '';
  input.placeholder = placeholder || '';
  input.autocomplete = 'off';
  input.addEventListener('input', () => onInput(input.value));
  wrap.append(input);
  return wrap;
}

// ── 模型目录（行编辑：ID + 显示名 + 🗑；+ 添加模型；获取可用模型）──
function dsmCatalog(draft, redraw) {
  const sec = el('div', 'dsm-modelCatalog');
  const head = el('div', 'dsm-modelListHead');
  head.append(el('span', 'dsm-modelCatalogTitle', t('mdl.models') + ' · ' + t('provdlg.n_models', { n: draft.models.length })));
  const fetchBtn = el('button', 'dsm-linkButton', dsm.busy ? t('mdl.fetching') : t('mdl.fetchModels'));
  fetchBtn.type = 'button';
  fetchBtn.addEventListener('click', async () => {
    if (!draft.baseUrl.trim()) { draft.failure = t('mdl.fetchNeedsBaseUrl'); redraw(); return; }
    fetchBtn.disabled = true;
    try {
      const r = await api('/api/models/fetch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: draft.baseUrl.trim(), apiKey: draft.apiKey.trim() }),
      });
      const found = (r && r.models) || [];
      if (!found.length) { draft.failure = t('mdl.fetchEmpty'); redraw(); return; }
      dsmOpenFetchDialog(found, draft, redraw);
    } catch (e) { draft.failure = t('mdl.fetchFailed', { msg: e.message }); redraw(); }
    finally { fetchBtn.disabled = false; }
  });
  head.append(fetchBtn);
  sec.append(head);
  if (!draft.models.length) {
    sec.append(el('p', 'dsm-modelEmpty', t('mdl.modelsEmpty')));
  } else {
    const list = el('div', 'dsm-modelList');
    draft.models.forEach((m, i) => {
      const row = el('div', 'dsm-modelRow');
      const id = el('input', 'dsm-input dsm-modelIdInput');
      id.type = 'text'; id.value = m.model || ''; id.placeholder = t('mdl.modelId') + ' ' + (i + 1);
      id.addEventListener('input', () => { m.model = id.value; });
      const nm = el('input', 'dsm-input');
      nm.type = 'text'; nm.value = m.name || ''; nm.placeholder = t('mdl.modelNamePlaceholder');
      nm.addEventListener('input', () => { m.name = nm.value; });
      const rm = el('button', 'dsm-iconButton dsm-iconDanger', '🗑');
      rm.type = 'button'; rm.title = t('mdl.removeModel');
      rm.addEventListener('click', () => { draft.models.splice(i, 1); redraw(); });
      row.append(id, nm, rm);
      list.append(row);
    });
    sec.append(list);
  }
  const add = el('button', 'dsm-addModelButton', '＋ ' + t('mdl.addModel'));
  add.type = 'button';
  add.addEventListener('click', () => { draft.models.push({ model: '', name: '' }); redraw(); });
  sec.append(add);
  return sec;
}

// ── 候选弹窗（搜索 / 全选 / 勾选 / 采纳）──
function dsmOpenFetchDialog(found, draft, redraw) {
  const dlg = document.createElement('dialog');
  dlg.className = 'dsm-dialog dsm-fetchDialog';
  dlg.append(el('h3', 'dsm-dialogTitle', t('mdl.fetchTitle')));
  dlg.append(el('p', 'dsm-dialogBody', t('mdl.fetchDescription')));
  const picked = new Set(found.filter((f) => !draft.models.some((m) => m.model === f)));
  const body = el('div', 'dsm-candidateBody');
  const toolbar = el('div', 'dsm-candidateToolbar');
  const search = el('input', 'dsm-input');
  search.type = 'text'; search.placeholder = t('mdl.fetchSearch');
  const toggleAll = el('button', 'dsm-linkButton', t('mdl.fetchSelectAll'));
  toggleAll.type = 'button';
  toolbar.append(search, toggleAll);
  body.append(toolbar);
  const listBox = el('div', 'dsm-candidateList');
  const renderList = () => {
    const q = search.value.trim().toLowerCase();
    const visible = q ? found.filter((f) => f.toLowerCase().includes(q)) : found;
    listBox.innerHTML = '';
    if (!visible.length) { listBox.append(el('p', 'dsm-modelEmpty', t('mdl.fetchNoMatches'))); return; }
    for (const f of visible) {
      const row = el('label', 'dsm-candidate');
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.checked = picked.has(f);
      cb.addEventListener('change', () => { cb.checked ? picked.add(f) : picked.delete(f); });
      row.append(cb, el('span', 'dsm-candidateId', f));
      listBox.append(row);
    }
  };
  search.addEventListener('input', renderList);
  toggleAll.addEventListener('click', () => {
    const q = search.value.trim().toLowerCase();
    const visible = q ? found.filter((f) => f.toLowerCase().includes(q)) : found;
    const allIn = visible.length > 0 && visible.every((f) => picked.has(f));
    if (allIn) visible.forEach((f) => picked.delete(f));
    else visible.forEach((f) => picked.add(f));
    renderList();
  });
  renderList();
  body.append(listBox);
  dlg.append(body);
  const foot = el('div', 'dsm-editorActions');
  const cancel = el('button', 'dsm-secondaryButton', t('mdl.cancel'));
  cancel.type = 'button';
  cancel.addEventListener('click', () => { dlg.close(); dlg.remove(); });
  const adopt = el('button', 'dsm-primaryButton', t('mdl.fetchAdopt'));
  adopt.type = 'button';
  adopt.addEventListener('click', () => {
    // 采纳：已存在的不重复；新勾选的追加（显示名留空 = 用 ID）
    for (const f of found) {
      if (!picked.has(f) || draft.models.some((m) => m.model === f)) continue;
      draft.models.push({ model: f, name: '' });
    }
    dlg.close(); dlg.remove(); redraw();
  });
  foot.append(cancel, adopt);
  dlg.append(foot);
  document.body.append(dlg);
  dlg.showModal();
  dlg.addEventListener('close', () => dlg.remove());
}

// ── 提交（校验 → POST/PUT → 提示 + 重绘）──
function dsmSubmit(p, draft, redraw) {
  const baseUrl = draft.baseUrl.trim();
  if (!baseUrl || !/^https?:\/\//.test(baseUrl)) { draft.failure = t('provdlg.need_base'); redraw(); return; }
  const keyFail = dsmKeyFailure(draft.apiKey);
  if (keyFail) { draft.failure = t(keyFail); redraw(); return; }
  const seen = new Set();
  for (const m of draft.models) {
    const id = String(m.model || '').trim();
    if (!id) { draft.failure = t('mdl.modelIdRequired'); redraw(); return; }
    if (seen.has(id)) { draft.failure = t('mdl.modelIdDuplicate'); redraw(); return; }
    seen.add(id);
  }
  const body = {
    name: draft.name.trim() || t('system.unnamed'),
    baseUrl,
    models: draft.models.map((m) => ({ model: String(m.model).trim(), name: String(m.name || '').trim() })),
  };
  // 密钥写式：编辑时空白 = 保留已存；创建时可为空（本地端点）
  if (draft.apiKey.trim() || !p) body.apiKey = draft.apiKey.trim();
  dsm.busy = true; redraw();
  const req = p
    ? api('/api/providers/' + encodeURIComponent(p.id), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    : api('/api/providers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  req.then(async () => {
    dsm.saved = body.name;
    dsm.editing = null; dsm.addOpen = false; dsm.busy = false;
    await reloadSettings(); renderModelList(); renderAgentModel();
  }).catch((e) => { dsm.busy = false; draft.failure = e.message; redraw(); });
}

// ── 添加块：虚线按钮 ↔ 内联创建卡 ──
function dsmAddBlock() {
  const wrap = el('div', 'dsm-addBlock');
  if (dsm.addOpen) {
    wrap.append(dsmEditor(null));
    return wrap;
  }
  const btn = el('button', 'dsm-addButton', '＋ ' + t('mdl.add'));
  btn.type = 'button';
  btn.addEventListener('click', () => { dsm.addOpen = true; dsm.editing = null; renderModelList(); });
  wrap.append(btn);
  return wrap;
}


// ---------- 重生成 / 改上一条（聊天操作行） ----------
let editingLast = false;
let editingAI = false; // 编辑的是最后一条 AI 消息（开场白/半截回复），不是用户消息
function lastUserBubbleText() {
  const bubbles = $$('#chat-messages .bubble');
  for (let i = bubbles.length - 1; i >= 0; i--) {
    if (bubbles[i].classList.contains('me')) {
      const tb = bubbles[i].querySelector('.text');
      return tb ? tb.textContent : '';
    }
  }
  return '';
}
function updateChatActions() {
  const row = $('#chat-actions');
  if (row) row.hidden = isReplying(state.currentId) || $$('#chat-messages .bubble').length === 0;
  const cont = $('#btn-continue');
  if (cont) cont.hidden = !state.breakpoint || isReplying(state.currentId);
}
function cancelEdit() {
  editingLast = false;
  editingAI = false;
  const hint = $('#edit-hint');
  if (hint) { hint.hidden = true; hint.innerHTML = ''; }
}
function bindChatActions() {
  const qtThink = $('#qt-think'), qtWeb = $('#qt-web');
  const flipFlag = async (key, cur) => {
    if (!state.currentId || isReplying(state.currentId)) return;
    try {
      const { agent } = await api(`/api/agents/${state.currentId}/flags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [key]: !cur }),
      });
      state.agent = agent;
      renderQuickToggles();
      renderSwitches(agent); // 抽屉里的同名开关跟着亮/灭
    } catch (e) { alert(e.message); }
  };
  if (qtThink) qtThink.addEventListener('click', () => flipFlag('deep_think', !(state.agent && state.agent.thinking && state.agent.thinking.enabled === false)));
  if (qtWeb) qtWeb.addEventListener('click', () => flipFlag('web_search', !!(state.agent && state.agent.websearch && state.agent.websearch.enabled === true)));
  const regen = $('#btn-regen'), editBtn = $('#btn-edit-last'), contBtn = $('#btn-continue');
  if (regen) regen.addEventListener('click', () => {
    if (isReplying(state.currentId)) return;
    if (!lastUserBubbleText()) return; // 纯开场白（无用户消息）没有「重生成」可言，守卫防吃开场白
    send({ regenerate: true });
  });
  if (contBtn) contBtn.addEventListener('click', () => { if (!isReplying(state.currentId)) send({ continue: true }); });
  if (editBtn) editBtn.addEventListener('click', () => {
    if (isReplying(state.currentId)) return;
    let lastText = lastUserBubbleText();
    if (lastText) {
      editingLast = true; editingAI = false;
    } else {
      // 没有用户消息（ST 导入后的纯开场白）：编辑的就是那条 AI 开场白本身
      const aiBubbles = $$('#chat-messages .bubble.ai');
      if (!aiBubbles.length) return;
      const tb = aiBubbles[aiBubbles.length - 1].querySelector('.text');
      lastText = tb ? tb.textContent : '';
      if (!lastText) return;
      editingAI = true; editingLast = false;
    }
    $('#chat-input').value = lastText;
    const hint = $('#edit-hint');
    hint.hidden = false;
    hint.innerHTML = t('chat.editing') + ' <a href="#" id="edit-cancel" style="color:inherit">\u2715 ' + t('common.cancel') + '</a>';
    const c = $('#edit-cancel');
    if (c) c.addEventListener('click', (e) => { e.preventDefault(); cancelEdit(); });
    $('#chat-input').focus();
  });
}

// ---------- 世界书 / 知识库（world.md：整篇注入的背景知识，支持导入 md/txt） ----------
function fmtWorldSize(n) { return n >= 1024 ? (n / 1024).toFixed(1) + ' KB' : n + ' B'; }
function showWorldHint(msg) {
  const el = $('#world-hint');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(showWorldHint._t);
  showWorldHint._t = setTimeout(() => { el.hidden = true; }, 4000);
}
async function loadWorld() {
  if (!state.currentId) return;
  try {
    const { content, size, untouched } = await api(`/api/agents/${encodeURIComponent(state.currentId)}/world`);
    $('#ta-world').value = content || '';
    $('#world-size').textContent = untouched
      ? t('world.untouched')
      : t('world.injected', { size: fmtWorldSize(size) });
  } catch { /* 静默：没有就当空 */ }
}
function bindWorld() {
  $('#btn-world-save').addEventListener('click', async () => {
    if (!state.currentId) { alert(t('chat.no_agent')); return; }
    try {
      const r = await api(`/api/agents/${encodeURIComponent(state.currentId)}/world`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: $('#ta-world').value }),
      });
      $('#world-size').textContent = r.untouched ? t('world.untouched') : t('world.injected', { size: fmtWorldSize(r.size) });
      showWorldHint(t('world.saved'));
    } catch (e) { showWorldHint(t('world.save_fail') + '：' + e.message); }
  });
  $('#btn-world-import').addEventListener('click', () => $('#file-world').click());
  $('#file-world').addEventListener('change', async () => {
    const files = [...$('#file-world').files];
    $('#file-world').value = '';
    if (!files.length || !state.currentId) return;
    const fd = new FormData();
    for (const f of files) fd.append('files', f);
    try {
      const r = await api(`/api/agents/${encodeURIComponent(state.currentId)}/world/import` + ($('#cb-world-replace').checked ? '?mode=replace' : ''), {
        method: 'POST', body: fd,
      });
      await loadWorld();
      showWorldHint(t('world.imported', { n: r.imported }) + (r.skipped.length ? t('world.skipped', { names: r.skipped.join(', ') }) : ''));
    } catch (e) { showWorldHint(t('world.import_fail') + '：' + e.message); }
  });
}

// ---------- sudo（元灵权限）待批卡片 ----------
function renderSudoAskCard(agentId, rec) {
  const msgs = $('#chat-messages');
  if (!msgs || !rec || !rec.id) return;
  const old = msgs.querySelector('[data-sudo-id="' + rec.id + '"]');
  if (old) old.remove();
  const div = document.createElement('div');
  div.className = 'bubble ai sudo-ask';
  div.dataset.sudoId = rec.id;
  const head = document.createElement('div');
  head.className = 'sudo-ask-head';
  head.textContent = t('sudo.ask_title');
  const who = document.createElement('div');
  who.className = 'sudo-ask-who';
  who.textContent = t('sudo.ask_who', { agent: rec.agent || '' });
  const list = document.createElement('div');
  list.className = 'sudo-ask-list';
  for (const line of (rec.summary || [])) {
    const li = document.createElement('div');
    li.className = 'sudo-ask-item';
    li.textContent = '· ' + line;
    list.append(li);
  }
  const btns = document.createElement('div');
  btns.className = 'sudo-ask-btns';
  const ok = document.createElement('button');
  ok.className = 'pill-btn';
  ok.textContent = t('sudo.allow');
  const no = document.createElement('button');
  no.className = 'pill-btn ghost';
  no.textContent = t('sudo.deny');
  btns.append(ok, no);
  div.append(head, who, list, btns);
  msgs.append(div);
  stickToBottom();

  const finish = (msg, err) => {
    btns.remove();
    const done = document.createElement('div');
    done.className = 'sudo-ask-done' + (err ? ' err' : '');
    done.textContent = msg;
    div.append(done);
  };
  ok.addEventListener('click', async () => {
    ok.disabled = true; no.disabled = true;
    try {
      const r = await api(`/api/agents/${encodeURIComponent(agentId)}/sudo/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: rec.id }),
      });
      const n = (r.applied && r.applied.length) || 0;
      finish(t('sudo.applied', { n }));
      if (n) { refreshAgents(); toast(t('metasoul.toast', { n })); }
      if (r.errors && r.errors.length) toast(t('metasoul.fail', { e: r.errors[0].error }), { err: true });
    } catch (e) { ok.disabled = false; no.disabled = false; finish(t('sudo.failed') + '：' + e.message, true); }
  });
  no.addEventListener('click', async () => {
    ok.disabled = true; no.disabled = true;
    try {
      await api(`/api/agents/${encodeURIComponent(agentId)}/sudo/deny`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: rec.id }),
      });
      finish(t('sudo.denied'));
    } catch (e) { ok.disabled = false; no.disabled = false; finish(t('sudo.failed') + '：' + e.message, true); }
  });
}

async function loadSudoPending() {
  if (!state.currentId) return;
  try {
    const { pending } = await api(`/api/agents/${encodeURIComponent(state.currentId)}/sudo/pending`);
    for (const rec of (pending || [])) renderSudoAskCard(state.currentId, rec);
  } catch { /* 没有待批就算了 */ }
}

// ---------- 词元用量（usage.json 累计：芯片显示总量，点击展开明细） ----------
function fmtFullTok(n) { return Number(n || 0).toLocaleString('en-US') + ' tok'; }
function fmtCompactTok(n) {
  n = Number(n) || 0;
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'G';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return String(n);
}
async function loadUsage() {
  if (!state.currentId) return;
  try {
    const u = await api(`/api/agents/${encodeURIComponent(state.currentId)}/usage`);
    const pill = $('#usage-pill');
    pill.textContent = 'Σ ' + fmtCompactTok(u.total) + ' tok';
    pill.title = t('usage.total') + '：' + fmtFullTok(u.total);
    $('#u-total').textContent = fmtFullTok(u.total);
    $('#u-hit').textContent = (u.hit === null || u.hit === undefined) ? '—' : u.hit + '%';
    $('#u-unc').textContent = fmtFullTok(u.uncached);
    $('#u-cac').textContent = fmtFullTok(u.cached);
    $('#u-out').textContent = fmtFullTok(u.output);
  } catch { /* 没有就保持占位 */ }
}
function bindUsage() {
  const pill = $('#usage-pill'), pop = $('#usage-pop');
  pill.addEventListener('click', (e) => { e.stopPropagation(); pop.hidden = !pop.hidden; });
  document.addEventListener('click', (e) => { if (!pop.hidden && !pop.contains(e.target)) pop.hidden = true; });
}

// ---------- 清除记忆（对当前选中的智能体生效，所有智能体都可用） ----------
function bindClearMemory() {
  $('#btn-clear-memory').addEventListener('click', async () => {
    if (!state.currentId) { alert(t('chat.no_agent')); return; }
    const a = state.agents.find((x) => x.id === state.currentId);
    const name = a ? a.name : state.currentId;
    if (!confirm(t('mem.confirm', { name }))) return;
    await api(`/api/agents/${encodeURIComponent(state.currentId)}/clear`, { method: 'POST' });
    toast(t('mem.done'));
    await loadHistory();
  });
}

// ---------- 聊天记录（只从 chat.json 的结构化条目渲染） ----------
/** 按当前查看的智能体的流状态刷新发送按钮/圆点。 */
function refreshChatUiState() {
  const replyingNow = isReplying(state.currentId);
  const sendBtn = $('#btn-send'), dot = $('#chat-dot');
  if (sendBtn) sendBtn.textContent = t(replyingNow ? 'chat.stop' : 'chat.send');
  if (dot) dot.className = replyingNow ? 'dot dot-run' : 'dot dot-ok';
}

async function loadHistory() {
  if (!state.currentId) return;
  loadUsage(); // 聊天有进出就顺带刷新用量（fire-and-forget）
  // 该智能体若正在流式回复，先把直播气泡从 DOM 摘下（渲染完历史再接回去，内容继续直播）
  const rec = streams.get(state.currentId);
  const liveBubble = (rec && !rec.finished && rec.aiBubble) ? rec.aiBubble.div : null;
  if (liveBubble) liveBubble.remove();
  const { entries, breakpoint } = await api(`/api/agents/${state.currentId}/history`).catch(() => ({ entries: [], breakpoint: null }));
  state.breakpoint = breakpoint || null; // 服务端断点（中断续写用）
  const msgs = $('#chat-messages');
  msgs.innerHTML = '';
  let aiN = 0;
  for (const e of (Array.isArray(entries) ? entries : [])) {
    // 用户消息 → 我方气泡；AI 条目自带 thought 与重生成分支（versions 内嵌）
    if (e.kind === 'user') { addBubble('me', e.text || ''); continue; }
    aiN++;
    const versions = Array.isArray(e.versions) ? e.versions : [];
    const vm = versions.length > 1
      ? { count: versions.length, pos: Math.min(Math.max(0, Number.isInteger(e.variant) ? e.variant : versions.length - 1), versions.length - 1) }
      : null;
    addBubble('ai', e.text || '', { thought: e.thought || '', variants: vm, aiN });
  }
  // 服务端断点：半截回复渲染成最后一颗 AI 气泡——
  // 否则 DOM 结尾是用户气泡，"重新生成"会把用户消息当最后一颗删掉（1.10.0 实测）
  if (state.breakpoint && !liveBubble) {
    addBubble('ai', state.breakpoint.full, { thought: state.breakpoint.thought });
  }
  if (liveBubble) {
    // 直播气泡接回末尾（进行中的回复还没进磁盘历史，挂在最后正是它的位置）
    msgs.append(liveBubble);
  } else if (!msgs.children.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-hint';
    empty.textContent = t('chat.empty');
    msgs.append(empty);
  }
  msgs.scrollTop = msgs.scrollHeight;
  refreshChatUiState();
  updateChatActions();
}

// 只有用户已在底部附近（距底 <50px）时才自动滚到底——往上翻不打断
function stickToBottom() {
  const m = $('#chat-messages');
  if (m.scrollHeight - m.scrollTop - m.clientHeight < 50) m.scrollTop = m.scrollHeight;
}

// ---------- 安全的轻量 markdown 渲染 ----------
// 零第三方依赖。输入先整体 HTML 转义（防 XSS），再做词法替换。
// 重点支持代码块（围栏 + 行内），也照顾标题/列表/粗斜体/引用/安全链接。
function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// 行内：`code`、**粗**、*斜*、[链接](http(s))（只放行 http/https）
function inlineMd(s) {
  let t = s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');
  t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  return t;
}

function renderMarkdown(src) {
  const lines = escapeHtml(src).split('\n');
  const out = [];
  let inCode = false, codeBuf = [];
  const flushCode = () => {
    if (!codeBuf.length) return;
    out.push('<pre><code>' + codeBuf.join('\n') + '</code></pre>');
    codeBuf = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const fence = ln.match(/^```(\S*)/);
    if (fence) {
      if (inCode) { inCode = false; flushCode(); }
      else { flushCode(); inCode = true; }
      continue;
    }
    if (inCode) { codeBuf.push(ln); continue; }
    if (!ln.trim()) { out.push(''); continue; }
    const h = ln.match(/^(#{1,6})\s+(.*)$/);
    if (h) { out.push(`<h${h[1].length}>${inlineMd(h[2])}</h${h[1].length}>`); continue; }
    const bq = ln.match(/^&gt;\s?(.*)$/);
    if (bq) { out.push('<blockquote>' + inlineMd(bq[1]) + '</blockquote>'); continue; }
    // 表格：当前行含 | 且下一行是 |---|---| 分隔行
    if (ln.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}[-\s:|]*\|/.test(lines[i + 1])) {
      const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const head = cells(ln);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) { rows.push(lines[i]); i++; }
      out.push('<table><thead><tr>' + head.map((h) => '<th>' + inlineMd(h) + '</th>').join('') + '</tr></thead><tbody>'
        + rows.map((r) => '<tr>' + cells(r).map((c) => '<td>' + inlineMd(c) + '</td>').join('') + '</tr>').join('')
        + '</tbody></table>');
      continue;
    }
    // 分隔线 --- *** ___
    if (/^\s*([-*_])\s*(?:\1\s*){2,}$/.test(ln)) { out.push('<hr>'); continue; }
    if (/^\s*[-*]\s+/.test(ln)) { out.push('<li>' + inlineMd(ln.replace(/^\s*[-*]\s+/, '')) + '</li>'); continue; }
    if (/^\s*\d+\.\s+/.test(ln)) { out.push('<li>' + inlineMd(ln.replace(/^\s*\d+\.\s+/, '')) + '</li>'); continue; }
    out.push(inlineMd(ln));
  }
  if (inCode) codeBuf.push('');
  flushCode();
  return out.join('\n');
}

function addBubble(who, text, opts = {}) {
  const msgs = $('#chat-messages');
  const hint = msgs.querySelector('.empty-hint');
  if (hint) hint.remove();
  const div = document.createElement('div');
  div.className = 'bubble ' + (who === 'me' ? 'me' : 'ai');
  // AI 历史气泡：思考过程以折叠块呈现（默认收起，点标签展开）
  if (who !== 'me' && opts.thought) {
    const th = document.createElement('div');
    th.className = 'thought folded';
    th.innerHTML = '<span class="thought-label">' + t('chat.thought_label') + '</span><span class="thought-caret">▾</span>';
    // 存档里的动作行（以 · 开头）拆出来单独渲染，跟实时气泡长得一样
    const thText = document.createElement('span');
    thText.className = 'thought-text';
    const plain = [], acts = [];
    for (const ln of String(opts.thought || '').split('\n')) {
      const s = ln.trim();
      if (s.startsWith('· ')) acts.push(s.slice(2));
      else plain.push(ln);
    }
    thText.textContent = plain.join('\n').trim();
    th.append(thText);
    const thActions = document.createElement('div');
    thActions.className = 'thought-actions';
    for (const a of acts) {
      const al = document.createElement('div');
      al.className = 'action-line';
      al.textContent = a;
      thActions.append(al);
    }
    th.append(thActions);
    th.addEventListener('click', () => th.classList.toggle('folded'));
    div.append(th);
  }
  const tb = document.createElement('div');
  tb.className = 'text';
  // 用户消息保持纯文本；AI 消息渲染 markdown（历史记录里 AI 内容也正确显示）
  if (who === 'me') tb.textContent = text;
  else tb.innerHTML = renderMarkdown(text) || '…';
  div.append(tb);
  // 回复分支切换器：‹ 当前/共 N ›
  if (who !== 'me' && opts.variants && opts.variants.count > 1) {
    const nav = document.createElement('div');
    nav.className = 'variant-nav';
    nav.title = t('chat.variant_title');
    const prev = document.createElement('button'); prev.textContent = '‹';
    const label = document.createElement('span');
    const next = document.createElement('button'); next.textContent = '›';
    const paint = () => { label.textContent = (opts.variants.pos + 1) + '/' + opts.variants.count; };
    paint();
    const jump = async (dir) => {
      const count = opts.variants.count;
      const idx = (opts.variants.pos + dir + count) % count;
      try {
        await api('/api/agents/' + encodeURIComponent(state.currentId) + '/variant', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ n: opts.aiN, idx }),
        });
        await loadHistory();
      } catch (e) { toast(e.message, { err: true }); }
    };
    prev.addEventListener('click', () => jump(-1));
    next.addEventListener('click', () => jump(1));
    nav.append(prev, label, next);
    div.append(nav);
  }
  msgs.append(div);
  msgs.scrollTop = msgs.scrollHeight;
  return t;
}

// ---------- 聊天（流式） ----------
// 并行聊天：每个智能体一条独立流，互不阻塞。key = agentId。
// 记录 { abort, aiBubble, full, stopRequested, waitingTimer, finished }；
// 切走时流式气泡从 DOM 摘下挂在记录里，切回来原样接上继续直播。
const streams = new Map();
const isReplying = (id) => { const s = streams.get(id); return !!(s && !s.finished); };
async function send(opts = {}) {
  const regenerate = !!opts.regenerate;
  const continuing = !!opts.continue; // 断点续写：服务端有半截回复，接着生成
  const editing = !!opts.editing || editingLast; // 点过「改上一条」后，下次发送就是替换
  const aiEdit = editingAI; // 先取值再清标志
  if (!regenerate && !continuing) cancelEdit();
  if (aiEdit) {
    // 编辑 AI 消息（开场白）：不生成，直接替换存档里最后一条 AI 条目
    const t = (opts.message !== undefined) ? String(opts.message) : input.value.trim();
    if (!t) return;
    input.value = '';
    try {
      await api(`/api/agents/${agentId}/history/edit-ai`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: t }),
      });
      const aiBubbles = $$('#chat-messages .bubble.ai');
      const tb = aiBubbles.length ? aiBubbles[aiBubbles.length - 1].querySelector('.text') : null;
      if (tb) tb.innerHTML = renderMarkdown(t) || '…';
    } catch (e) { alert(e.message); }
    return;
  }
  const input = $('#chat-input');
  let text = (opts.message !== undefined) ? String(opts.message) : input.value.trim();
  if (regenerate || continuing) text = ''; // 正文由服务端从历史/断点取
  else if (!text) return;
  const agentId = state.currentId;
  if (isReplying(agentId)) {
    // 自愈：历史请求已无活跃 abort（曾被异常卡死）就强制复位，绝不让界面无声卡死
    const rec = streams.get(agentId);
    if (!rec.abort) streams.delete(agentId);
    else return; // 这个智能体正在回复中：等停止或完成（不影响别的智能体）
  }
  if (!state.currentId) { alert(t('chat.no_agent')); return; }
  if (continuing) {
    // 续写：最后一颗 AI 气泡（断点文本）原地保留，新内容接在它后面
  } else if (!regenerate) {
    input.value = '';
    // 编辑模式：先在 DOM 里移除被替换的上一组气泡（用户+AI），再放编辑后的消息
    if (editing) {
      // 类型守卫：分别删最后一颗 AI 气泡和最后一颗用户气泡，绝不错删
      let last = $$('#chat-messages .bubble.ai').pop();
      if (last) last.remove();
      last = $$('#chat-messages .bubble.me').pop();
      if (last) last.remove();
    }
    addBubble('me', text);
  } else {
    // 重生成：只删最后一颗 AI 气泡，新的回答原地长出来。
    // 类型守卫：断点期/回复失败时 DOM 结尾可能是用户气泡——绝不能删用户的（1.10.0 实测）
    const aiBubbles = $$('#chat-messages .bubble.ai');
    if (aiBubbles.length) aiBubbles[aiBubbles.length - 1].remove();
  }

  const rec = { abort: null, aiBubble: null, full: '', stopRequested: false, waitingTimer: null, finished: false };
  streams.set(agentId, rec);
  const sendBtn = $('#btn-send');
  const dot = $('#chat-dot');
  if (sendBtn) sendBtn.textContent = t('chat.stop'); // 进行中按钮变「停止」
  if (dot) dot.className = 'dot dot-run';

  // —— 从这里起全部纳入同一个 try/finally：任何一步抛错，
  //    finally 都会收尾记录/按钮/圆点，界面永不被楔死 ——
  const abort = new AbortController();
  rec.abort = abort;
  const hardStop = setTimeout(() => { rec.stopRequested = true; abort.abort(); }, 6 * 60 * 1000);
  let waitingTimer = null;
  let aiBubble = null;
  try {
    // AI 气泡带"思考区 + 回答区"，思考用浅色小字展示在回答上方
    aiBubble = (() => {
      if (continuing) {
        const all = $$('#chat-messages .bubble.ai');
        const last = all[all.length - 1];
        if (last) {
          const th = last.querySelector('.thought');
          const tb = last.querySelector('.text');
          if (tb) {
            tb.textContent = state.breakpoint ? state.breakpoint.full : tb.textContent; // 断点文本打底，delta 接着拼
            if (th && !th.querySelector('.thought-actions')) {
            const ab = document.createElement('div');
            ab.className = 'thought-actions';
            th.append(ab);
          }
          rec.aiBubble = { div: last, th, thText: th ? th.querySelector('.thought-text') : null, t: tb };
            return rec.aiBubble;
          }
        }
      }
      const msgs = $('#chat-messages');
      const hint = msgs.querySelector('.empty-hint');
      if (hint) hint.remove();
      const div = document.createElement('div');
      div.className = 'bubble ai';
      const th = document.createElement('div');
      th.className = 'thought';
      th.hidden = false; // 一开始就可见："思考中…"是明确状态，不是无声等待
      th.innerHTML = '<span class="thought-label">' + t('chat.thinking') + '</span> <span class="thought-caret">▾</span><span class="thought-text"></span><div class="thought-actions"></div>';
      th.addEventListener('click', () => th.classList.toggle('folded')); // 思考区可折叠
      const tb = document.createElement('div');
      tb.className = 'text';
      tb.textContent = t('chat.thinking');
      div.append(th, tb);
      msgs.append(div);
      const thText = th.querySelector('.thought-text');
      msgs.scrollTop = msgs.scrollHeight;
      // 思考计时（借鉴 DeepSeek 网页版）：首个思考/动作→开始，首个正文→结束；
      // 结束后标签换成「已思考（用时 N 秒）」，中断换「已停止」，全程没思考就藏区块
      rec.aiBubble = { div, th, thText, t: tb, thinkStart: 0, thinkEnd: 0 };
      return rec.aiBubble;
    })();
    // 20 秒还没等到第一个字节就把状态说清楚（"思考中"→"模型还在想"）
    let gotAnything = false;
    rec.waitingTimer = waitingTimer = setTimeout(() => {
      if (!gotAnything && aiBubble) {
        aiBubble.thText.textContent = t('chat.waiting');
        $('#chat-messages').scrollTop = $('#chat-messages').scrollHeight;
      }
    }, 20000);

    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(continuing
        ? { agentId: state.currentId, continue: true }
        : regenerate
        ? { agentId: state.currentId, regenerate: true }
        : { agentId: state.currentId, message: text, edit: editing }),
      signal: abort.signal,
    });
    if (!res.ok || !res.body) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.error || t('common.request_fail', { code: res.status }));
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '', full = '', curEvent = '', curLines;
    const handleData = (payload) => {
      const j = JSON.parse(payload);
      if (!gotAnything) {
        gotAnything = true;
        if (waitingTimer) clearTimeout(waitingTimer);
        aiBubble.thText.textContent = '';
        aiBubble.t.textContent = '';
      }
      if (curEvent === 'thought' && j.text) {
        aiBubble.th.hidden = false;
        if (!aiBubble.thinkStart) aiBubble.thinkStart = Date.now();
        aiBubble.thText.textContent += j.text;
        if (state.currentId === agentId && !aiBubble.th.classList.contains('folded')) stickToBottom();
      } else if (curEvent === 'action' && j.text) {
        // 工具动作行：「搜索：xxx」「创建智能体：xxx」——一行一个，不混进思考正文
        aiBubble.th.hidden = false;
        if (!aiBubble.thinkStart) aiBubble.thinkStart = Date.now();
        let box = aiBubble.th.querySelector('.thought-actions');
        if (!box) {
          box = document.createElement('div');
          box.className = 'thought-actions';
          aiBubble.th.append(box);
        }
        const line = document.createElement('div');
        line.className = 'action-line';
        line.textContent = j.text;
        box.append(line);
        if (state.currentId === agentId && !aiBubble.th.classList.contains('folded')) stickToBottom();
      } else if (curEvent === 'delta' && j.text) {
        if (!aiBubble.thinkEnd) aiBubble.thinkEnd = Date.now();
        full += j.text; rec.full = full; aiBubble.t.innerHTML = renderMarkdown(full);
        if (state.currentId === agentId) stickToBottom();
      } else if (curEvent === 'sudo_ask' && j.id) {
        // sudo「询问」级：智能体请求执行元灵级操作，先问用户
        renderSudoAskCard(agentId, { id: j.id, agent: j.agent, summary: j.summary || [] });
      } else if (curEvent === 'metasoul' && (j.applied || j.errors)) {
        if (j.applied && j.applied.length) {
          toast(t('metasoul.toast', { n: j.applied.length }));
          refreshAgents();
          if (j.applied.some((a) => String(a.op || '').startsWith('theme_'))) refreshThemesAfterMetasoul();
        }
        if (j.errors && j.errors.length) toast(t('metasoul.fail', { e: j.errors[0].error }), { err: true });
      } else if (curEvent === 'error' && j.message) {
        // 服务端中途报错（如思考用足额度的引导）：以前被静默丢弃，气泡永远停在「思考中…」
        if (!aiBubble.thinkEnd) aiBubble.thinkEnd = Date.now();
        rec.streamErrored = true;
        aiBubble.t.textContent = full ? aiBubble.t.textContent + '\n' + j.message : j.message;
        stickToBottom();
      } else if (curEvent === 'done' && typeof j.full === 'string') {
        aiBubble.t.innerHTML = renderMarkdown(j.full) || '…';
        if (j.applied && j.applied.length) {
          refreshAgents();
          if (j.applied.some((a) => String(a.op || '').startsWith('theme_'))) refreshThemesAfterMetasoul();
        }
        if (regenerate) {
          // 先标记收尾再重载：服务端发 done 前已把新版本存盘，此刻重载的历史里
          // 已含本条回答。若仍把直播气泡当"进行中的流"接回末尾，同一条回答
          // 会显示两遍（1.17.6 快照实测：历史气泡 ‹2/2› + 直播气泡并存）。
          rec.finished = true;
          loadHistory(); // 重生成后重载：挂上 ‹ n/m › 版本切换器
        }
      } else if (j.message) {
        aiBubble.t.textContent = cnNetHint(j.message); // 人话报错，不吞消息（CN 环境附可达性提示）
      }
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      curLines = buf.split('\n');
      buf = curLines.pop() || '';
      for (const line of curLines) {
        const ln = line.trim();
        if (!ln) continue;
        if (ln.startsWith('event:')) { curEvent = ln.slice(6).trim(); continue; }
        if (!ln.startsWith('data:')) continue;
        const payload = ln.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try { handleData(payload); } catch (e2) { /* 忽略解析不了的行 */ }
      }
    }
    if (!full && aiBubble.t.textContent === '…' && aiBubble.thText.textContent === '') aiBubble.t.textContent = t('chat.no_reply');
    finalizeThinkLabel(rec, aiBubble, rec.streamErrored ? 'stopped' : 'done');
  } catch (e) {
    if (e && e.name === 'AbortError') {
      if (rec.stopRequested) {
        if (aiBubble) aiBubble.t.innerHTML += '<span class="chat-stopped">' + t('chat.stopped') + '</span>';
      } else if (aiBubble) {
        aiBubble.t.textContent = t('chat.gave_up');
      }
      finalizeThinkLabel(rec, aiBubble, 'stopped');
    } else if (aiBubble) {
      aiBubble.t.textContent = cnNetHint(e.message); // 其余错误照常显示在气泡里
      finalizeThinkLabel(rec, aiBubble, 'stopped');
    } else {
      alert(e.message);
    }
  } finally {
    clearTimeout(hardStop);
    if (rec.waitingTimer) clearTimeout(rec.waitingTimer);
    rec.finished = true;
    streams.delete(agentId);
    refreshChatUiState(); // 只刷新当前查看的智能体的按钮/圆点（后台流不抢界面）
    updateChatActions();
  }
}

// 思考区收尾（借鉴 DeepSeek 网页版的思考组标题状态机）：
// 完成→「已思考（用时 N 秒）」；中断/出错→「已停止」；全程没思考→整块隐藏。
// 直播气泡的标签不再永远停在「思考中…」（历史快照里卡住的根因之一）。
function finalizeThinkLabel(rec, aiBubble, how) {
  if (!aiBubble) return;
  if (!aiBubble.thinkStart) { aiBubble.th.hidden = true; return; } // 模型压根没思考：别留个空壳
  if (!aiBubble.thinkEnd) aiBubble.thinkEnd = Date.now();
  const secs = Math.max(1, Math.round((aiBubble.thinkEnd - aiBubble.thinkStart) / 1000));
  const label = how === 'done' ? t('chat.thought_done', { count: secs }) : t('chat.thought_stopped');
  aiBubble.th.querySelector('.thought-label').textContent = label;
}

// 「停止」：掐断当前请求。气泡和已生成的部分内容都保留，输入框立即可再用
function stopChat() {
  const rec = streams.get(state.currentId);
  if (rec && !rec.finished) {
    rec.stopRequested = true;
    if (rec.abort) rec.abort.abort(); // 掐断当前查看的智能体的流，气泡保留已生成内容
    return;
  }
  refreshChatUiState(); // 没有活跃流（历史卡死）：按钮立刻复位
}

// 中国内地网络环境提示：仅当系统地区是中国内地（region=CN）时显示。
// 港澳台语言也是 zh，但网络环境不同（能直连），不该看到这句。
// 地区取自 locale 的区域子标签：zh-Hans-CN → CN；zh-TW → TW（不算）；纯 zh 无地区 → 不算。
function isCnRegion() {
  const region = (loc) => { const m = String(loc || '').match(/-([A-Za-z]{2})\s*$/); return m ? m[1].toUpperCase() : ''; };
  const r = region(navigator.language) || region((window.Intl && Intl.DateTimeFormat().resolvedOptions().locale) || '');
  return r === 'CN';
}
function cnNetHint(msg) {
  if (!isCnRegion() || !msg) return msg;
  const NET_LIKE = /网络|超时|timeout|ECONN|ENOTFOUND|fetch failed|Failed to fetch|NetworkError|getaddrinfo|连接失败|请求失败/i;
  return NET_LIKE.test(String(msg))
    ? msg + '\n\n（提示：若你在国内网络环境，部分海外接口可能无法直连——请使用国内可达的接口地址，在「设置 → 模型库」里改。）'
    : msg;
}

// ---------- 分支智能体（duplicate/fork） ----------
function bindForkAgent() {
  const btn = $('#btn-fork-agent');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    if (!state.currentId) { alert(t('chat.no_agent')); return; }
    const a = state.agents.find((x) => x.id === state.currentId);
    if (!confirm(t('perm.fork_confirm', { name: a ? a.name : state.currentId }))) return;
    const { agent } = await api(`/api/agents/${encodeURIComponent(state.currentId)}/fork`, { method: 'POST' });
    toast(t('perm.fork_done', { name: agent.name }));
    await refreshAgents();
    await selectAgent(agent.id);
  });
}

// ---------- 元灵重置（builtin 不能删，但可恢复出厂） ----------
function bindResetMetasoul() {
  const btn = $('#btn-reset-metasoul');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    if (!confirm(t('perm.reset_confirm'))) return;
    await api('/api/agents/metasoul/reset', { method: 'POST' });
    toast(t('perm.reset_done'));
    await refreshAgents();
    await selectAgent('metasoul');
  });
}

// ---------- 新建智能体 ----------
async function createAgent() {
  const name = $('#new-agent-name').value.trim();
  const desc = $('#new-agent-desc').value.trim();
  if (!name) { alert(t('common.need_name')); return; }
  const { agent } = await api('/api/agents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, description: desc }),
  });
  $('#new-agent-name').value = '';
  $('#new-agent-desc').value = '';
  $('#new-agent-dialog').close();
  await refreshAgents();
  await selectAgent(agent.id);
}

async function refreshAgents() {
  const { agents } = await api('/api/agents');
  state.agents = agents;
  renderAgents();
}

// ---------- 查看原始配置文件 / 设定历史 ----------
async function viewFiles() {
  if (!state.currentId) return;
  const { soul, agents, memory, changes } = await api(`/api/agents/${state.currentId}/files`);
  const parts = [soul, agents, memory];
  if (changes) parts.push(t('files.changes_header') + '\n\n' + changes);
  $('#files-content').textContent = parts.filter(Boolean).join('\n\n---\n\n') || t('common.files_empty');
  $('#files-dialog').showModal();
}

function addHistory(time, text) {
  const tl = $('#timeline');
  const item = document.createElement('div');
  item.className = 'tl-item';
  const timeSpan = document.createElement('span');
  timeSpan.className = 'tl-time';
  timeSpan.textContent = time;
  item.append(timeSpan);
  item.append(document.createTextNode(text));
  tl.prepend(item);
}

// ---------- 初始化 ----------
async function init() {
  const { params } = await api('/api/params');
  state.paramDefs = params;

  await loadSettings();
  // 语言先行：先铺字典再渲染任何 UI 文本
  await loadLangDict((state.settings && state.settings.language));
  applyI18n();
  renderModelList(); // 模型提供商区（DSH 式，随设置数据即刻渲染）

  loadState();
  bindSliders();
  bindSwitches();
  bindChoices();
  bindAgentModel();
  bindTextFields();
  await loadPromptPresets();
  bindClearMemory();
  bindWorld();
  bindUsage();
  bindChatActions();
  bindResetMetasoul();
  bindForkAgent();
  bindSettingsDialog();
  bindSettingsExtras();
  bindEngineDialog();
  // 设置页分区切换
  $$('#sett-tabs .sett-tab').forEach((b) => b.addEventListener('click', () => showSettingsZone(b.dataset.zone)));
  bindLangAndCssTheme();
  applyTheme((state.settings && state.settings.theme));
  await applyCssTheme(((state.settings && state.settings.theme && state.settings.theme.css_name) || ''));
  renderLangList();
  await renderCssThemeList();
  api('/api/version').then(({ version }) => {
    $('#app-version').textContent = 'Rincy v' + (version || '?');
  }).catch(() => {});

  $('#btn-menu-toggle').addEventListener('click', () => {
    app.classList.contains('menu-open') ? setMenu(false) : openMenu();
  });
  $('#btn-menu-arrow').addEventListener('click', () => {
    app.classList.contains('menu-open') ? setMenu(false) : openMenu();
  });
  $('#btn-debug-toggle').addEventListener('click', () => {
    app.classList.contains('debug-open') ? setDebug(false) : openDebug();
  });
  $('#btn-debug-close').addEventListener('click', () => setDebug(false));
  $('#overlay').addEventListener('click', () => { setMenu(false); setDebug(false); });

  $('#btn-new').addEventListener('click', () => $('#new-agent-dialog').showModal());
  $('#btn-new-create').addEventListener('click', () => createAgent().catch((e) => alert(e.message)));
  $('#btn-settings').addEventListener('click', openSettingsDialog); // 设置 = 全局设置

  $('#btn-catch-add').addEventListener('click', addCatchphrase);
  $('#catch-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') addCatchphrase(); });

  $('#btn-view-config').addEventListener('click', () => viewFiles().catch((e) => alert(e.message)));

  await refreshAgents();
  if (state.agents.length) await selectAgent(state.agents[0].id);
}


// —— 立即绑定（刻意在 init 之前生效）：数据没加载完、甚至服务无响应时，
//    发送/停止也必须可点，界面永不"无声全死" ——
$('#btn-send').addEventListener('click', () => {
  if (isReplying(state.currentId)) stopChat();
  else send();
});
$('#chat-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); if (!isReplying(state.currentId)) send(); }
});

let initRetryTimer = null;
let bootBannerDismissed = false; // 用户手动 × 关掉后不再自动弹回（重试/自愈照旧）
function bootBanner(msg) {
  if (bootBannerDismissed) return;
  var b = document.getElementById('boot-banner');
  if (!b) {
    b = document.createElement('div');
    b.id = 'boot-banner';
    b.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;background:#b3261e;color:#fff;padding:10px 40px 10px 14px;font:14px/1.5 sans-serif;';
    var span = document.createElement('span');
    span.id = 'boot-banner-text';
    b.appendChild(span);
    var x = document.createElement('button');
    x.type = 'button';
    x.id = 'boot-banner-close';
    x.textContent = '\u00d7';
    x.setAttribute('aria-label', t('common.close'));
    x.style.cssText = 'position:absolute;top:4px;right:8px;width:26px;height:26px;padding:0;border:0;border-radius:13px;background:transparent;color:#fff;font-size:18px;line-height:24px;text-align:center;cursor:pointer;';
    x.addEventListener('click', function () {
      // 只移除元素，不走 bootBannerClear（那会把「已关闭」标记重置，导致 5 秒后又被弹出）
      bootBannerDismissed = true;
      var el = document.getElementById('boot-banner');
      if (el && el.parentNode) el.parentNode.removeChild(el);
    });
    b.appendChild(x);
    document.body.appendChild(b);
  }
  var span = document.getElementById('boot-banner-text');
  if (span) span.textContent = msg;
}
function bootBannerClear() {
  bootBannerDismissed = false;
  var b = document.getElementById('boot-banner');
  if (b && b.parentNode) b.parentNode.removeChild(b);
}
function bootInit() {
  if (initRetryTimer) { clearTimeout(initRetryTimer); initRetryTimer = null; }
  init().then(bootBannerClear).catch((e) => {
    bootBanner(t('common.boot_fail', { e: e.message }));
    initRetryTimer = setTimeout(bootInit, 5000); // 切回应用/恢复后自动重试
  });
}
bootInit();
