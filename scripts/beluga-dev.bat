@echo off
rem Builds this worktree as Beluga Dev and opens it beside your Beluga. "beluga-dev.bat stop" closes it.
node "%~dp0win-build.mjs" dev %*
exit /b %errorlevel%
