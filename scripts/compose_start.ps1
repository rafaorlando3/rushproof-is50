# Holiday Rush launcher for Windows: the same five steps and installer/state/status.js contract as
# scripts/compose_start.sh. "Start Holiday Rush.cmd" runs it with Windows PowerShell 5.1 for this
# process only (-ExecutionPolicy Bypass -File); nothing global changes and nothing is installed.
#
# The batch launcher supplies a unique outcome filename so overlapping invocations cannot
# read or delete another process's marker.
# Exit codes: 0 ready, 20 failed, 21 interrupted, 22 busy, 23 unexpected startup error,
# 24 restricted language, 25 unavailable state directory.
param(
    [ValidatePattern('^launcher(?:-[0-9]+-[0-9]+-[0-9]+)?\.result$')]
    [string]$ResultFileName = 'launcher.result'
)

$ErrorActionPreference = 'Stop'
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
    Write-Host 'PowerShell runs in a restricted mode here. Continuing in the launcher window.'
    exit 24
}

$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root
$StateDir = Join-Path (Join-Path $Root 'installer') 'state'
$PagePath = Join-Path (Join-Path $Root 'installer') 'index.html'
$StatusPath = Join-Path $StateDir 'status.js'
$LogPath = Join-Path $StateDir 'launcher.log'
$ResultPath = Join-Path $StateDir $ResultFileName
$Url = 'http://127.0.0.1:8762/monday.html'
$OnWindows = [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT
$Utf8 = New-Object System.Text.UTF8Encoding($false)
$PollSeconds = 5
if ($env:RUSHPROOF_POLL_SECONDS -match '^[0-9]+$') { $PollSeconds = [int]$env:RUSHPROOF_POLL_SECONDS }
$HomeFolder = $env:USERPROFILE
if (-not $HomeFolder) { $HomeFolder = $env:HOME }
$NetworkPattern = 'failed to resolve|no such host|i/o timeout|TLS handshake|connection refused|connection reset|network is unreachable|temporary failure in name resolution|unexpected EOF|failed to fetch|toomanyrequests|context deadline exceeded'
$PortPattern = 'port is already allocated|address already in use|ports are not available|bind for|access permissions'

$S = @{
    Run = '0'; Started = 0; Result = 'running'; Step = 'check'; Phase = ''; Error = ''; Reason = ''
    Interactive = 0; Opened = 0; LastOutput = 0; Seq = 0; LastRender = [DateTime]::MinValue
    Lines = New-Object 'System.Collections.Generic.Queue[string]'; Out = New-Object 'System.Collections.Generic.List[string]'
    Writer = $null; Lock = $null; Done = $false; Failed = $false; Current = ''
}

function Now { [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() }

function To-Base64([string]$Text) {
    if (-not $Text) { return '' }
    [Convert]::ToBase64String($Utf8.GetBytes($Text))
}

# The home folder is shortened to ~ in everything the page shows. The log stays on this computer.
function Shorten-Home([string]$Text) {
    if ($HomeFolder -and $HomeFolder.Length -gt 1) {
        return [regex]::Replace($Text, [regex]::Escape($HomeFolder), '~', 'IgnoreCase')
    }
    $Text
}

function Add-Log([string]$Line) {
    $S.Lines.Enqueue($Line)
    while ($S.Lines.Count -gt 200) { [void]$S.Lines.Dequeue() }
    if ($S.Writer) { try { $S.Writer.WriteLine($Line) } catch { } }
}

# Only enums, integers and base64 reach status.js; the page validates every field again.
function Write-Status([switch]$Force) {
    if (-not $S.Writer) { return }
    if (-not $Force -and ([DateTime]::UtcNow - $S.LastRender).TotalMilliseconds -lt 900) { return }
    $S.LastRender = [DateTime]::UtcNow
    $S.Seq++
    $log = Shorten-Home ([string]::Join("`n", $S.Lines.ToArray()))
    if ($log.Length -gt 16000) { $log = $log.Substring($log.Length - 16000) }
    $fields = @(
        '"v":1', ('"run":"{0}"' -f $S.Run), ('"seq":{0}' -f $S.Seq), ('"now":{0}' -f (Now)),
        ('"started":{0}' -f $S.Started), ('"result":"{0}"' -f $S.Result), ('"step":"{0}"' -f $S.Step),
        ('"phase":"{0}"' -f $S.Phase), ('"error":"{0}"' -f $S.Error), ('"interactive":{0}' -f $S.Interactive),
        ('"opened":{0}' -f $S.Opened), ('"last_output":{0}' -f $S.LastOutput), ('"log_lines":{0}' -f $S.Lines.Count),
        ('"log":"{0}"' -f (To-Base64 $log)), ('"reason":"{0}"' -f (To-Base64 (Shorten-Home $S.Reason)))
    )
    $content = 'window.rushproofInstall&&window.rushproofInstall({' + [string]::Join(',', $fields) + "});`n"
    $temporary = $StatusPath + '.tmp'
    try {
        [IO.File]::WriteAllText($temporary, $content, $Utf8)
        if ([IO.File]::Exists($StatusPath)) { [IO.File]::Replace($temporary, $StatusPath, [NullString]::Value) }
        else { [IO.File]::Move($temporary, $StatusPath) }
    } catch {
        # A browser reading the file at this moment; the next tick writes it again.
    }
}

function Set-Result([string]$Value) {
    try { [IO.File]::WriteAllText($ResultPath, $Value, $Utf8) } catch { }
}

function Step-Title([string]$Step) {
    switch ($Step) {
        'check' { 'Check Docker, local port 8762 and free space' }
        'image' { 'Download and prepare the SCO image' }
        'sco' { 'Start SCO' }
        'data' { 'Load the official data and run the checks' }
        'panel' { 'Verify the Monday panel' }
    }
}

function Enter-Step([string]$Step) {
    if ($S.Current -ne $Step) {
        $number = [array]::IndexOf(@('check', 'image', 'sco', 'data', 'panel'), $Step) + 1
        Write-Host ('[{0}/5] {1}' -f $number, (Step-Title $Step))
        $S.Current = $Step
    }
    $S.Step = $Step
    Write-Status -Force
}

function Elapsed-Text {
    $seconds = (Now) - $S.Started
    if ($seconds -ge 60) { return ('{0} min {1} s' -f [math]::Floor($seconds / 60), ($seconds % 60)) }
    ('{0} s' -f $seconds)
}

# Stop this attempt with the reason in the terminal and a code for the setup page.
function Fail([string]$Code, [string]$Message) {
    [Console]::Error.WriteLine($Message)
    Add-Log $Message
    $S.Result = 'failed'; $S.Error = $Code; $S.Reason = $Message; $S.Failed = $true
    Write-Status -Force
    throw 'RushProofAttemptFailed'
}

function Format-Argument([string]$Value) {
    if ($Value -notmatch '[\s"]') { return $Value }
    $escaped = [regex]::Replace($Value, '(\\*)"', '$1$1\"')
    $escaped = [regex]::Replace($escaped, '(\\+)$', '$1$1')
    '"' + $escaped + '"'
}

# Run docker without a shell. Output reaches the terminal (with -Echo), the log and the page while
# the command runs; the page keeps updating during long downloads. Returns @{ Code; Lines }.
function Invoke-Docker([string[]]$Arguments, [switch]$Echo, [int]$TimeoutSeconds = 0) {
    $lines = New-Object 'System.Collections.Generic.List[string]'
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = 'docker'
    $info.Arguments = [string]::Join(' ', ($Arguments | ForEach-Object { Format-Argument $_ }))
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = $Utf8
    $info.StandardErrorEncoding = $Utf8
    try { $process = [Diagnostics.Process]::Start($info) }
    catch { return @{ Code = 127; Lines = $lines } }
    $readers = @($process.StandardOutput, $process.StandardError)
    $pending = @($readers[0].ReadLineAsync(), $readers[1].ReadLineAsync())
    $open = @($true, $true)
    $deadline = $null
    if ($TimeoutSeconds -gt 0) { $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds) }
    while ($open[0] -or $open[1]) {
        $moved = $false
        for ($i = 0; $i -lt 2; $i++) {
            if ($open[$i] -and $pending[$i].IsCompleted) {
                $line = $pending[$i].Result
                if ($null -eq $line) { $open[$i] = $false; continue }
                $lines.Add($line)
                if ($Echo) {
                    Write-Host $line
                    Add-Log $line
                    $S.Out.Add($line)
                    $S.LastOutput = Now
                }
                $pending[$i] = $readers[$i].ReadLineAsync()
                $moved = $true
            }
        }
        if (-not $moved) {
            Write-Status
            if ($deadline -and [DateTime]::UtcNow -gt $deadline) {
                try { $process.Kill() } catch { }
                return @{ Code = 124; Lines = $lines }
            }
            Start-Sleep -Milliseconds 100
        }
    }
    $process.WaitForExit()
    @{ Code = $process.ExitCode; Lines = $lines }
}

function First-Line($Result) {
    foreach ($line in $Result.Lines) { if ($line.Trim()) { return $line.Trim() } }
    ''
}

function Out-Has([string]$Pattern) {
    foreach ($line in $S.Out) { if ($line -match $Pattern) { return $true } }
    $false
}

# The Docker lines that explain a failure: error lines when there are any, else the last two lines.
function Docker-Said {
    $found = @($S.Out | Where-Object { $_ -match 'error|failed|denied|cannot|unable|no space|not found|refused|timeout|EOF|allocated|11 GiB' })
    if (-not $found.Count) { $found = @($S.Out | Where-Object { $_.Trim() }) }
    if (-not $found.Count) { return '' }
    'Docker said: ' + [string]::Join(' ', @($found | Select-Object -Last 2))
}

function Run-Logged([string[]]$Arguments) {
    $S.Out.Clear()
    (Invoke-Docker $Arguments -Echo).Code
}

function Sleep-Updating([int]$Seconds) {
    for ($i = 0; $i -lt [math]::Max(1, $Seconds * 4); $i++) {
        if ($Seconds -gt 0) { Start-Sleep -Milliseconds 250 }
        Write-Status
    }
}

# Same bytes from 127.0.0.1:8762 on this computer as from inside this project's container, so another
# program on the port can never be taken for RushProof.
function Host-Panel-Hash {
    try {
        $request = [Net.HttpWebRequest]::Create('http://127.0.0.1:8762/api/monday')
        $request.Proxy = $null
        $request.Timeout = 5000
        $request.ReadWriteTimeout = 5000
        $response = $request.GetResponse()
        try {
            $memory = New-Object IO.MemoryStream
            $response.GetResponseStream().CopyTo($memory)
            $sha = [Security.Cryptography.SHA256]::Create()
            return ([BitConverter]::ToString($sha.ComputeHash($memory.ToArray())) -replace '-', '').ToLowerInvariant()
        } finally { $response.Close() }
    } catch { return '' }
}

function Install-Once {
    $S.Current = ''; $S.Result = 'running'; $S.Error = ''; $S.Reason = ''; $S.Phase = ''; $S.Failed = $false
    Enter-Step 'check'

    $version = Invoke-Docker @('compose', 'version') -TimeoutSeconds 60
    if ($version.Code -eq 127) { Fail 'docker_missing' 'Docker was not found. Install Docker, start it, then open this launcher again.' }
    if ($version.Code -ne 0) { Fail 'compose_missing' 'Docker Compose is unavailable. Install or enable the Docker Compose plugin and retry.' }

    $endpoint = [string]$env:DOCKER_HOST
    if ($endpoint -and $endpoint -notmatch '^(npipe:////\./pipe/|unix:///)') {
        Fail 'remote_engine' 'DOCKER_HOST points to a remote engine. Select the local Docker engine and retry.'
    }
    if ($env:DOCKER_CONTEXT -or -not $endpoint) {
        $context = Invoke-Docker @('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}') -TimeoutSeconds 60
        $endpoint = First-Line $context
        if ($context.Code -ne 0 -or -not $endpoint) {
            Fail 'context_unavailable' 'The selected Docker context is unavailable. Select the local Docker engine and retry.'
        }
    }
    if ($endpoint -notmatch '^(npipe:////\./pipe/|unix:///)') {
        Fail 'remote_engine' 'The selected Docker engine is remote. Select the local Docker engine and retry.'
    }
    $info = Invoke-Docker @('info', '--format', '{{.OSType}}') -TimeoutSeconds 60
    if ($info.Code -ne 0) { Fail 'engine_stopped' 'Docker is stopped or inaccessible. Start Docker Desktop and check your Docker permissions.' }
    if ((First-Line $info) -ne 'linux') { Fail 'not_linux' 'Switch Docker Desktop to Linux containers, then try again.' }

    $ps = Invoke-Docker @('compose', 'ps', '--status', 'running', '--quiet', 'rushproof') -TimeoutSeconds 60
    if ($ps.Code -ne 0) { Fail 'check_failed' 'Could not check the local RushProof container. Read the Docker message above.' }
    if (-not (First-Line $ps)) {
        Write-Host 'Checking Docker storage and availability of local port 8762...'
        if ((Run-Logged @('compose', 'run', '--rm', '--no-deps', '--service-ports', 'preflight')) -ne 0) {
            $said = Docker-Said
            if (Out-Has $PortPattern) { Fail 'port_busy' "Local port 8762 is already in use by another program or container. Stop it, then retry. $said" }
            if (Out-Has '11 GiB|no space left') { Fail 'disk_low' "Docker storage needs at least 11 GiB free before downloading SCO. Free space in Docker, then retry. $said" }
            if (Out-Has $NetworkPattern) { Fail 'network' "Docker could not download the small preflight image. Check the internet connection, then retry. $said" }
            Fail 'preflight_failed' "Preflight failed. Read the Docker message above for port, free storage, or download details. $said"
        }
    }

    Enter-Step 'image'
    if ((Run-Logged @('compose', 'build', 'rushproof')) -ne 0) {
        $said = Docker-Said
        if (Out-Has 'no space left') { Fail 'disk_low' "Docker ran out of storage while preparing SCO. Free at least 11 GiB in Docker, then retry. $said" }
        if (Out-Has $NetworkPattern) { Fail 'network' "The SCO download stopped because of a network error. Check the internet connection, then retry. $said" }
        Fail 'download_failed' "RushProof did not start. Read the Docker or RushProof message above for the failed download or setup step. $said"
    }
    Enter-Step 'sco'
    if ((Run-Logged @('compose', 'up', '--detach', 'rushproof')) -ne 0) {
        $said = Docker-Said
        if (Out-Has $PortPattern) { Fail 'port_busy' "Local port 8762 was taken before RushProof started. Stop the other program, then retry. $said" }
        Fail 'start_failed' "RushProof did not start. Read the Docker or RushProof message above for the failed download or setup step. $said"
    }

    $ready = $false
    for ($attempt = 1; $attempt -le 180; $attempt++) {
        $check = Invoke-Docker @('compose', 'exec', '-T', '-w', '/opt/rushproof', 'rushproof', 'python3', '-m', 'scripts.compose_status', '--phase') -TimeoutSeconds 60
        $status = First-Line $check
        if ($check.Code -eq 0) {
            if ($status -eq 'READY') { $ready = $true; break }
            if ($status -like 'FAILED*') {
                $reason = ($status -replace '^FAILED ', '').TrimEnd('.')
                Fail 'setup_failed' "RushProof setup failed: $reason. Run docker compose down, then open the launcher again."
            }
            if ($status -eq 'STARTING data') { Enter-Step 'data' }
            if ($status -eq 'STARTING panel') { Enter-Step 'panel' }
        } else {
            $running = Invoke-Docker @('compose', 'ps', '--status', 'running', '--quiet', 'rushproof') -TimeoutSeconds 60
            if ($running.Code -ne 0 -or -not (First-Line $running)) {
                $S.Out.Clear()
                [void](Invoke-Docker @('compose', 'logs', '--no-color', '--tail=40', 'rushproof') -Echo -TimeoutSeconds 60)
                Fail 'container_stopped' 'The local SCO container stopped during setup. Read the Docker message above.'
            }
        }
        if ($attempt % 6 -eq 0) {
            $line = '      Still working ({0}): {1}' -f (Elapsed-Text), (Step-Title $S.Current)
            Write-Host $line
            Add-Log $line
        }
        Sleep-Updating $PollSeconds
    }
    if (-not $ready) { Fail 'timeout' 'The Monday panel was not ready within the setup window. Run docker compose logs rushproof.' }

    # Ready means this project's container answers and owns the loopback port the page links to.
    Enter-Step 'panel'
    $published = First-Line (Invoke-Docker @('compose', 'port', 'rushproof', '8762') -TimeoutSeconds 60)
    if ($published -ne '127.0.0.1:8762') {
        Fail 'port_mismatch' 'The panel answered inside the container, but port 8762 is not published on 127.0.0.1 by this project. Run docker compose down, then retry.'
    }
    $inside = First-Line (Invoke-Docker @('compose', 'exec', '-T', '-w', '/opt/rushproof', 'rushproof', 'python3', '-c',
        "import hashlib,urllib.request;print(hashlib.sha256(urllib.request.urlopen('http://127.0.0.1:8762/api/monday',timeout=5).read()).hexdigest())") -TimeoutSeconds 60)
    $outside = Host-Panel-Hash
    if (-not $inside -or $inside -ne $outside) {
        Fail 'port_mismatch' 'Port 8762 on this computer does not answer with this RushProof container. Close the other program that uses it, run docker compose down, then retry.'
    }
}

function Can-Open-Browser {
    if ($env:RUSHPROOF_INSTALLER_BROWSER -eq '0' -or $env:SSH_CONNECTION) { return $false }
    if ($OnWindows) { return [Environment]::UserInteractive }
    [bool]($env:DISPLAY -or $env:WAYLAND_DISPLAY) -and [bool](Get-Command xdg-open -ErrorAction SilentlyContinue)
}

function Open-Target([string]$Target) {
    if ($OnWindows) { Start-Process -FilePath $Target; return }
    & xdg-open $Target *> $null
}

# ---------------------------------------------------------------------------------------------------
# Setup page state: lock against a second launcher, fresh log, first status, page.
# ---------------------------------------------------------------------------------------------------
try {
    [void][IO.Directory]::CreateDirectory($StateDir)
    $S.Lock = [IO.File]::Open((Join-Path $StateDir 'launcher.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
} catch {
    # The lock is held while a launcher runs and released by Windows when it ends, even after a crash.
    if (Test-Path -LiteralPath (Join-Path $StateDir 'launcher.lock') -PathType Leaf) {
        $probe = $null
        try { $probe = [IO.File]::Open((Join-Path $StateDir 'launcher.lock'), 'Open', 'Read', 'ReadWrite') } catch { }
        if (-not $probe) {
            [Console]::Error.WriteLine('Another Holiday Rush launcher is already running from this folder. Use that window, or close it and try again.')
            exit 22
        }
        $probe.Dispose()
    }
    Write-Host 'The setup page is unavailable because installer/state is not writable. Continuing in the launcher window.'
    exit 25
}

try {
    if (Test-Path -LiteralPath $LogPath) { Move-Item -LiteralPath $LogPath -Destination (Join-Path $StateDir 'launcher.previous.log') -Force }
    foreach ($path in @($StatusPath, $ResultPath)) {
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
    }
    $stream = [IO.File]::Open($LogPath, 'Create', 'Write', 'ReadWrite')
    $S.Writer = New-Object IO.StreamWriter($stream, $Utf8)
    $S.Writer.AutoFlush = $true
} catch {
    Write-Host 'The setup page is unavailable because installer/state is not writable. Continuing in the launcher window.'
    exit 25
}

if (-not [Console]::IsInputRedirected -and -not [Console]::IsOutputRedirected -and $env:RUSHPROOF_NO_RETRY -ne '1') { $S.Interactive = 1 }
$S.Run = [string](Now) + [string]$PID; $S.Started = Now
Write-Status -Force

$pageOpened = $false
if (Can-Open-Browser) {
    try { Open-Target $PagePath; $pageOpened = $true } catch { $pageOpened = $false }
}
if ($pageOpened) { Write-Host 'The setup page is open in your browser. This window shows the same steps and the Docker output.' }
else { Write-Host 'Follow the steps here. On a computer with a browser, you can also open installer\index.html' }

$exitCode = 20
try {
    while ($true) {
        $S.Run = [string](Now) + [string]$PID; $S.Started = Now
        try {
            Install-Once
            break
        } catch {
            if (-not $S.Failed) {
                # An unexpected launcher error: keep its reason, show it, and let the .cmd continue in the window.
                [Console]::Error.WriteLine('The setup page launcher stopped: ' + $_.Exception.Message)
                Add-Log ('Launcher error: ' + $_.Exception.Message)
                $S.Result = 'stopped'; $S.Error = 'interrupted'; $S.Reason = ''
                Write-Status -Force
                $S.Done = $true
                exit 23
            }
        }
        if ($S.Interactive -ne 1) { Set-Result 'failed'; $S.Done = $true; exit 20 }
        Write-Host ''
        $answer = Read-Host 'Fix the problem above, then press Enter to try again. Close this window to stop'
        if ($null -eq $answer) { Set-Result 'failed'; $S.Done = $true; exit 20 }
    }

    Write-Host "Monday panel: $Url"
    Write-Host 'Stop the demo with docker compose down.'
    if (Can-Open-Browser) {
        try { Open-Target $Url; $S.Opened = 1 } catch { }
    }
    $S.Result = 'ready'; $S.Step = 'panel'; $S.Error = ''
    Write-Status -Force
    Set-Result 'ready'
    $S.Done = $true
    $exitCode = 0
} finally {
    if (-not $S.Done) {
        # Ctrl+C or a closed pipeline: the page says where it stopped.
        $S.Result = 'stopped'; $S.Error = 'interrupted'
        Write-Status -Force
        Set-Result 'interrupted'
        $exitCode = 21
    }
    if ($S.Writer) { try { $S.Writer.Dispose() } catch { } }
    if ($S.Lock) { try { $S.Lock.Dispose() } catch { } }
}
exit $exitCode
