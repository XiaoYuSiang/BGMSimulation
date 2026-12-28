@echo off
chcp 65001 >nul
title BGMSimulation - 自動環境檢查與 App 啟動器

cd /d "%~dp0"

echo ==============================================================
echo   BGMSimulation — 自動配置與桌面 App 啟動器 (Windows)
echo ==============================================================
echo.

call :FIND_PYTHON

if "%PY_EXE%"=="" (
    echo [提示] 尚未偵測到可用的 Python 3 環境。
    where winget >nul 2>&1
    if not errorlevel 1 (
        echo [自動配置] 正在透過 winget 自動安裝 Python 3.12...
        winget install --id Python.Python.3.12 -e --accept-source-agreements --accept-package-agreements
        call :FIND_PYTHON
    )
)

if "%PY_EXE%"=="" (
    echo [錯誤] 無法自動找到或安裝 Python 3.10+。
    echo 請至 https://www.python.org/downloads/ 安裝 Python 3，或直接下載 GitHub Releases 的 BGMSimulation.exe 免安裝版！
    pause
    exit /b 1
)

echo [1/3] 使用 Python: %PY_EXE%
echo [2/3] 初始化與同步資料庫 (SQLite + Manifest)...
%PY_EXE% tools\db_manager.py sync-sqlite >nul 2>&1

set "USE_CONSOLE=0"
echo %* | findstr /i /c:"--no-window" /c:"--console" >nul 2>&1
if not errorlevel 1 set "USE_CONSOLE=1"

if "%USE_CONSOLE%"=="0" if not "%PYW_EXE%"=="" (
    echo [3/3] 啟動桌面 App 與右下角系統匣（無黑框背景模式）...
    start "" "%PYW_EXE%" app_launcher.py %*
    exit /b 0
)

echo [3/3] 偵測電腦硬體規格並啟動原生 App 視窗...
%PY_EXE% app_launcher.py %*
if errorlevel 1 (
    echo.
    echo [警告] 應用程式異常結束，請查看 logs\app.log。
    pause
)
exit /b 0

:FIND_PYTHON
set "PY_EXE="
set "PYW_EXE="
if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" (
    set "PY_EXE=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
    if exist "%LOCALAPPDATA%\Programs\Python\Python312\pythonw.exe" set "PYW_EXE=%LOCALAPPDATA%\Programs\Python\Python312\pythonw.exe"
    exit /b 0
)
if exist "%LOCALAPPDATA%\Programs\Python\Python311\python.exe" (
    set "PY_EXE=%LOCALAPPDATA%\Programs\Python\Python311\python.exe"
    if exist "%LOCALAPPDATA%\Programs\Python\Python311\pythonw.exe" set "PYW_EXE=%LOCALAPPDATA%\Programs\Python\Python311\pythonw.exe"
    exit /b 0
)
py -3 -c "import sys" >nul 2>&1
if not errorlevel 1 (
    set "PY_EXE=py -3"
    where pyw >nul 2>&1
    if not errorlevel 1 set "PYW_EXE=pyw"
    exit /b 0
)
python -c "import sys" >nul 2>&1
if not errorlevel 1 (
    set "PY_EXE=python"
    where pythonw >nul 2>&1
    if not errorlevel 1 set "PYW_EXE=pythonw"
    exit /b 0
)
exit /b 0
