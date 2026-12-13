@echo off
rem Production run: builds, starts the server (key from .env) and a public Cloudflare quick tunnel in two windows.
cd /d %~dp0
call npm run build || exit /b 1
start "Tickframe server" cmd /k node server/server.ts
timeout /t 3 >nul
if exist tunnel.log del tunnel.log
start "Tickframe public URL" cmd /k cloudflared tunnel --url http://localhost:8787 --logfile tunnel.log
echo.
echo The public https://....trycloudflare.com URL appears in the "Tickframe public URL" window.
echo Close both windows to stop.
