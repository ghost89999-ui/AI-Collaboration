param([switch]$NoOpen, [int]$Port = 37223)
$ErrorActionPreference = 'Stop'
$bridgeRoot = [System.IO.Path]::GetFullPath($PSScriptRoot)
$applicationId = 'ai-collaboration-gpt'
$runtimeDir = Join-Path $bridgeRoot '.runtime'
New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null
$serverInfoPath = Join-Path $runtimeDir 'server.json'
$updateTransaction = Join-Path $runtimeDir 'app-update\transaction.json'
function Get-ExistingBridgeUrl {
    if (Test-Path -LiteralPath $serverInfoPath) {
    try {
        $info = Get-Content -LiteralPath $serverInfoPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($info.testMode -ne $true -and $info.bridgeRoot -eq $bridgeRoot -and $info.url -match '^http://127\.0\.0\.1:\d+$') {
            $status = Invoke-RestMethod -Uri ($info.url + '/api/status') -TimeoutSec 2
            if ($status.application -eq $applicationId -and $status.bridgeRoot -eq $bridgeRoot -and $status.testMode -ne $true) {
                return $info.url
            }
        }
    } catch {}
    }
}
if (-not (Test-Path -LiteralPath $updateTransaction)) {
    $existingUrl = Get-ExistingBridgeUrl
    if ($existingUrl) {
        if (-not $NoOpen) { Start-Process $existingUrl }
        Write-Output $existingUrl
        exit 0
    }
}
$pathValues = @($env:Path, [Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User'))
$env:Path = (($pathValues -join ';') -split ';' | Where-Object { $_ } | Select-Object -Unique) -join ';'
$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
$nodePath = if ($nodeCommand) { $nodeCommand.Source } else { Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' }
if (-not (Test-Path -LiteralPath $nodePath)) { throw 'Node.js를 찾지 못했습니다. Node.js LTS를 설치한 뒤 환경확인-gpt.cmd를 실행해 주세요.' }
if (Test-Path -LiteralPath $updateTransaction) {
    & $nodePath (Join-Path $bridgeRoot 'update-worker.cjs') '--recover'
    if ($LASTEXITCODE -ne 0) { throw '업데이트가 진행 중이거나 복구가 필요합니다. 잠시 뒤 협업툴 시작 파일을 다시 실행해 주세요.' }
    $existingUrl = Get-ExistingBridgeUrl
    if ($existingUrl) {
        if (-not $NoOpen) { Start-Process $existingUrl }
        Write-Output $existingUrl
        exit 0
    }
}
$chosenPort = $Port
if ($Port -gt 0) {
    try {
        $portUsed = [System.Net.Sockets.TcpClient]::new()
        $connect = $portUsed.ConnectAsync('127.0.0.1', $Port)
        if ($connect.Wait(500) -and $portUsed.Connected) { $chosenPort = 0 }
        $portUsed.Dispose()
    } catch { if ($portUsed) { $portUsed.Dispose() } }
}
$serverScript = Join-Path $bridgeRoot 'server.cjs'
$stdoutPath = Join-Path $runtimeDir 'server-out-gpt.log'
$stderrPath = Join-Path $runtimeDir 'server-error-gpt.log'
$previousPort = [Environment]::GetEnvironmentVariable('AI_BRIDGE_PORT', 'Process')
try {
    [Environment]::SetEnvironmentVariable('AI_BRIDGE_PORT', [string]$chosenPort, 'Process')
    $process = Start-Process -FilePath $nodePath -ArgumentList @(('"' + $serverScript + '"')) -WorkingDirectory $bridgeRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath
} finally { [Environment]::SetEnvironmentVariable('AI_BRIDGE_PORT', $previousPort, 'Process') }
for ($attempt = 0; $attempt -lt 40; $attempt++) {
    Start-Sleep -Milliseconds 250
    $process.Refresh()
    if ($process.HasExited) { throw ('협업툴을 시작하지 못했습니다. 로그: ' + $stderrPath) }
    if (-not (Test-Path -LiteralPath $serverInfoPath)) { continue }
    try {
        $info = Get-Content -LiteralPath $serverInfoPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($info.pid -ne $process.Id -or $info.bridgeRoot -ne $bridgeRoot -or $info.testMode -eq $true) { continue }
        $status = Invoke-RestMethod -Uri ($info.url + '/api/status') -TimeoutSec 2
        if ($status.application -ne $applicationId -or $status.bridgeRoot -ne $bridgeRoot) { continue }
        if (-not $NoOpen) { Start-Process $info.url }
        Write-Output $info.url
        exit 0
    } catch {}
}
throw ('협업 화면을 열지 못했습니다. 로그: ' + $stderrPath)
