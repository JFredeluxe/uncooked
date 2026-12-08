@echo off
rem Double-click to set up and start Uncooked on this computer.
cd /d "%~dp0"
where node >nul 2>nul || goto :needsnode
node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)" || goto :needsnode
if not exist node_modules\.package-lock.json (call npm ci || goto :failed)
call npm run build || goto :failed
echo.
echo Leave this window open while you use Uncooked, then go to http://localhost:8787
call npm start
pause
exit /b

:needsnode
echo Uncooked needs Node.js 22.13 or newer. Install the LTS version from https://nodejs.org and run this again.
pause
exit /b 1

:failed
echo Setup failed. Copy the error above and send it to Claude.
pause
exit /b 1
