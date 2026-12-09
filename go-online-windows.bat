@echo off
rem Double-click for a free public https address (Tailscale Funnel), then start Uncooked.
cd /d "%~dp0"
where node >nul 2>nul || goto :needsnode
node scripts\go-online.mjs || goto :failed
call start-windows.bat
exit /b

:needsnode
echo Uncooked needs Node.js 22.13 or newer. Install the LTS version from https://nodejs.org and run this again.
pause
exit /b 1

:failed
pause
exit /b 1
