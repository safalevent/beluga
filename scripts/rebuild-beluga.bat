@echo off
rem Rebuilds Beluga's installer from the main worktree, then shows it in Explorer.
node "%~dp0win-build.mjs" installer
if errorlevel 1 (
  echo.
  echo The build failed. The error is above.
  pause
  exit /b 1
)
