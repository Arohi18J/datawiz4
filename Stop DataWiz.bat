@echo off
title Stop DataWiz
rem Stops DataWiz's database (DataWiz itself stops when its window is closed). Your data stays in the data folder.
cd /d "%~dp0app"
"%~dp0runtime\node\node.exe" db\pg.js stop
pause
