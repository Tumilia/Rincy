# 发布规则（Rincy 本体 + 启动器）

> 本体（payload，本仓库）与启动器（Termux fork，独立源码树）**版本各自独立**，发布互不捆绑。

## 版本号 x.y.z

- **x++** 革命性更新
- **y++** 中等更新（功能级）
- **z++** 小修小补（修复、措辞）

## 纯文档改动不发版（2026-11-10 起）

- 只改 README / RELEASING / quick-start / 代码注释、不动任何代码与载荷资产 → **不发版**：
  不 bump 版本号、不打 tag、不打包 payload zip、不建 release，commit 直接推 main。
- 文档改动随下一次真正的发版自然带上，不单独占用版本号。
- 唯一例外：文档本身是交付物的更新（如全新使用手册章节需要立刻触达用户）——那也走正常发版，按语义升 z。

## 发什么（核心：只发变了的那个）

| 改动 | 发布物 |
|---|---|
| 只更新本体 | **只发** `rincy-payload-x.y.z.zip`（不重发任何 APK） |
| 只更新启动器 | **只发** APK（full；lite 变体若也变了则一并发）——不重发 payload zip |
| 两者都更新 | payload zip + APK，**一个 release 贴两个标签**（见下） |

## 标签与颜色（1.8.0 起）

- **载荷**：tag `vX.Y.Z`，标题以 🟦 开头
- **启动器**：tag `vX.Y.Z-launcher`（-launcher 后缀），标题以 🟧 开头
- **两者都更新**：release 绑在载荷 tag `vX.Y.Z` 上，再在**同一 commit** 打一个裸的 `vX.Y.Z-launcher` tag（不建第二个 release）；标题两个都写：`🟦 载荷 X.Y.Z + 🟧 启动器 A.B.C（说明）`
- 历史 release 已按此规范修正（2026-10-25）

## 发布流程（1.9.3 起，铁律）

1. **先放 Download**：`/sdcard/Download/` 落盘 zip / APK
2. **再容器检测**：jsdom 驱动真实 DOM 跑通主流程（导出对话框、i18n、改名）——不依赖设备
3. **再发 GitHub**：release + tag（载荷 🟦 `vX.Y.Z` / 启动器 🟧 `vX.Y.Z-launcher`）

## 禁止事项

- ❌ 启动器更新时把没变的 payload zip 再传一遍
- ❌ 本体更新时重发没变的 APK（lite/full 内嵌载荷随启动器自己的版本走）
- ❌ 已发布 release 不原地改资产；换二进制时**删除重发**（新 patch 版）

## 启动器发布：内嵌最新版本体（1.2.10 起）

- **每次发启动器，构建前把最新载荷 release zip 塞进两个 flavor 的 assets**：
  `cp rincy-payload-X.Y.Z.zip app/src/full/assets/payload.zip`（lite 同路径已有，覆盖）
- 首次运行解出即用，不用再手动导载荷；载荷升级仍以应用内升级为准
- 启动器 APK 自身版本照旧走自己的 x.y.z

## WebView 缓存纪律（1.2.10 起）

- 加载 URL 一律带缓存击穿参数：`/?lv=<启动器版本>-n<节点启动时间戳>`（RincyServer.startedAt）
- 节点每次重启 URL 必变 → 文档必新鲜；刷新按钮=带 buster 重载，不是裸 reload
- 载荷侧：静态文件带 ETag（304 重验证）+ 新页面元素一律自带"DOM 缺失就地建"自愈
- 资产引用带 `?v=<载荷版本>`（每次发版必改）

## lite 变体备注

- 包名 `com.rincy.launcher.lite`，libnode（nodejs-mobile v18.20.4）进程内嵌入，无 bootstrap
- **体积小但容易出问题**：node 与 App 同进程，后台冻结会挂服务（full 体积大但不容易出问题）
- 数据目录按包名隔离，与 full 可并存
- 载荷兼容性以 Node 18 为底线验证
