<# : batch portion
@echo off
title DataWiz
powershell -NoProfile -ExecutionPolicy Bypass -Command "$env:DW_HOME='%~dp0'; iex (${%~f0} | Out-String)"
echo.
pause
exit /b
#>
# ---------------------------------------------------------------- PowerShell part
# DataWiz, portable: everything it needs is in this folder (Node.js, the app, Postgres 16 with pgvector).
# Nothing is installed and nothing outside this folder is changed. Your data (database and uploaded files) stays in .\data.
# First start: makes new private keys for this computer, creates the database and asks for your organisation and name.
$ErrorActionPreference = 'Stop'
$home_  = $env:DW_HOME.TrimEnd('\')
$app    = Join-Path $home_ 'app'
$nodeD  = Join-Path $home_ 'runtime\node'
$pgBin  = Join-Path $home_ 'runtime\pgsql\Library\bin'
$data   = Join-Path $home_ 'data'
$envF   = Join-Path $app '.env.local'
$log    = Join-Path $home_ 'datawiz-start.log'
Start-Transcript -Path $log -Force | Out-Null
function Fail($m) { Write-Host ""; Write-Host "STOPPED: $m" -ForegroundColor Red; Write-Host "Details are in $log"; Stop-Transcript | Out-Null; exit 1 }
function Step($m) { Write-Host ""; Write-Host "== $m" -ForegroundColor Cyan }
function Free($p) { -not (Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue) }
function FreeFrom($p) { while (-not (Free $p)) { $p++ }; $p }
function Node { & (Join-Path $nodeD 'node.exe') @args; if ($LASTEXITCODE) { throw "node $($args[0]) stopped with code $LASTEXITCODE" } }
try {
  if ($home_ -match '[^\x20-\x7E]') { Fail "Move this folder to a path with plain letters only, for example C:\DataWiz, then start again." }
  if (-not (Test-Path (Join-Path $nodeD 'node.exe')) -or -not (Test-Path (Join-Path $pgBin 'pg_ctl.exe'))) { Fail 'The runtime folder is incomplete. Unzip the whole DataWiz zip again.' }
  $env:Path = "$nodeD;$pgBin;$env:Path"
  Set-Location -LiteralPath $app

  # A copy from GitHub comes without app\node_modules (GitHub uploads skip it): unpack it from node_modules.zip beside this file.
  $nm = Join-Path $app 'node_modules'; $tmpNm = Join-Path $app 'nm-new'
  if (-not (Test-Path -LiteralPath (Join-Path $nm 'pg\package.json')) -or (Test-Path -LiteralPath $tmpNm)) {
    $nmZip = Join-Path $home_ 'node_modules.zip'
    if (-not (Test-Path -LiteralPath $nmZip)) { Fail 'The folder app\node_modules is missing. Put node_modules.zip beside Start DataWiz.bat and start again.' }
    Step 'Unpacking the app packages (first start only, about a minute)'
    if (Test-Path -LiteralPath $tmpNm) { Remove-Item -LiteralPath $tmpNm -Recurse -Force }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    try { [IO.Compression.ZipFile]::ExtractToDirectory($nmZip, $tmpNm) }
    catch { Fail "Could not unpack node_modules.zip: $($_.Exception.Message) If the path is too long, move this folder to C:\DataWiz and start again." }
    New-Item -ItemType Directory -Force $nm | Out-Null
    foreach ($x in Get-ChildItem -LiteralPath $tmpNm -Force) { $to = Join-Path $nm $x.Name; if (-not (Test-Path -LiteralPath $to)) { Move-Item -LiteralPath $x.FullName -Destination $to } }
    Remove-Item -LiteralPath $tmpNm -Recurse -Force
  }

  # The app's own packages are linked inside node_modules (folder links need no admin rights). Made again if the folder moved.
  foreach ($p in Get-ChildItem (Join-Path $app 'packages') -Directory) {
    $link = Join-Path $app "node_modules\@datawiz\$($p.Name)"
    $ok = (Test-Path $link) -and ([string]((Get-Item $link -Force).Target) -replace '\\$','') -eq ($p.FullName -replace '\\$','')
    if (-not $ok) {
      if (Test-Path $link) { cmd /c rmdir "$link" | Out-Null }
      New-Item -ItemType Directory -Force (Split-Path $link) | Out-Null
      cmd /c mklink /J "$link" "$($p.FullName)" | Out-Null
      if (-not (Test-Path (Join-Path $link 'package.json'))) { Fail "Could not link $($p.Name) inside node_modules." }
    }
  }

  $first = -not (Test-Path $envF)
  if ($first) {
    Step 'First start: making new private keys for this computer'
    $pgPort = FreeFrom 5533   # its own range, so it never takes the port of another DataWiz on this computer
    Node scripts/bootstrap.js --port $pgPort --pg-bin $pgBin --pg-data (Join-Path $data 'pgdata') --data-root (Join-Path $data 'files')
  } else {
    # The folder may have been moved or copied: point the settings at where it is now (values are not shown).
    $t = Get-Content -LiteralPath $envF -Raw
    $t = $t -replace '(?m)^PG_BIN=.*$', "PG_BIN=$pgBin" -replace '(?m)^PG_DATA=.*$', ("PG_DATA=" + (Join-Path $data 'pgdata')) -replace '(?m)^DATAWIZ_DATA_ROOT=.*$', ("DATAWIZ_DATA_ROOT=" + (Join-Path $data 'files'))
    [IO.File]::WriteAllText($envF, $t)
  }

  if (-not (Test-Path (Join-Path $data 'pgdata\PG_VERSION'))) { Step 'Creating the database (inside this folder)'; Node db/pg.js init }
  # Another program may hold this copy's database port now. If this copy's own database is not the one running, move to a free port.
  $conf = Join-Path $data 'pgdata\postgresql.conf'
  $pgPort = [int]([regex]::Match((Get-Content -LiteralPath $envF -Raw), '(?m)^PG_PORT=(\d+)').Groups[1].Value)
  & (Join-Path $pgBin 'pg_ctl.exe') -D (Join-Path $data 'pgdata') status | Out-Null
  if ($LASTEXITCODE -ne 0 -and -not (Free $pgPort)) {
    $new = FreeFrom ([Math]::Max($pgPort + 1, 5533))
    [IO.File]::WriteAllText($envF, ((Get-Content -LiteralPath $envF -Raw) -replace '(?m)^PG_PORT=\d+', "PG_PORT=$new"))
    [IO.File]::WriteAllText($conf, ((Get-Content -LiteralPath $conf -Raw) -replace '(?m)^port = \d+', "port = $new"))
    Write-Host "Database port $pgPort is used by another program; using $new instead."
  }
  Step 'Starting the database'
  Node db/pg.js start
  Step 'Bringing the database tables up to date'
  Node db/migrate.js

  # Setup counts as done once the sign-in line is saved, so a start that stopped half way asks again.
  if (-not (Select-String -LiteralPath $envF -Pattern '^DATAWIZ_LOCAL_SIGNIN=' -Quiet)) {
    Step 'Your organisation and you as its admin'
    $org   = if ($env:DW_SETUP_ORG) { $env:DW_SETUP_ORG } else { Read-Host 'Organisation name (your company)' }
    $name  = if ($env:DW_SETUP_NAME) { $env:DW_SETUP_NAME } else { Read-Host 'Your name' }
    $email = if ($env:DW_SETUP_EMAIL) { $env:DW_SETUP_EMAIL } else { Read-Host 'Your work email' }
    $out = (& (Join-Path $nodeD 'node.exe') packages/orchestrator/src/cli.js setup --org "$org" --name "$name" --email "$email" 2>&1) -join "`n"
    if ($LASTEXITCODE) { Fail "Setup did not finish: $($out -replace '(?s)^.*\n','')" }
    $m = [regex]::Match($out, 'DATAWIZ_LOCAL_SIGNIN=([0-9a-f-]{36}:[0-9a-f-]{36})')
    if (-not $m.Success) { Fail 'Setup finished but gave no sign-in line.' }
    # One-click sign-in for this computer only (DataWiz allows it only from this machine's own address).
    Add-Content -LiteralPath $envF -Value "DATAWIZ_LOCAL_SIGNIN=$($m.Groups[1].Value)"
    Write-Host 'Done. You are the admin of your organisation.'
  }

  $port = if ($env:DW_PORT) { [int]$env:DW_PORT } else { FreeFrom 8787 }
  $env:DATAWIZ_API_PORT = "$port"
  Step "Starting DataWiz on http://127.0.0.1:$port"
  if (-not $env:DW_NO_BROWSER) { Start-Process -WindowStyle Hidden cmd -ArgumentList "/c timeout /t 8 >nul & start `"`" `"http://127.0.0.1:$port`"" }
  Write-Host 'Your browser opens by itself. Keep this window open: closing it stops DataWiz.'
  Write-Host 'In Settings: connect Oracle (integration user and password).'
  Stop-Transcript | Out-Null
  & (Join-Path $nodeD 'node.exe') packages/orchestrator/scripts/start.js
} catch { Fail $_.Exception.Message }
