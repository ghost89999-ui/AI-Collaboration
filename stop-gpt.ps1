$ErrorActionPreference = 'Stop'
$bridgeRoot = [System.IO.Path]::GetFullPath($PSScriptRoot)
$serverInfoPath = Join-Path $bridgeRoot '.runtime\server.json'
$updateTransaction = Join-Path $bridgeRoot '.runtime\app-update\transaction.json'
if (Test-Path -LiteralPath $updateTransaction) { throw '업데이트가 끝난 뒤 종료해 주세요.' }
if (-not (Test-Path -LiteralPath $serverInfoPath)) { Write-Host '조박사는 현재 실행 중이 아닙니다.'; exit 0 }
$info = Get-Content -LiteralPath $serverInfoPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ($info.bridgeRoot -ne $bridgeRoot -or $info.testMode -eq $true) { throw '이 폴더에서 실행한 조박사인지 확인할 수 없어 종료하지 않았습니다.' }
$bridgePid = [int]$info.pid
if ($bridgePid -le 0) { throw '실행 정보를 확인할 수 없습니다.' }
$bridgeProcess = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $bridgePid)
if (-not $bridgeProcess) { Write-Host '조박사는 이미 종료되었습니다.'; exit 0 }
$expectedScript = Join-Path $bridgeRoot 'server.cjs'
$scriptPattern = '(^|\s|")' + [regex]::Escape($expectedScript) + '("|\s|$)'
if ($bridgeProcess.Name -ne 'node.exe' -or $bridgeProcess.CommandLine -notmatch $scriptPattern) { throw '현재 프로세스가 이 조박사와 일치하지 않아 종료하지 않았습니다.' }
if ($info.url -notmatch '^http://127\.0\.0\.1:\d+$') { throw '조박사 주소가 올바르지 않습니다.' }
try { $status = Invoke-RestMethod -Uri ($info.url + '/api/status') -TimeoutSec 3 } catch { $status = $null }
if ($status) {
    if ($status.application -ne 'ai-collaboration-gpt' -or $status.bridgeRoot -ne $bridgeRoot) { throw '주소에 연결된 프로그램이 일치하지 않아 종료하지 않았습니다.' }
    if ($status.updating) { throw '업데이트가 끝난 뒤 종료해 주세요.' }
    if ($status.activeRun) {
        $stopBody = @{ runId = $status.activeRun.id } | ConvertTo-Json -Compress
        Invoke-RestMethod -Method Post -Uri ($info.url + '/api/stop') -ContentType 'application/json' -Body $stopBody -TimeoutSec 5 | Out-Null
        for ($attempt = 0; $attempt -lt 30; $attempt++) {
            Start-Sleep -Milliseconds 250
            try { $status = Invoke-RestMethod -Uri ($info.url + '/api/status') -TimeoutSec 2 } catch { break }
            if (-not $status.activeRun) { break }
        }
    }
}
$bridgeProcess = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $bridgePid)
if (Test-Path -LiteralPath $updateTransaction) { throw '업데이트가 끝난 뒤 종료해 주세요.' }
if ($bridgeProcess) {
    if ($bridgeProcess.Name -ne 'node.exe' -or $bridgeProcess.CommandLine -notmatch $scriptPattern) { throw '프로세스가 바뀌어 종료하지 않았습니다.' }
    & taskkill.exe /PID ([string]$bridgePid) /T /F | Out-Null
    if ($LASTEXITCODE -ne 0 -and (Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $bridgePid))) { throw '조박사를 종료하지 못했습니다.' }
}
Write-Host '조박사를 종료했습니다. 프로젝트 설정과 작업 기록은 보관됩니다.'
