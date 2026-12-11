#!/usr/bin/env bash
# Rincy 启动脚本
# 自动检查 Node.js / npm，启动服务，打开浏览器。
# 首次运行自动安装依赖（busboy / tar），之后离线可用。
# 用法：./start.sh [--no-open]   （--no-open = 不自动打开浏览器）

set -e

cd "$(dirname "$0")"
# 在 scripts/ 子目录里也能跑（载荷包那种摆法）：自动往上找一层
if [ ! -f "src/server.js" ] && [ -f "../src/server.js" ]; then cd ..; fi

PORT="${RINCY_PORT:-3000}"
URL="http://127.0.0.1:${PORT}"
OPEN_BROWSER=1
for arg in "$@"; do
  case "$arg" in
    --no-open|--no_open) OPEN_BROWSER=0 ;;
    --open) OPEN_BROWSER=1 ;;
    -p|--port) ;; # 端口交给 RINCY_PORT
  esac
done

# 终端语言跟随系统（LANG / LC_ALL；都没有则中文）
case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" in
  en*|en_US*|en-US*) SYS_LANG=en ;;
  *) SYS_LANG=zh ;;
esac
say() { # say 中文 英文
  if [ "$SYS_LANG" = "en" ]; then printf '%s\n' "$2"; else printf '%s\n' "$1"; fi
}

# 1. 检查 Node.js
if ! command -v node >/dev/null 2>&1; then
  say "没有找到 Node.js。" "Node.js was not found."
  say "" ""
  say "请先安装 Node.js 18 或更高版本：" "Install Node.js 18 or newer first:"
  say "  - Termux:        pkg install nodejs-lts" "  - Termux:        pkg install nodejs-lts"
  say "  - Debian/Ubuntu: sudo apt install nodejs npm" "  - Debian/Ubuntu: sudo apt install nodejs npm"
  say "  - macOS:         brew install node" "  - macOS:         brew install node"
  say "" ""
  say "安装后重新运行这个脚本。" "Then run this script again."
  exit 1
fi

# 2. 检查 npm
if ! command -v npm >/dev/null 2>&1; then
  say "没有找到 npm（Node.js 包管理器）。" "npm (the Node.js package manager) was not found."
  say "请先安装 Node.js 18 或更高版本：" "Install Node.js 18 or newer first:"
  say "  - Termux:        pkg install nodejs-lts" "  - Termux:        pkg install nodejs-lts"
  say "  - Debian/Ubuntu: sudo apt install nodejs npm" "  - Debian/Ubuntu: sudo apt install nodejs npm"
  say "  - macOS:         brew install node" "  - macOS:         brew install node"
  exit 1
fi

# 3. 检查/安装依赖（首次运行自动安装，之后离线可用）
if [ ! -d "node_modules" ]; then
  if [ ! -f "package.json" ]; then
    say "错误：未找到 package.json，无法安装依赖。" "Error: package.json not found — cannot install dependencies."
    exit 1
  fi
  say "首次运行，正在安装依赖（busboy / tar）…" "First run: installing dependencies (busboy / tar)…"
  if ! npm install --no-audit --no-fund; then
    say "" ""
    say "依赖安装失败。请检查网络后重新运行此脚本。" "Dependency installation failed. Check your network and run this script again."
    say "也可手动执行：npm install" "Or run it manually: npm install"
    exit 1
  fi
fi

# 4. 验证关键依赖是否存在（防止 node_modules 残缺）
for dep in busboy tar; do
  if [ ! -d "node_modules/$dep" ]; then
    say "警告：node_modules/$dep 缺失，正在重新安装依赖…" "Warning: node_modules/$dep is missing — reinstalling dependencies…"
    npm install --no-audit --no-fund || {
      say "依赖安装失败，请检查网络后重试。" "Dependency installation failed; check your network and retry."
      exit 1
    }
    break
  fi
done

# 5. 检查 Node 版本
NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 18 ]; then
  say "Node.js 版本太低（当前 $(node -v)），需要 18 或更高。" "Node.js is too old (current: $(node -v)); 18 or newer is required."
  exit 1
fi

# 6. 启动服务（后台）
say "正在启动 Rincy…" "Starting Rincy…"
if [ "$OPEN_BROWSER" = "1" ]; then export RINCY_OPEN=1; else unset RINCY_OPEN; fi
node src/server.js &
SERVER_PID=$!

# 7. 等端口就绪
for i in $(seq 1 30); do
  if curl -s -o /dev/null "${URL}" 2>/dev/null; then
    break
  fi
  sleep 0.3
done

# 8. 打开浏览器
say "Rincy 已启动：${URL}" "Rincy is running: ${URL}"
if [ "$OPEN_BROWSER" = "1" ]; then
  if command -v termux-open-url >/dev/null 2>&1; then
    termux-open-url "${URL}"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "${URL}" >/dev/null 2>&1 &
  elif command -v open >/dev/null 2>&1; then
    open "${URL}"
  else
    say "请手动在浏览器打开：${URL}" "Please open it in your browser manually: ${URL}"
  fi
else
  say "已跳过自动打开浏览器（--no-open）。" "Skipped opening the browser (--no-open)."
fi

# 9. 等用户 Ctrl+C 退出
trap "echo ''; say '正在关闭 Rincy…' 'Shutting Rincy down…'; kill ${SERVER_PID} 2>/dev/null; exit 0" INT TERM
wait ${SERVER_PID}
