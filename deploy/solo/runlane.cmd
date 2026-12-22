@echo off
"%~dp0runtime\node.exe" "%~dp0deploy\solo\launch.mjs" %*
exit /b %errorlevel%
