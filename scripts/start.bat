@echo off
rem start.bat - Rincy launcher (Windows)
rem Self-locating: works at package root, or inside a scripts\ subfolder.
cd /d "%~dp0"
if not exist "src\server.js" cd /d "%~dp0.."
if not exist "src\server.js" (
  echo [ERROR] src\server.js not found next to this file.
  echo [错误] 旁边没有 src\server.js。
  echo Keep start.bat together with the src folder.
  echo 请让 start.bat 和 src 文件夹放在一起。
  pause
  exit /b 1
)

if "%RINCY_PORT%"=="" set RINCY_PORT=3000
set URL=http://127.0.0.1:%RINCY_PORT%

rem ---- 0. Options and system language ----
set OPEN_BROWSER=1
for %%A in (%*) do (
  if /I "%%A"=="--no-open" set OPEN_BROWSER=0
  if /I "%%A"=="--no_open" set OPEN_BROWSER=0
)

rem System language: zh -> Chinese output, otherwise English
set SYS_LANG=en
for /f "delims=" %%L in ('powershell -NoProfile -Command "(Get-Culture).Name" 2^>nul') do set "SYS_LANG=%%L"
if /I "%SYS_LANG:~0,2%"=="zh" set SYS_LANG=zh

echo ==============================
echo   Rincy
echo ==============================
echo.

rem ---- 1. Check Node.js ----
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found.
  echo Install Node.js 18 or newer first: https://nodejs.org/
  echo 请先安装 Node.js 18 或更高版本：https://nodejs.org/
  pause
  exit /b 1
)

rem ---- 2. Check npm ----
where npm >nul 2>nul
if errorlevel 1 (
  echo [ERROR] npm not found. It usually ships with Node.js.
  echo [错误] 没找到 npm（一般随 Node.js 一起装）。
  pause
  exit /b 1
)

rem ---- 3. Dependencies: install if missing (first run needs network) ----
if not exist "node_modules\busboy" goto do_install
if not exist "node_modules\tar" goto do_install
goto deps_ok

:do_install
echo First run: installing dependencies (busboy / tar) ...
echo 首次运行，正在安装依赖（busboy / tar）…
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo.
  echo [ERROR] npm install failed. Check your network and retry.
  echo [错误] 依赖安装失败，请检查网络后重试。
  pause
  exit /b 1
)

:deps_ok
rem ---- 4. Start the server in a minimized window ----
echo Starting Rincy ...
echo 正在启动 Rincy…
start "Rincy server" /min cmd /c "node src\server.js"

rem ---- 5. Wait for the port to come up ----
set /a TRIES=0
:wait_loop
set /a TRIES+=1
powershell -NoProfile -Command "try { (New-Object Net.Sockets.TcpClient('127.0.0.1', %RINCY_PORT%)).Close(); exit 0 } catch { exit 1 }" >nul 2>nul
if not errorlevel 1 goto ready
if %TRIES% GEQ 30 goto timeout
timeout /t 1 /nobreak >nul
goto wait_loop

:timeout
echo [WARN] Timed out waiting for the port. Open %URL% manually.
echo Tip: if the port is taken, run: set RINCY_PORT=3080 first.
echo 端口被占用的话：先 set RINCY_PORT=3080 再运行。
pause
exit /b 0

:ready
echo Rincy is running: %URL%
echo Rincy 已启动：%URL%
if "%OPEN_BROWSER%"=="0" (
  echo Skipped opening the browser (--no-open).
  echo 已跳过自动打开浏览器（--no-open）。
) else (
  start "" "%URL%"
)
echo.
echo Tip: closing this window does NOT stop the server.
echo To stop the server, end node.exe in Task Manager.
echo 提示：关掉这个窗口不会停服务；要停服务请在任务管理器里结束 node.exe。
pause
exit /b 0
