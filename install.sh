#!/bin/sh
# install.sh — Rincy 一键安装（Linux / macOS）
# 三件事：① 没装 Node 就用系统包管理器装（apt/dnf/yum/zypper/pacman/apk/brew）
#        ② npm 全局安装 rincy
#        ③ 桌面 + 应用菜单放「Rincy」快捷方式：点一下 = 拉起服务并打开浏览器
# 用法： sh install.sh    （需要装 Node 时会用到 sudo）
set -e

PORT="${RINCY_PORT:-3000}"
SUDO=""
if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then SUDO="sudo"; fi

say()  { printf '\n\033[1;36m== %s\033[0m\n' "$*"; }
ok()   { printf '\033[1;32m[OK] %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m[!] %s\033[0m\n' "$*"; }

# ── ① Node.js ──
need_node=1
if command -v node >/dev/null 2>&1; then
  major=$(node -v | sed 's/^v//' | cut -d. -f1)
  if [ "$major" -ge 18 ] 2>/dev/null; then
    ok "已装 Node $(node -v)，跳过安装"
    need_node=0
  else
    warn "Node $(node -v) 太旧（Rincy 需要 >= 18），尝试安装新版"
  fi
fi

if [ "$need_node" = 1 ]; then
  if command -v apt-get >/dev/null 2>&1; then
    say "用 apt 安装 Node.js（Debian / Ubuntu）"
    $SUDO apt-get install -y nodejs npm 2>/dev/null || { $SUDO apt-get update; $SUDO apt-get install -y nodejs npm; }
  elif command -v dnf >/dev/null 2>&1; then
    say "用 dnf 安装 Node.js（Fedora / RHEL）"; $SUDO dnf install -y nodejs npm
  elif command -v yum >/dev/null 2>&1; then
    say "用 yum 安装 Node.js（CentOS）"; $SUDO yum install -y nodejs npm
  elif command -v zypper >/dev/null 2>&1; then
    say "用 zypper 安装 Node.js（openSUSE）"; $SUDO zypper install -y nodejs npm
  elif command -v pacman >/dev/null 2>&1; then
    say "用 pacman 安装 Node.js（Arch）"; $SUDO pacman -S --noconfirm nodejs npm
  elif command -v apk >/dev/null 2>&1; then
    say "用 apk 安装 Node.js（Alpine）"; $SUDO apk add nodejs npm
  elif command -v brew >/dev/null 2>&1; then
    say "用 Homebrew 安装 Node.js（macOS）"; brew install node
  else
    warn "没找到 apt/dnf/yum/zypper/pacman/apk/brew。请手动装 Node.js 18+：https://nodejs.org/"
    warn "Debian/Ubuntu 若版本太旧，可用 NodeSource：curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - 然后 apt install -y nodejs"
    exit 1
  fi
  command -v node >/dev/null 2>&1 || { warn "Node 装完仍不可用，请手动安装 https://nodejs.org/"; exit 1; }
  major=$(node -v | sed 's/^v//' | cut -d. -f1)
  [ "$major" -ge 18 ] 2>/dev/null || warn "装到的 Node $(node -v) 低于 18，可能跑不起来——建议按上面的提示手动装新版"
  ok "Node $(node -v) 就绪"
fi
command -v npm >/dev/null 2>&1 || { warn "有 node 没 npm？请补装 npm（各发行版包名就叫 npm）"; exit 1; }

# ── ② Rincy ──
say "安装 Rincy（npm 全局）"
if ! npm install -g rincy; then
  if [ -n "$SUDO" ]; then
    warn "直接安装失败（多半是权限），用 sudo 重试 …"
    $SUDO npm install -g rincy
  else
    warn "npm 全局安装失败。试试：sudo sh install.sh"
    exit 1
  fi
fi
RVER=$(rincy v 2>/dev/null || echo '?')
ok "Rincy $RVER 安装完成"

# ── ③ 快捷方式 ──
say "创建快捷方式"
BIN_DIR="$HOME/.local/bin"
mkdir -p "$BIN_DIR"
# 点图标干的事：服务没在跑就拉起，然后开浏览器
cat > "$BIN_DIR/rincy-open" <<EOF
#!/bin/sh
# Rincy 启动器：服务没跑就拉起（后台），再打开浏览器
PORT="\${RINCY_PORT:-$PORT}"
if ! curl -s -m 1 "http://127.0.0.1:\$PORT/api/version" >/dev/null 2>&1; then
  nohup rincy >/dev/null 2>&1 &
  n=0
  while [ \$n -lt 8 ]; do
    curl -s -m 1 "http://127.0.0.1:\$PORT/api/version" >/dev/null 2>&1 && break
    sleep 1; n=\$((n+1))
  done
fi
xdg-open "http://127.0.0.1:\$PORT" >/dev/null 2>&1 || open "http://127.0.0.1:\$PORT" >/dev/null 2>&1
EOF
chmod +x "$BIN_DIR/rincy-open"

# 图标：安装时在线取（与 Android 启动器同源的 Rincy 圆标），取不到就不设，不影响使用
ICON_PATH="$HOME/.local/share/icons/rincy.png"
mkdir -p "$HOME/.local/share/icons"
for u in "https://rincy.pages.dev/assets/logo.png" \
         "https://gitee.com/MC2049/Rincy-Launcher/raw/main/app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png"; do
  curl -fsSL -m 20 "$u" -o "$ICON_PATH" 2>/dev/null && [ -s "$ICON_PATH" ] && break
  rm -f "$ICON_PATH"
done
[ -s "$ICON_PATH" ] && ok "图标就位：$ICON_PATH" || warn "图标没取到（不影响使用，快捷方式无图标）"

APP_DIR="$HOME/.local/share/applications"
mkdir -p "$APP_DIR"
{
  printf '[Desktop Entry]\nType=Application\nName=Rincy\n'
  printf 'Comment=本地智能体运行器（True. Mini. Libre.）\n'
  printf 'Exec=%s\n' "$BIN_DIR/rincy-open"
  printf 'Terminal=false\n'
  [ -s "$ICON_PATH" ] && printf 'Icon=%s\n' "$ICON_PATH"
  printf 'Categories=Network;Chat;\n'
} > "$APP_DIR/rincy.desktop"

DESKTOP_DIR="$HOME/Desktop"
command -v xdg-user-dir >/dev/null 2>&1 && DESKTOP_DIR=$(xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Desktop")
mkdir -p "$DESKTOP_DIR"
cp "$APP_DIR/rincy.desktop" "$DESKTOP_DIR/rincy.desktop"

ok "桌面快捷方式：$DESKTOP_DIR/rincy.desktop"
ok "应用菜单（开始菜单）入口：$APP_DIR/rincy.desktop"
warn "GNOME 用户首次点桌面图标若没反应，右键图标选「允许启动」（Allow Launching）。"

say "完成 ✓  点 Rincy 图标即用；终端里也有 rincy / rincy -p 端口 可用"
