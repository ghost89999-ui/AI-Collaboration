param([ValidateSet('check', 'login')][string]$Action = 'check')
$ErrorActionPreference = 'Stop'
$bridgeFolder = [System.IO.Path]::GetFullPath($PSScriptRoot)
$pathValues = @($env:Path, [Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User'))
$env:Path = (($pathValues -join ';') -split ';' | Where-Object { $_ } | Select-Object -Unique) -join ';'
$nodeFound = Get-Command node.exe -ErrorAction SilentlyContinue
$nodeOptions = @($(if ($nodeFound) { $nodeFound.Source }), (Join-Path $env:ProgramFiles 'nodejs\node.exe'), (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe'), (Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'))
$nodeExecutable = $nodeOptions | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
if (-not $nodeExecutable) {
    Write-Host 'Node.js가 필요합니다. 아래 공식 페이지에서 Windows용 LTS를 설치해주세요.'
    Write-Host 'https://nodejs.org/en/download'
    Write-Host '설치가 끝나면 이 창을 닫고 환경확인-gpt.cmd를 다시 실행하세요.'
    exit 1
}
if ($Action -eq 'login') {
    Write-Host '로그인할 도구를 선택하세요. 본인 계정으로 로그인합니다.'
    Write-Host '1. Codex (ChatGPT 계정)'
    Write-Host '2. Claude Code (Claude 계정)'
    Write-Host '0. 종료'
    $loginChoice = Read-Host '번호'
    switch ($loginChoice) {
        '1' { & $nodeExecutable (Join-Path $bridgeFolder 'check-environment.cjs') --login codex }
        '2' { & $nodeExecutable (Join-Path $bridgeFolder 'check-environment.cjs') --login claude }
        default { exit 0 }
    }
} else {
    & $nodeExecutable (Join-Path $bridgeFolder 'check-environment.cjs')
}
exit $LASTEXITCODE
