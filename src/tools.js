// tools.js — 工具调用（function calling）定义 + 可读动作标签
//
// 以前元灵靠正文里的 ```metasoul 代码块、联网靠 ```search / ```open 代码块来下指令：
// 模型一旦把标签写错、块没闭合、JSON 带个尾逗号，操作就静默丢失（嘴上说做了，实际没做）。
// 现在统一改成标准 OpenAI 工具调用：模型调函数 → 服务端执行 → 结果回填给模型继续。
// 代码块解析保留作兜底（端点不支持 tools 时会自动降级回去）。
'use strict';

// ---------- 动作标签（显示给用户看的一行行） ----------
// 每个工具在思考区里显示成「搜索：xxx」「创建智能体：xxx」这样的可读动作。
const ACTIONS = {
  web_search: { zh: '搜索', en: 'Search' },
  open_page: { zh: '打开网页', en: 'Open page' },
  create_agent: { zh: '创建智能体', en: 'Create agent' },
  write_agent_file: { zh: '写入文件', en: 'Write file' },
  set_theme_colors: { zh: '设置配色', en: 'Set colors' },
  set_theme_css: { zh: '设置主题', en: 'Set theme' },
  delete_theme: { zh: '删除主题', en: 'Delete theme' },
};

// 工具调用 → 可读动作文本。en=true 用英文（英文界面绝不漏中文）。
function actionText(name, args, en) {
  const a = ACTIONS[name] || { zh: name, en: name };
  const label = en ? a.en : a.zh;
  const x = args || {};
  let detail = '';
  switch (name) {
    case 'web_search': detail = String(x.query || ''); break;
    case 'open_page': detail = String(x.url || ''); break;
    case 'create_agent': detail = String(x.name || ''); break;
    case 'write_agent_file': detail = String(x.file || ''); break;
    case 'set_theme_colors': detail = String(x.name || x.id || ''); break;
    case 'set_theme_css': detail = String(x.name || ''); break;
    case 'delete_theme': detail = String(x.id || ''); break;
    default: detail = '';
  }
  if (!detail) return label;
  return label + (en ? ': ' : '：') + detail;
}

// ---------- 管理类工具（元灵专用） ----------
// 描述文本双语：这些字会进请求体发给模型——英文界面却收到中文工具说明，
// 模型就会用中文思考和作答（用户反馈的「创建提示没国际化」主体就是这里）。
function manageTools(en) {
  const D = (zh, enS) => (en ? enS : zh);
  return [
    {
      type: 'function',
      function: {
        name: 'create_agent',
        description: D('新建一个 Rincy 智能体。用户要求"创建/新建/加一个智能体"时用它。建好后用户能在界面里继续编辑。',
          'Create a new Rincy agent. Use it when the user asks to "create/add an agent". The user can keep editing it in the UI afterwards.'),
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: D('智能体名字（必填）', 'Agent name (required)') },
            description: { type: 'string', description: D('一句话简介', 'One-line intro') },
            soul_profile: { type: 'string', description: D('完整人设：身份、经历、性格、说话习惯等', 'Full persona: identity, background, personality, speech habits, etc.') },
            speech_style: { type: 'string', description: D('说话特征（语气、口头禅风格）', 'Speech traits (tone, style of catchphrases)') },
            address_user: { type: 'string', description: D('怎么称呼用户', 'How to address the user') },
            catchphrases: { type: 'array', items: { type: 'string' }, description: D('口头禅列表', 'List of catchphrases') },
            taboo: { type: 'string', description: D('禁忌：绝不能说/绝不能做的事', 'Taboos: things it must never say or do') },
            extra_requirements: { type: 'string', description: D('额外要求（工作区规则、格式偏好等）', 'Extra requirements (workspace rules, format preferences, etc.)') },
          },
          required: ['name'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'write_agent_file',
        description: D('修改某个智能体目录下的任意文件或配置（file 是相对路径，可带子目录；SOUL.md / AGENTS.md / IDENTITY.md / memory.md / agent.json 等都可以）。content 必须是文件完整的新内容，不是增量。',
          'Modify any file or config under an agent directory (file is a relative path, subdirs allowed; SOUL.md / AGENTS.md / IDENTITY.md / memory.md / agent.json etc. all work). content must be the complete new file content, not a diff.'),
        parameters: {
          type: 'object',
          properties: {
            agent: { type: 'string', description: D('智能体 id（原样照抄管辖范围里括号中的 id）', 'Agent id (copy verbatim from the parentheses in the roster)') },
            file: { type: 'string', description: D('相对路径，如 SOUL.md', 'Relative path, e.g. SOUL.md') },
            content: { type: 'string', description: D('文件完整的新内容', 'Complete new file content') },
          },
          required: ['agent', 'file', 'content'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'set_theme_colors',
        description: D('创建或修改一套自定义颜色主题。vars 里必须给全 8 个核心颜色键。id 用小写字母/数字/连字符，不要与内置色板重名。',
          'Create or update a custom color theme. vars must contain all 8 core color keys. id: lowercase letters/digits/hyphens; do not clash with built-in palettes.'),
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: D('颜色集 id（小写字母/数字/连字符，2-24 位）', 'Color set id (lowercase letters/digits/hyphens, 2-24 chars)') },
            name: { type: 'string', description: D('显示名称，如「暮金」', 'Display name, e.g. "Dusk Gold"') },
            vars: {
              type: 'object',
              description: D('颜色变量：--bg-base / --bg-panel / --label-primary / --label-secondary / --label-tertiary / --border-light / --border-medium / --accent（另可选 --dot-ok 等状态点色）',
                'Color variables: --bg-base / --bg-panel / --label-primary / --label-secondary / --label-tertiary / --border-light / --border-medium / --accent (plus optional status-dot colors like --dot-ok)'),
              properties: {
                '--bg-base': { type: 'string' },
                '--bg-panel': { type: 'string' },
                '--label-primary': { type: 'string' },
                '--label-secondary': { type: 'string' },
                '--label-tertiary': { type: 'string' },
                '--border-light': { type: 'string' },
                '--border-medium': { type: 'string' },
                '--accent': { type: 'string' },
              },
              required: ['--bg-base', '--bg-panel', '--label-primary', '--label-secondary',
                '--label-tertiary', '--border-light', '--border-medium', '--accent'],
            },
          },
          required: ['id', 'name', 'vars'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'set_theme_css',
        description: D('创建或修改一个 CSS 主题（css 是完整 CSS 文件内容，同名覆盖）。需要外部字体时在 CSS 开头用 @rincy-resource 声明。',
          'Create or update a CSS theme (css is the complete CSS file content; same name overwrites). For external fonts declare @rincy-resource at the top of the CSS.'),
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: D('主题名，如「暮色」', 'Theme name, e.g. "Dusk"') },
            css: { type: 'string', description: D('完整 CSS 内容', 'Complete CSS content') },
          },
          required: ['name', 'css'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'delete_theme',
        description: D('删除自定义主题。kind=colors 删颜色集、kind=css 删 CSS 主题。',
          'Delete a custom theme. kind=colors deletes a color set, kind=css deletes a CSS theme.'),
        parameters: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['colors', 'css'], description: D('要删的是颜色集还是 CSS 主题', 'Whether to delete a color set or a CSS theme') },
            id: { type: 'string', description: D('主题 id 或名称', 'Theme id or name') },
          },
          required: ['kind', 'id'],
        },
      },
    },
  ];
}

// ---------- 联网类工具 ----------
function searchTools(en) {
  const D = (zh, enS) => (en ? enS : zh);
  return [
    {
      type: 'function',
      function: {
        name: 'web_search',
        description: D('联网搜索。需要实时信息、事实核查或查找资料时用它。结果不够好可以翻页（page 传 2-9）。',
          'Web search. Use it for real-time info, fact-checking, or research. If results are poor, page through (page 2-9).'),
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: D('搜索词', 'Search query') },
            page: { type: 'integer', description: D('页码，从 1 开始（默认 1）', 'Page number starting at 1 (default 1)') },
          },
          required: ['query'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'open_page',
        description: D('打开并读取某个网页的正文内容（比如搜索结果里的某一条）。',
          'Open and read the main content of a web page (e.g. one of the search results).'),
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: D('网址', 'The URL') },
          },
          required: ['url'],
        },
      },
    },
  ];
}

// 管理类工具调用 → 旧的 op 结构（复用 applyOps 的全部校验与落盘逻辑）
function manageOpFromTool(name, args) {
  const x = args || {};
  switch (name) {
    case 'create_agent':
      if (!String(x.name || '').trim()) return null;
      return { op: 'create', fields: { ...x, name: String(x.name).trim() } };
    case 'write_agent_file': {
      const agent = String(x.agent || '').trim();
      const file = String(x.file || '').trim();
      if (!agent || !file) return null;
      return { op: 'write', agent, file, content: String(x.content || '') };
    }
    case 'set_theme_colors':
      if (!String(x.id || '').trim()) return null;
      return { op: 'theme_colors', fields: { ...x } };
    case 'set_theme_css':
      if (!String(x.name || '').trim()) return null;
      return { op: 'theme_css', name: String(x.name).trim(), css: String(x.css || '') };
    case 'delete_theme': {
      const kind = String(x.kind || '').trim();
      const id = String(x.id || '').trim();
      if (!kind || !id) return null;
      return { op: 'theme_delete', kind, id };
    }
    default: return null;
  }
}

// 工具名 → 是否属于管理类（元灵专用）
const MANAGE_TOOLS = new Set(['create_agent', 'write_agent_file', 'set_theme_colors', 'set_theme_css', 'delete_theme']);

module.exports = {
  manageTools, searchTools, manageOpFromTool, actionText, MANAGE_TOOLS,
};
