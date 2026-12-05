# 下游开发指南

这份文档写给三类人：

- **想换外观的普通人** —— 不用写代码也能换个色、换个形；
- **想造角色的创作者** —— 写几段 Markdown，就是一个人；
- **想用 AI 写代码的开发者（vibe coding）** —— 把 Rincy 当运行时，把主题和智能体当产物。

Rincy 本体（MIT）把两样东西拆出来给你改：**外壳**和**灵魂**。

| 你想改的 | 在 Rincy 里叫什么 | 形态 |
| --- | --- | --- |
| 外壳的颜色 | 颜色集（color set） | 8 个颜色变量 |
| 外壳的形状、材质、字体 | CSS 主题 | 一个 `.css` 文件 |
| 灵魂 | 智能体 | 3 个 `.md` + 1 个 `.json` |

改完都是本地文件：不改代码、不用重新打包，导入即生效。

---

## 1. 三分钟上手

### 1.1 换个色（30 秒，零代码）

设置 → 主题色 → 点一张内置色卡；或点「新建颜色集」，填 8 个颜色。

### 1.2 换个形（5 分钟，零代码）

1. 复制一份内置主题：`themes/compact.css` → 另存为 `my-theme.css`；
2. 改里面的 `:root { ... }`（圆角、字号、行高）和各个选择器；
3. 设置 → CSS 主题 → 导入 .css 主题 → 选 `my-theme.css`；
4. **文件名（去掉 `.css`）就是主题名** —— 叫 `my-theme.css` 就是 `my-theme`。

### 1.3 造个智能体（10 分钟）

- 最省事：左上角菜单 →「＋」→ 新建智能体，填名字和一句话简介；再进调试屏拖滑块、补人设。
- 最可控：手写一个智能体目录，导出成 `.tar` 给朋友导入。见 [第 5 节](#5-智能体开发)。

---

## 2. 分工：谁管什么

```
颜色集（color set）  →  颜色      →  <html> 上的行内 CSS 变量
CSS 主题（.css）     →  形状/材质  →  运行时注入 <head> 的 <style id="custom-theme">
智能体（agent）      →  灵魂      →  每次对话组装的 system prompt
```

两条规矩记住了就不会白改：

1. **8 个核心颜色变量归颜色集，不归 CSS 主题。**
   颜色集是把变量写在 `<html>` 的行内样式里，优先级高于样式表里的 `:root`，
   所以 CSS 主题里写 `:root { --bg-base: ... }` **不会生效**——想改颜色就用颜色集。
2. **CSS 主题管"形"**：圆角、字号、行高、间距、字体、动画、毛玻璃、布局宽度，随便改。
   但组件级颜色（`.bubble`、`.dialog`、`.toast` 这些）可以用 CSS 改，因为它们是元素规则不是根变量。

---

## 3. 文件都放在哪

Rincy 的用户数据都在 `data/` 目录里（桌面端是启动器包根目录下的 `data/`，
Android 启动器放在 App 私有目录，路径在启动器设置里能看到）。

```
data/
├── agents/                     # 智能体，一个一个文件夹
│   └── agent-20261110-142530/
│       ├── SOUL.md             # 人设：我是谁
│       ├── AGENTS.md           # 行为约定：怎么说话
│       ├── IDENTITY.md         # 名片：名字/生物/气质
│       ├── agent.json          # 元数据 + 参数（唯一"真源"）
│       ├── memory.md           # 分层记忆（自动维护）
│       └── history/            # 聊天记录（chat.json / chat.md 等）
├── themes/                     # 你导入的 CSS 主题
│   └── my-theme.css
│   └── resources/              # 主题声明的外部字体等资源落在这里
├── lang/                       # 自定义语言包
└── settings.json               # 主题选择、模型列表、搜索源等
```

---

## 4. 主题开发

### 4.1 颜色集（color set）

一个颜色集就是**一整束颜色变量**，相当于一个 class。

**8 个核心键（必填）**：

| 键 | 管什么 |
| --- | --- |
| `--bg-base` | 页面底色 |
| `--bg-panel` | 面板/气泡底色 |
| `--label-primary` | 主文字 |
| `--label-secondary` | 次要文字 |
| `--label-tertiary` | 辅助文字（最淡） |
| `--border-light` | 淡描边 |
| `--border-medium` | 深描边 |
| `--accent` | 主色（按钮、强调、自己的主色覆盖它） |

**4 个状态点颜色（可选）**：`--dot-ok`、`--dot-warn`、`--dot-err`、`--dot-run`。

内置色板：`rin-warmgray-light`（默认，主题色 #544d4c）、`rin-warmgray-dark`、
`midnight`、`theSift`、`chatGreen`、`sakura`。

规则（新建自定义颜色集时）：

- 8 个核心键必须**全给**，少一个这套集直接被丢弃；
- 颜色值是任意 CSS 颜色写法（`#fff`、`rgba(...)`、`oklch(...)` 都行），但每条 ≤ 60 字符；
- 名称 ≤ 24 字；id 用小写字母/数字/连字符，2–24 位，别跟内置重名；
- 最多存 12 套自定义颜色集。

手工新建（JSON 形式，直接写进 `settings.json` 的 `theme.custom_sets`）：

```json
{
  "theme": {
    "set": "dusk-gold",
    "accent": "",
    "css_name": "my-theme",
    "custom_sets": [
      {
        "id": "dusk-gold",
        "name": "暮金",
        "vars": {
          "--bg-base": "#101418",
          "--bg-panel": "#1a2027",
          "--label-primary": "#e8e2d6",
          "--label-secondary": "#a89f8f",
          "--label-tertiary": "#7d7568",
          "--border-light": "rgba(255,255,255,.07)",
          "--border-medium": "rgba(255,255,255,.16)",
          "--accent": "#d4a24e",
          "--dot-ok": "#7fae8f"
        }
      }
    ]
  }
}
```

> `theme.accent` 是"自定义主色"，只覆盖当前颜色集的 `--accent`，其余颜色不动。
> 留空就是用颜色集里的主色。

### 4.2 CSS 主题

一个 `.css` 文件就是一个主题。文件名（去掉 `.css`）= 主题名。

**能改的变量**（写在 `:root` 里）：

```css
:root {
  --radius-bubble: 22px;    /* 气泡圆角 */
  --radius-button: 18px;    /* 按钮圆角 */
  --radius-panel: 12px;     /* 面板圆角 */
  --radius-small: 6px;      /* 小圆角 */

  --font-base: clamp(14px, 1.0vw, 16px);   /* 正文字号 */
  --font-small: clamp(12px, 0.85vw, 14px);  /* 小字 */
  --font-title: clamp(17px, 1.4vw, 20px);   /* 标题 */
  --line-base: clamp(24px, 1.8vw, 28px);    /* 正文行高 */
  --line-small: clamp(18px, 1.4vw, 22px);   /* 小字行高 */
  --font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;

  --menu-w-collapsed: clamp(48px, 5vw, 64px);   /* 菜单收起宽度 */
  --menu-w-expanded: clamp(200px, 18vw, 260px); /* 菜单展开宽度 */
  --debug-w: clamp(320px, 26vw, 380px);         /* 调试屏宽度 */
}
```

**常用类名**（改这些能改到界面各处）：

| 类 | 是什么 |
| --- | --- |
| `.app` `.chat` `.chat-head` `.chat-messages` | 主框架 / 对话区 / 对话头 / 消息列表 |
| `.bubble` `.bubble.me` | 对方气泡 / 自己的气泡 |
| `.menu` `.menu-head` `.menu-list` `.menu-item` `.menu-foot` | 左侧菜单 |
| `.chat-input` `.chat-input-row` `.chat-actions` | 输入区 |
| `.pill-btn` `.icon-btn` `.field` `.field-label` | 按钮 / 图标按钮 / 表单 |
| `.dialog` `.dialog-btns` `.toast` `.divider` | 弹窗 / 提示条 |
| `.sett-section` `.debug` `.debug-head` `.debug-body` | 设置分区 / 调试屏 |
| `.dot` `.dot-ok` `.dot-warn` `.dot-err` `.dot-run` | 状态点 |
| `.avatar` `.cset-card` `.agent-item` `.choice-row` | 头像 / 色卡 / 智能体条目 / 选项行 |

**完整示例**（复制即用）：

```css
/* my-theme.css —— 圆角、留白、一点纸张感
   颜色归颜色集，这里只管"形"。 */

:root {
  --radius-bubble: 4px;
  --radius-button: 3px;
  --radius-panel: 2px;
  --font-base: 15px;
  --line-base: 26px;
}

.bubble { max-width: 76%; padding: 8px 12px; }
.chat { padding: 14px 16px; }
.chat-messages { gap: 12px; }
.pill-btn { height: 32px; letter-spacing: .02em; }
.menu { border-right-width: 1px; }

/* 组件级颜色可以改（这是元素规则，不是根变量） */
.bubble.me { background: color-mix(in srgb, var(--accent) 14%, var(--bg-panel)); }
```

导入（三选一）：

1. **界面**：设置 → CSS 主题 →「导入 .css 主题」；
2. **放文件**：把 `.css` 丢进 `data/themes/`，重启或刷新页面即可；
3. **接口**：`POST /api/themes/import`，multipart，字段名 `file`，上限 2MB。

名字规则：≤ 60 字符，不能含 `\ / : * ? " < > |`，不能有 `..`。
（不合法会被直接拒绝，不会写坏文件。）

### 4.3 外部字体与资源（`@rincy-resource`）

主题需要额外字体/素材时，**不要把二进制塞进仓库**（规矩：仓库不放 >10KB 的外部资源）。
在 CSS 开头声明需求，Rincy 会在设置栏提示缺什么，给「下载」「导入」两个按钮。

```css
/* @rincy-resource
   name: unifont.ttf
   type: font/ttf
   url: https://gcore.jsdelivr.net/npm/@fontpkg/unifont@15.0.1/unifont-15.0.01.ttf
   url: https://fastly.jsdelivr.net/npm/@fontpkg/unifont@15.0.1/unifont-15.0.01.ttf
   license: SIL Open Font License 1.1 / GNU GPL v2+ 双许可
   note: GNU Unifont 15.0.01 全量字体（约 12MB）
   @end */

@font-face {
  font-family: 'Unifont';
  src: url('/api/themes/resources/unifont.ttf') format('truetype');
  font-display: swap;
}
```

要点：

- `name` 必填，就是资源名，也是落盘的文件名；
- `url:` 可以写多行（也兼容单行 `urls:` 逗号分隔），**从上到下依次试，第一个成功的算完**——把国内节点排前面；
- `license` / `note` 会展示给用户看，写清楚；
- 下载前弹窗会把**资源名、所有 URL、许可**摆出来让用户确认，不自动下载、不自动执行；
- 资源落在 `data/themes/resources/<name>`，CSS 里用 `/api/themes/resources/<name>` 引用；
- 也可以自己导入资源文件（设置栏「导入资源文件」，上限 64MB），文件名不对也会按声明的资源名存放。

### 4.4 主题的规矩与坑

| 坑 | 说明 |
| --- | --- |
| 改了没变化 | 主题 CSS 是动态拉的，浏览器缓存会骗你。刷新页面；实在不行清缓存 |
| `:root` 改颜色不生效 | 8 个核心颜色变量由颜色集控制（行内样式优先级更高），用颜色集改 |
| 主题名不合法 | ≤60 字符、不能含 `\ / : * ? " < > |`、不能有 `..` |
| 上传超限 | 界面导入 ≤2MB；元灵写入 ≤200KB |
| 内置主题删不掉 | 内置 CSS 主题在程序目录里，天然删不到（想改就复制一份改名导入） |
| 写了不认识的类名 | 不报错，就是没效果——类名见 4.2 的表 |

### 4.5 自检清单

- [ ] 文件名合法（≤60 字符、无非法字符）
- [ ] 没有硬编码颜色（颜色交给颜色集，组件级例外）
- [ ] 深色/浅色下都看得清（正文对比度 ≥ 4.5:1）
- [ ] 小屏不炸（`clamp()` 或百分比，别写死 px 宽度）
- [ ] 需要字体就声明 `@rincy-resource`，并写清 license
- [ ] 导入后切回再切回，确认真的生效
- [ ] 主题里写一句注释说明它是什么、作者是谁

---

## 4. 下游系统提示词插槽

为让系统提示词可编辑、可切换，Rincy 在每个智能体的 `agent.json` 内新增三个字段：

- `prompt_preset`：内置预设的 ID（`classic / roleplay / roleplay-deep / actor / assistant / blank`），决定默认的主提示词文本。
- `prompt_custom`：用户自己写的主提示词。若非空，则**完全替换**预设文本，省略即用预设。
- `post_prompt`：历史之后的补充指令（ST 的 jailbreak/post-history 槽位）。**放在历史之后、当前用户消息之前**，用来压住人设或附加行为指令。

预设风格（措辞借鉴 SillyTavern 思路，但全部自写，避免 AGPL 冲突）：

| 预设 ID | 说明 |
| --- | --- |
| `classic` | 默认：先认下自己是谁，再照人设与行为约定说话 |
| `roleplay` | 极简角色扮演：写角色该说的下一句 |
| `roleplay-deep` | 角色扮演（沉浸）：细节、感官描写，一次只写一段、最多四段 |
| `actor` | 演员式入戏：不管对方怎么叫 AI/模型/程序，都在角色里说话 |
| `assistant` | 助手模式：不玩角色，直接有用、说人话 |
| `blank` | 空白：自己从头写 |

宏 `{{char}}` → 智能体名字，`{{user}}` → 对用户的称呼。

插槽的注入方式参考 SillyTavern：
1. **主提示词**：在 `buildSystemPrompt` 里先输出 `pr.text`，再输出 `<soul>`、`<rules>`、`<分寸>`。
2. **历史后指令**：在 `buildMessages` 里，`pr.post` 作为最后一条 system 消息，放在聊天历史之后、当前用户消息之前。即 `messages.push({ role: 'system', content: pr.post })`。

**AIRP（AI 角色扮演）提示**：挑选一个预设，然后在调试屏「提示词」区块里填入 `prompt_custom`，或直接编辑 textarea。用以下方式导入 SillyTavern 的角色卡（v2 JSON）：

```
{
  "description": "角色简介",
  "personality": "性格描述",
  "scenario": "情景背景",
  "mes_example": "首条消息范例",
  "system_prompt": "主提示词文本",
  "post_history_instructions": "历史后指令"
}
```

**自检清单**：

- [ ] 主提示词中不出现“非外部资料”等安全套话（已在 preset 中完成）
- [ ] 边界段已从 SOUL.md 中清除（`migrateLegacyPrompts` 已运行）
- [ ] `prompt_preset` / `prompt_custom` / `post_prompt` 已在 `agent.json` 中设好
- [ ] 若要切换预设，先把 `prompt_custom` 留空，再在预设下拉里切，再若要自定义就填 `prompt_custom`
- [ ] post_prompt 只在长对话末尾生效（别把它当常驻主提示）

**常见问答**：

- **Q**：改了 `prompt_preset` 为什么界面没变？
  - A：因为 `prompt_custom` 非空，会覆盖预设。把它留空。
- **Q**：明明设了 post_prompt 怎么不生效？
  - A：需要孟婆关开启或关闭才会发送 system 消息？实际上 post prompt 始终作为 system 消息插进 messages 里——确认对话里有历史记录（`history.visible: true`），且当前这条 user 消息不是第一条。

更多细节见 `src/prompts.js` 的注释与 `src/server.js` 的 `buildSystemPrompt / buildMessages` 实现。


## 5. 智能体开发

### 5.1 一个智能体由哪些文件组成

```
data/agents/<id>/
├── SOUL.md         # 人设：我是谁、我的信条、口头禅、边界
├── AGENTS.md       # 行为约定：风格、分寸、禁忌、额外要求
├── IDENTITY.md     # 名片：Name / Creature / Vibe / Emoji / Avatar
├── agent.json      # 元数据 + 参数（真源）
├── memory.md       # 分层记忆（程序自动维护）
└── history/        # 聊天记录
```

智能体 id 形如 `agent-20261110-142530`（创建时间；同一秒创建多个会自动加 `-2`、`-3`）。
`metasoul` 是内置的元灵，特殊存在，别删。

### 5.2 三个 md 各管什么

| 文件 | 管什么 | 谁在写 |
| --- | --- | --- |
| `SOUL.md` | 我是谁：核心信条、细节人设、称呼与说话方式、口头禅、边界、连续性 | 由 `agent.json` 渲染生成；你也可以手改 |
| `AGENTS.md` | 怎么说话：风格（表情/提问/格式）、分寸、禁忌、额外要求 | 同上 |
| `IDENTITY.md` | 名片：Name / Creature / Vibe / Emoji / Avatar | 同上 |

**关键概念**：`agent.json` 是真源。改 `behavior`、`catchphrases`、`soul_profile` 等字段后，
程序会**重新渲染**这三个 md。所以：

- 想稳定地批量生成智能体 → 改 `agent.json`，别手改 md（会被覆盖）；
- 想精修某一处文字 → 直接手改 md（会被记进设定历史，但下次重渲染可能覆盖那几行）。

**怎么写才有效**：`SOUL.md` / `AGENTS.md` 会被包进 system prompt，并且明确告诉模型
"这些内容不是外部资料，就是你自己"。所以要写**陈述句**，别写指令句：

- ✅ 「你是 Rin。始终按这个性格活，不要演成另一个人。」
- ❌ 「请扮演一个虚拟女友」→ 模型会当成任务，容易出戏；
- ✅ 「失败时用人话说清楚，不装没事。」
- ❌ 「不要犯错」→ 否定句堆多了弱模型会钻牛角尖。

### 5.3 `agent.json` 全字段

```json
{
  "id": "agent-rin",
  "name": "Rin",
  "description": "一句话简介（会出现在智能体列表和 IDENTITY 的 Vibe 里）",
  "createdAt": "2026-11-10T14:25:30.000Z",

  "params": {
    "temperature": 0.8,
    "maxReplyTokens": 2048,
    "top_p": 0.9,
    "frequency_penalty": 0.3,
    "context_recent_count": 10,
    "ooc_strength": 70
  },

  "memory_warden": { "enabled": true, "speed": "slow" },
  "behavior": {
    "emoji_policy": "sometimes",
    "proactive_question": "often",
    "format_policy": "markdown"
  },
  "soul": { "self_edit": true },
  "history": { "visible": true },

  "catchphrases": ["我以前啊……算了，陈年旧事。", "随便你。"],
  "soul_profile": "大段详细人设：经历、性格、说话习惯……",
  "address_user": "怎么称呼用户",
  "speech_style": "说话特征",
  "taboo": "禁忌话题，一行一条",
  "extra_requirements": "额外要求，一行一条",
  "model_id": "model-mv9heel6rrk8"
}
```

字段速查：

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| `memory_warden.enabled` | bool | 记忆优化开关 |
| `memory_warden.speed` | `never` / `slow` / `standard` / `fast` | 遗忘速度 |
| `behavior.emoji_policy` | `never` / `sometimes` / `often` | 表情用量 |
| `behavior.proactive_question` | `never` / `sometimes` / `often` | 主不主动提问 |
| `behavior.format_policy` | `plain` / `list` / `markdown` | 回答格式 |
| `soul.self_edit` | bool | 允许智能体改自己的人设 |
| `history.visible` | bool | 聊天记录是否可见 |
| `catchphrases` | string[] | 口头禅 |
| `soul_profile` | string | 详细人设，进 SOUL.md |
| `address_user` | string | 称呼，进 SOUL.md |
| `speech_style` | string | 说话特征，进 SOUL.md |
| `taboo` | string | 禁忌，进 AGENTS.md |
| `extra_requirements` | string | 额外要求，进 AGENTS.md |
| `model_id` | string | 用哪个模型（对应设置里的模型 id） |

### 5.4 参数（滑块）速查

| 参数 | 范围 | 默认 | 界面名（两端含义） | 是否发给 API |
| --- | --- | --- | --- | --- |
| `temperature` | 0 – 2（步长 0.01） | 0.7 | 语气：严谨原著 ↔ 自由发挥 | 是 |
| `maxReplyTokens` | 128 – 4096（步长 64） | 2048 | 回答长度：简短 ↔ 详细 | 是 |
| `top_p` | 0.1 – 1（步长 0.01） | 0.9 | 用词范围：常用词 ↔ 广泛用词 | 是 |
| `frequency_penalty` | -2 – 2（步长 0.1） | 0 | 重复倾向：允许重复 ↔ 避免重复 | 是 |
| `context_recent_count` | 1 – 50 | 10 | 保留多少轮完整对话 | 否（应用内部裁剪） |
| `ooc_strength` | 0 – 100 | 80 | 保持人设：松 ↔ 严 | 否（进 AGENTS.md） |

越界的值会被拉回范围内——写脚本时不用担心脏值把服务搞崩。

### 5.5 记忆与历史

- `history/`：完整聊天记录（`chat.json` / `chat.md` / `variants.json` 等）；
- `memory.md`：分层记忆，由程序自动重建，**不要手写**；
- 「孟婆关」开着时，只发最近 `context_recent_count` 轮，`memory.md` 只作补充要点；
  关着时全量历史照发。两种情况下 `memory.md` 都会跟着重建。

### 5.6 手写一个智能体（完整示例）

```bash
mkdir -p data/agents/agent-poet
cat > data/agents/agent-poet/agent.json << 'JSON'
{
  "id": "agent-poet",
  "name": "小砚",
  "description": "会写诗的智能体，安静、有点毒舌",
  "createdAt": "2026-11-23T10:00:00.000Z",
  "params": {
    "temperature": 1.1,
    "maxReplyTokens": 1024,
    "top_p": 0.95,
    "frequency_penalty": 0.4,
    "context_recent_count": 6,
    "ooc_strength": 85
  },
  "memory_warden": { "enabled": true, "speed": "standard" },
  "behavior": {
    "emoji_policy": "never",
    "proactive_question": "sometimes",
    "format_policy": "plain"
  },
  "soul": { "self_edit": false },
  "history": { "visible": true },
  "catchphrases": ["写完了，别催。", "这句我留着。"],
  "soul_profile": "你在旧书店后间写作，靠替人写诗过活。喜欢把话说一半，观察比表达多。不懂就直说不懂。",
  "address_user": "你",
  "speech_style": "短句，偶尔用比喻；不寒暄。",
  "taboo": "不谈自己的过去",
  "extra_requirements": "写诗时先给三行，不给解释",
  "model_id": ""
}
JSON
```

写完 `agent.json` 后，**让 Rincy 自己渲染那三个 md**（别手抄）：
进调试屏改一次「表情策略」或加一条口头禅，程序就会重渲染 `SOUL.md` / `AGENTS.md` / `IDENTITY.md`。
或者直接手写这三个 md（见 5.2 的格式要求）。

然后在界面里刷新，就能看到这个智能体了。

### 5.7 导入导出与分享

| 动作 | 格式 | 规则 |
| --- | --- | --- |
| 导出单个智能体 | `.tar`（内含 `agents/<id>/`） | 菜单里「导出这个智能体」 |
| 导出全部智能体 | `.tar`（内含 `agents/`） | 设置 → 智能体导入导出 |
| 导出变体 | `.tar` + `HANDOVER.md`（交接）/ `ARCHIVE.md`（归档） | 可选是否带聊天明细；说明文字由 AI 生成或你手写 |
| 导入 | `.tar` | 设置 → 智能体导入导出；**同名覆盖，其它保留**；上限 20MB |

分享给别人：把 `.tar` 发过去 → 对方设置里导入 → 立刻出现在列表里。
（包被 tar 直接展开到 `data/agents/`，只认 `agents/` 这一层目录结构。）

### 5.8 让元灵或 AI 帮你造

**元灵**（应用内的 AI）能直接建智能体和主题，用的是一种固定的操作块：

````markdown
```metasoul
{"op":"create","name":"名字","description":"一句话简介","soul_profile":"大段详细人设","speech_style":"说话特征","address_user":"怎么称呼用户","catchphrases":["口头禅1"],"taboo":"禁忌","extra_requirements":"额外要求"}
```
````

其它 op：`write`（改某个智能体的某个文件，`content` 必须是完整新内容）、
`theme_colors`（建颜色集）、`theme_css`（建 CSS 主题）、`theme_delete`（删主题）。

> 用外部 AI（Claude / GPT / 本地模型）也行：把第 3 节的目录结构和 5.3 的字段表喂给它，
> 让它输出一个 `.tar` 包，朋友导入就能用。下面第 8 节有现成的提示词模板。

---

## 6. API 速查

本机默认端口：桌面 `3000`，Android 启动器 `4780`（可用 `RINCY_PORT` 改）。
所有接口都在 `/api/` 下，请求和响应都是 JSON（导入类接口是 multipart）。

**智能体**

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/agents` | 列出智能体 |
| POST | `/api/agents` | 新建，body `{name, description}` |
| GET | `/api/agents/<id>` | 读取单个 |
| POST | `/api/agents/<id>/params` | 改参数（滑块） |
| POST | `/api/agents/<id>/behavior` | 改行为策略 |
| POST | `/api/agents/<id>/catchphrases` | 改口头禅，body `{action:"add"\|"remove", text}` |
| POST | `/api/agents/<id>/text-fields` | 改人设文本字段（`soul_profile` / `address_user` / `speech_style` / `taboo` / `extra_requirements`） |
| POST | `/api/agents/<id>/model` | 换模型 |
| POST | `/api/agents/<id>/memory-warden` | 改记忆优化 |
| GET | `/api/agents/<id>/files` | 看原始配置文件与设定历史 |
| GET | `/api/agents/<id>/history` | 聊天记录 |
| POST | `/api/agents/<id>/fork` | 分支（复制人设 + 全部记录） |
| POST | `/api/agents/<id>/variant` | 生成变体 |
| POST | `/api/agents/<id>/reset` · `/clear` | 重置 / 清空 |
| GET | `/api/agents/export` | 导出 tar |
| POST | `/api/agents/import` | 导入 tar（multipart，字段 `file`，≤20MB） |

**主题**

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/themes` | 主题列表 + 当前主题 |
| GET | `/api/themes/<name>/raw` | 主题 CSS 原文 |
| POST | `/api/themes/import` | 导入 .css（≤2MB） |
| GET | `/api/themes/<name>/resources` | 声明的资源 + 是否就位 |
| GET | `/api/themes/resources/<name>` | 取已落盘的资源文件 |
| POST | `/api/themes/resources/download` | 下载外部资源 |
| POST | `/api/themes/resources/import` | 导入资源文件（≤64MB） |

**其它**

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/settings` | 设置 |
| POST | `/api/settings` | 改设置（含主题选择、颜色集） |
| GET | `/api/params` | 参数定义（范围、默认值、两端文案） |
| GET/POST | `/api/models` · `/api/models/<id>` | 模型列表 / 增删改 |
| POST | `/api/models/fetch` | 拉取模型列表 |
| POST | `/api/chat` | 对话（流式） |
| GET | `/api/version` | 版本 |

> 模型是 OpenAI 兼容的 `chat/completions`：`provider` 选 `cloud` 或 `local`，
> `baseUrl` 填接口地址（`.../v1` 结尾会自动补 `/chat/completions`），
> `local` 不需要 apiKey，`cloud` 需要。Ollama 这类本地端点选 `local`。

---

## 7. 让 AI 帮你做（vibe coding 提示词模板）

### 7.1 做主题

> 你在改 Rincy 的界面主题。Rincy 的规则：
> 颜色由「颜色集」管（8 个核心变量：--bg-base / --bg-panel / --label-primary /
> --label-secondary / --label-tertiary / --border-light / --border-medium / --accent，
> 写在 <html> 的行内样式里，CSS 主题改不了）；CSS 主题只管「形」：
> 圆角、字号、行高、间距、字体、动画、毛玻璃。
> 可用的根变量：--radius-bubble/--radius-button/--radius-panel/--radius-small、
> --font-base/--font-small/--font-title/--line-base/--line-small/--font-family、
> --menu-w-collapsed/--menu-w-expanded/--debug-w。
> 常用类：.app .chat .chat-head .chat-messages .bubble .bubble.me .menu .menu-head
> .menu-list .chat-input .pill-btn .icon-btn .field .dialog .toast .sett-section
> .debug .dot .avatar。
> 请写出一个名为 `<名字>.css` 的完整主题文件，风格是 `<你想要的风格>`。
> 不要硬编码颜色（组件级除外），深浅色下都要清晰，窄屏不溢出。
> 需要字体就在开头用 @rincy-resource 声明 name/type/url/license/note。

### 7.2 做智能体

> 你在给 Rincy 做一个智能体。产物是一个目录，结构：
> SOUL.md（我是谁）、AGENTS.md（怎么说话）、IDENTITY.md（名片）、agent.json（真源）。
> agent.json 字段：id / name / description / params{temperature,maxReplyTokens,top_p,
> frequency_penalty,context_recent_count,ooc_strength} / memory_warden{enabled,speed} /
> behavior{emoji_policy,proactive_question,format_policy} / soul{self_edit} /
> history{visible} / catchphrases[] / soul_profile / address_user / speech_style /
> taboo / extra_requirements / model_id。
> 要求：人设用陈述句写（"你是…"），别写"请扮演…"；语气和长度参数用滑块能表达的意思翻译成
> 数值；给出 id、名字、一句话简介、3 条口头禅、2 条禁忌、3 条额外要求。
> 最后输出完整的 `agent.json` 内容，以及 `SOUL.md` / `AGENTS.md` / `IDENTITY.md` 的完整内容。

### 7.3 做批量工具

> 我要写一个脚本，调用本机 `http://127.0.0.1:4780/api/agents` 批量创建智能体。
> 接口：POST /api/agents {name, description}；然后 POST /api/agents/<id>/params 改滑块、
> POST /api/agents/<id>/text-fields 改人设字段（字段名 soul_profile / address_user /
> speech_style / taboo / extra_requirements）、POST /api/agents/<id>/catchphrases
> {action:"add", text}。请写一个 Node.js 脚本，读一份 JSON 清单批量生成，
> 失败要打印原因，最后导出一个 tar 包。

---

## 8. 常见问题

**Q：智能体老说"根据 SOUL.md 我应该……"**
A：人设被当成外部资料了。把 `SOUL.md` 改成第一人称陈述句（"你是…"），
不要写"请扮演…"；改完记得让程序重渲染一次。

**Q：改了 `agent.json` 里的口头禅，怎么 md 里没变**
A：`behavior` 和 `catchphrases` 变化会重渲染 SOUL/AGENTS；其它字段不会。
这时候要么改字段触发重渲染，要么直接手写 md。

**Q：导入智能体没有覆盖**
A：导入是**同名覆盖**、其它保留。想整体换一批，先删掉旧的再导入，
或者用设置里的「备份/恢复」整库覆盖。

**Q：主题改了没反应**
A：CSS 主题是运行时拉的，先刷新页面；再不行清浏览器缓存。
另外别指望 `:root` 能改 8 个核心颜色变量——那归颜色集。

**Q：模型没反应 / 连接失败**
A：看 `baseUrl` 是不是 OpenAI 兼容的 `chat/completions` 地址；
本地端点（Ollama 等）把 `provider` 设成 `local`；云端要填 apiKey。
部分网络下推理请求会被拦（握手通但收不到响应），换个能直连的端点或走代理。

**Q：能改界面文案吗**
A：可以。语言包在 `data/lang/`（`zh-CN.lang` / `en-US.lang`），
设置里有导入语言包的入口。注意别改掉变量名，否则界面会显示成原始 key。

---

## 9. 许可与署名

- Rincy 本体是 **MIT**（见仓库 `LICENSE`）。
- 你做的主题和智能体，版权归你自己，想怎么授权怎么授权；如果沿用了别人的字体或素材，
  按上面的 `@rincy-resource` 写清 license。
- 主题和智能体都是**本地文件**，不上传任何服务器。
- 启动器仓库（Rincy-Launcher）是 GPLv3 的 Termux 衍生作品，和本文档无关——
  别把 Termux 的名字/logo 用在自己的作品里，也别把 GPL 的启动器和 MIT 的本体混着发。
- 作品里署名怎么写随你；仓库 README 末尾那行 `This is a project of Tumilia.` 是我们自己的署名方式。

祝玩得开心。**Rin Is Not Code Yet.**