$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$electron = Join-Path $projectRoot "node_modules\electron\dist\electron.exe"

if (-not (Test-Path -LiteralPath $electron)) {
  throw "Electron не найден. Выполните pnpm install или запустите готовый EXE из папки release."
}

$process = Start-Process -FilePath $electron -ArgumentList $projectRoot -WorkingDirectory $projectRoot -PassThru
Write-Host "MYTHOS Story Director запущен как отдельное настольное приложение."
Wait-Process -Id $process.Id
