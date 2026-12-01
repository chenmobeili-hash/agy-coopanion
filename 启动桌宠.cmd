@echo off
cd /d "%~dp0"
chcp 65001 >nul
echo Starting agy-coopanion (Antigravity Desktop Pet)...
node src\agy-host.mjs --model gemini-4-carbon --thought low %*
if errorlevel 1 (
  echo.
  echo [ERROR] agy-coopanion exited with code %errorlevel%.
  pause
)
