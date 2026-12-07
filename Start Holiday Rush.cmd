@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0" || (
  echo Could not open the RushProof source folder.
  pause
  exit /b 1
)
where docker >nul 2>nul
if errorlevel 1 if exist "%ProgramFiles%\Docker\Docker\resources\bin\docker.exe" set "PATH=%ProgramFiles%\Docker\Docker\resources\bin;%PATH%"

rem Setup page: Windows PowerShell runs scripts\compose_start.ps1 for this process only. Nothing global
rem changes. An invocation-specific marker distinguishes Ctrl+C from a PowerShell startup error.
if defined RUSHPROOF_TERMINAL_ONLY goto terminal_mode
set "ps_exe=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%ps_exe%" goto terminal_mode
if not exist "%~dp0scripts\compose_start.ps1" goto terminal_mode
set "rp_marker=launcher-%RANDOM%-%RANDOM%-%RANDOM%.result"
set "rp_marker_path=%~dp0installer\state\%rp_marker%"
"%ps_exe%" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\compose_start.ps1" -ResultFileName "%rp_marker%"
set "ps_code=%errorlevel%"
if exist "%rp_marker_path%" (
  "%SystemRoot%\System32\findstr.exe" /x /l /c:"interrupted" "%rp_marker_path%" >nul 2>nul && set "ps_code=21"
  del "%rp_marker_path%" >nul 2>nul
)
if "%ps_code%"=="0" goto page_ready
if "%ps_code%"=="20" goto failed
if "%ps_code%"=="21" goto stopped
if "%ps_code%"=="22" goto failed
echo The setup page could not run here. Continuing with the same steps in this window.

:terminal_mode
where docker >nul 2>nul
if errorlevel 1 (
  echo Docker was not found. Install Docker, start it, then open this launcher again.
  goto failed
)
docker compose version >nul 2>nul
if errorlevel 1 (
  echo Docker Compose is unavailable. Enable the Docker Compose plugin and retry.
  goto failed
)
set "endpoint=%DOCKER_HOST%"
if not defined endpoint goto inspect_context
if /i not "%endpoint:~0,17%"=="npipe:////./pipe/" if /i not "%endpoint:~0,8%"=="unix:///" (
  echo DOCKER_HOST points to a remote engine. Select the local Docker engine and retry.
  goto failed
)
:inspect_context
if defined DOCKER_CONTEXT set "endpoint="
if not defined endpoint for /f "delims=" %%E in ('docker context inspect --format "{{.Endpoints.docker.Host}}" 2^>nul') do set "endpoint=%%E"
if not defined endpoint (
  echo The selected Docker context is unavailable. Select the local Docker engine and retry.
  goto failed
)
if /i not "%endpoint:~0,17%"=="npipe:////./pipe/" if /i not "%endpoint:~0,8%"=="unix:///" (
  echo Select an available local Docker engine. RushProof cannot start in a remote Docker context.
  goto failed
)
set "docker_type="
for /f "delims=" %%T in ('docker info --format "{{.OSType}}" 2^>nul') do set "docker_type=%%T"
if not defined docker_type (
  echo Docker is stopped or inaccessible. Start Docker Desktop and check your Docker permissions.
  goto failed
)
if /i not "%docker_type%"=="linux" (
  echo Switch Docker Desktop to Linux containers, then try again.
  goto failed
)
call :read_running
if errorlevel 1 goto failed
if not defined running (
  echo Checking Docker storage and availability of local port 8762...
  docker compose run --rm --no-deps --service-ports preflight
  if errorlevel 1 (
    echo Preflight failed. Read the Docker message above for port, free storage, or download details.
    goto failed
  )
)
echo Starting RushProof and checking the Monday panel...
docker compose up --build --detach rushproof
if errorlevel 1 (
  docker compose logs --no-color --tail=40 rushproof
  echo RushProof did not start. Read the Docker or RushProof message above for the failed download or setup step.
  goto failed
)
set "attempt=0"
:wait_ready
set "status="
for /f "tokens=1" %%S in ('docker compose exec -T -w /opt/rushproof rushproof python3 -m scripts.compose_status 2^>nul') do set "status=%%S"
if "%status%"=="READY" goto ready
if "%status%"=="FAILED" (
  docker compose exec -T -w /opt/rushproof rushproof python3 -m scripts.compose_status
  echo Run docker compose down, then open the launcher again.
  goto failed
)
if not defined status (
  call :read_running
  if errorlevel 1 goto failed
  call :ensure_running
  if errorlevel 1 goto failed
)
set /a attempt+=1 >nul
if %attempt% GEQ 180 (
  echo The Monday panel was not ready within the setup window. Run docker compose logs rushproof.
  goto failed
)
timeout /t 5 /nobreak >nul
goto wait_ready

:ready
set "published="
for /f "delims=" %%P in ('docker compose port rushproof 8762 2^>nul') do set "published=%%P"
if not "%published%"=="127.0.0.1:8762" (
  echo The local RushProof container does not own port 8762. Check the Docker project and try again.
  goto failed
)
echo Monday panel: http://127.0.0.1:8762/monday.html
echo Stop the demo with docker compose down.
start "" "http://127.0.0.1:8762/monday.html"
popd
exit /b 0

:read_running
set "running="
set "result_file=%TEMP%\rushproof-state-%RANDOM%-%RANDOM%.tmp"
if exist "%result_file%" exit /b 1
docker compose ps --status running --quiet rushproof > "%result_file%"
if errorlevel 1 (
  del "%result_file%" >nul 2>nul
  echo Could not check the local RushProof container. Read the Docker message above.
  exit /b 1
)
for /f "usebackq delims=" %%C in ("%result_file%") do set "running=%%C"
del "%result_file%" >nul 2>nul
exit /b 0

:ensure_running
if defined running exit /b 0
docker compose logs --no-color --tail=40 rushproof
echo The local SCO container stopped during setup. Read the Docker message above.
exit /b 1

:page_ready
popd
exit /b 0

:stopped
popd
exit /b 1

:failed
popd
pause
exit /b 1
