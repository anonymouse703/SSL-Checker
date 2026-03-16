@echo off
echo Starting server...
start /min cmd /k node server.js

timeout /t 2 > nul

start http://localhost:3000