@echo off
title PennyPOS - Ponte de impressao
cd /d "%~dp0"
if not exist bridge-config.json (
  set /p CODIGO=Codigo de associacao criado em Dashboard - Impressoras:
  goto associar
)
node pennypos-bridge.mjs
pause
exit /b
:associar
node pennypos-bridge.mjs --pair %CODIGO%
pause
