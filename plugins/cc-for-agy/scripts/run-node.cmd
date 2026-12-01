: << 'CMDBLOCK'
@echo off
setlocal EnableExtensions

if defined AGENT_BRIDGE_NODE (
  if exist "%AGENT_BRIDGE_NODE%" (
    set "NODE_BIN=%AGENT_BRIDGE_NODE%"
    goto :found
  )
)

for /f "delims=" %%I in ('where node.exe 2^>nul') do (
  set "NODE_BIN=%%I"
  goto :found
)

if defined AGENT_BRIDGE_NODE_SEARCH goto :search_override

if defined LOCALAPPDATA (
  if exist "%LOCALAPPDATA%\Volta\bin\node.exe" (
    set "NODE_BIN=%LOCALAPPDATA%\Volta\bin\node.exe"
    goto :found
  )
)
if defined NVM_SYMLINK (
  if exist "%NVM_SYMLINK%\node.exe" (
    set "NODE_BIN=%NVM_SYMLINK%\node.exe"
    goto :found
  )
)
if defined FNM_DIR call :check_fnm "%FNM_DIR%"
if defined NODE_BIN goto :found
if defined APPDATA call :check_fnm "%APPDATA%\fnm"
if defined NODE_BIN goto :found
if defined ProgramFiles (
  if exist "%ProgramFiles%\nodejs\node.exe" (
    set "NODE_BIN=%ProgramFiles%\nodejs\node.exe"
    goto :found
  )
)
call :check_pf86
if defined NODE_BIN goto :found
goto :missing

:search_override
for %%D in ("%AGENT_BRIDGE_NODE_SEARCH:;=" "%") do (
  if exist "%%~D\node.exe" (
    set "NODE_BIN=%%~D\node.exe"
    goto :found
  )
)

:missing
echo agent-bridge: node not found. Install Node 18.18+ or set AGENT_BRIDGE_NODE to its path. 1>&2
exit /b 127

:check_pf86
if defined ProgramFiles(x86) if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_BIN=%ProgramFiles(x86)%\nodejs\node.exe"
exit /b 0

:check_fnm
if not exist "%~1\node-versions" exit /b 0
for /f "delims=" %%V in ('dir /b /ad /o-n "%~1\node-versions" 2^>nul') do (
  if exist "%~1\node-versions\%%V\installation\node.exe" (
    set "NODE_BIN=%~1\node-versions\%%V\installation\node.exe"
    exit /b 0
  )
)
exit /b 0

:found
"%NODE_BIN%" %*
exit /b %ERRORLEVEL%
CMDBLOCK
exec sh "$(dirname "$0")/run-node.sh" "$@"
