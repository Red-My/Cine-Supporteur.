@echo off
title ciné-supporteur.com - Serveur
cd /d "%~dp0"

where node >nul 2>nul
if %ERRORLEVEL%==0 goto NODE_MODE
goto PS_MODE

:NODE_MODE
echo [OK] Node.js detecte - demarrage du serveur WebSocket complet...
if not exist node_modules (
  echo Installation des dependances express et ws...
  call npm install
)
start "" http://127.0.0.1:3000/
node server/server.js
goto END

:PS_MODE
echo [INFO] Node.js non installe sur ce PC.
echo Demarrage du serveur HTTP local Windows sur http://127.0.0.1:3000/
echo Pour activer le mode WebSocket multi-utilisateurs, installez Node.js depuis https://nodejs.org
powershell -ExecutionPolicy Bypass -File "%~dp0start-local.ps1" -Port 3000
goto END

:END
pause
