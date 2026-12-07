@echo off
rem install.bat — Rincy 一键安装（Windows 10 / 11）
rem 三件事：[1] 没装 Node 就用 winget 装  [2] npm 全局装 rincy  [3] 桌面+开始菜单快捷方式
rem 用法：双击，或 cmd 里跑 install.bat

setlocal
set "PORT=3000"
if defined RINCY_PORT set "PORT=%RINCY_PORT%"

echo.
echo == [1/3] 检查 Node.js ==
set "PATH=%PATH%;C:\Program Files\nodejs;%APPDATA%\npm"
where node >nul 2>&1
if %errorlevel%==0 (
  for /f "delims=v. " %%i in ('node -v') do set "NVMJ=%%i"
  if !NVMJ! GEQ 18 (
    echo [OK] 已装 Node !NVMJ!.x，跳过安装
    goto node_ok
  )
  echo [!] Node 太旧（需要 18+），尝试用 winget 重装
)
where winget >nul 2>&1
if not %errorlevel%==0 (
  echo [X] 没找到 winget。请手动安装 Node.js 18+：https://nodejs.org/ 之后重跑本脚本
  pause
  exit /b 1
)
echo == 用 winget 安装 Node.js LTS（可能要几分钟）==
winget install --id OpenJS.NodeJS.LTS --silent --accept-source-agreements --accept-package-agreements
if %errorlevel% neq 0 (
  echo [X] winget 安装失败。请手动安装：https://nodejs.org/ 之后重跑本脚本
  pause
  exit /b 1
)
where node >nul 2>&1
if not %errorlevel%==0 (
  echo [X] 装完仍找不到 node —— 请关掉这个窗口重开终端，再跑一次本脚本
  pause
  exit /b 1
)
echo [OK] Node 就绪
:node_ok

echo.
echo == [2/3] 安装 Rincy（npm 全局）==
call npm install -g rincy
if %errorlevel% neq 0 (
  echo [X] npm 安装失败。请重开终端后重试；仍失败就看 https://npmjs.com/package/rincy
  pause
  exit /b 1
)
set "RVER="
for /f "delims=" %%v in ('rincy v 2^>nul') do set "RVER=%%v"
echo [OK] Rincy %RVER% 安装完成

echo.
echo == [3/3] 创建快捷方式（桌面 + 开始菜单）==
set "APPDIR=%APPDATA%\Rincy"
set "LAUNCH=%APPDIR%\rincy-open.cmd"
mkdir "%APPDIR%" 2>nul
rem 点图标干的事：服务没在跑就拉起（最小化窗口），然后开浏览器
>  "%LAUNCH%" echo @echo off
>> "%LAUNCH%" echo set "P=3000"
>> "%LAUNCH%" echo if defined RINCY_PORT set "P=%%RINCY_PORT%%"
>> "%LAUNCH%" echo curl -s -m 1 "http://127.0.0.1:%%P%%/api/version" ^>nul 2^>^&1
>> "%LAUNCH%" echo if %%errorlevel%% neq 0 start "Rincy" /min cmd /c "rincy"
>> "%LAUNCH%" echo timeout /t 2 /nobreak ^>nul
>> "%LAUNCH%" echo start "" "http://127.0.0.1:%%P%%"

rem 图标：在线取 Rincy 圆标（与 Android 启动器同源），包一层 ICO 头给 .lnk 用
set "ICO=%APPDIR%\rincy.ico"
if exist "%ICO%" del "%ICO%" >nul 2>&1
curl -fsSL -m 20 "https://rincy.pages.dev/assets/logo.png" -o "%APPDIR%\rincy.png" 2>nul
if exist "%APPDIR%\rincy.png" powershell -NoProfile -Command "$b=[IO.File]::ReadAllBytes('%APPDIR%\rincy.png'); $m=New-Object IO.MemoryStream; $w=New-Object IO.BinaryWriter($m); $w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]1); $w.Write([byte]192); $w.Write([byte]192); $w.Write([byte]0); $w.Write([byte]0); $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$b.Length); $w.Write([uint32]22); $w.Write($b); $w.Flush(); [IO.File]::WriteAllBytes('%ICO%',$m.ToArray())"
del "%APPDIR%\rincy.png" 2>nul
if exist "%ICO%" (echo [OK] 图标就位：%ICO%) else (echo [!] 图标没取到，快捷方式借用 node 图标)

rem 生成 .lnk：目标=启动器，窗口最小化，图标=Rincy 圆标（取不到就借 node.exe）
set "PS1=%TEMP%\rincy-shortcut.ps1"
>  "%PS1%" echo $ws = New-Object -ComObject WScript.Shell
>> "%PS1%" echo $targets = @([Environment]::GetFolderPath('Desktop'), (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'))
>> "%PS1%" echo $node = (Get-Command node -ErrorAction SilentlyContinue).Source
>> "%PS1%" echo foreach ($d in $targets) {
>> "%PS1%" echo   $s = $ws.CreateShortcut((Join-Path $d 'Rincy.lnk'))
>> "%PS1%" echo   $s.TargetPath = '%LAUNCH%'
>> "%PS1%" echo   $s.WorkingDirectory = '%APPDIR%'
>> "%PS1%" echo   $s.WindowStyle = 7
>> "%PS1%" echo   if (Test-Path '%ICO%') { $s.IconLocation = '%ICO%' } elseif ($node) { $s.IconLocation = $node + ',0' }
>> "%PS1%" echo   $s.Save()
>> "%PS1%" echo }
powershell -NoProfile -ExecutionPolicy Bypass -File "%PS1%"
del "%PS1%" 2>nul
echo [OK] 桌面 + 开始菜单已放「Rincy」，点一下 = 启动并打开浏览器

echo.
echo == 完成 [OK] ==
echo 服务端口 %PORT%（可用环境变量 RINCY_PORT 改）。终端里也有 rincy / rincy u 可用。
pause
