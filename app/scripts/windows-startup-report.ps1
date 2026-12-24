& {
  $ErrorActionPreference = 'Continue'
  $since = (Get-Date).AddDays(-3)
  $exe = $env:LLM_WIKI_EXE
  if (-not $exe) {
    Add-Type -AssemblyName System.Windows.Forms
    $pick = New-Object System.Windows.Forms.OpenFileDialog
    $pick.Title = 'LLM Wiki.exe'
    $pick.Filter = 'LLM Wiki.exe|LLM Wiki.exe'
    if ($pick.ShowDialog() -ne 'OK') { Write-Host 'Cancelled'; return }
    $exe = $pick.FileName
  }
  $app = Split-Path $exe
  $work = Join-Path $env:TEMP ('llm-wiki-check-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
  New-Item -ItemType Directory $work | Out-Null
  $file = Join-Path $work 'report.txt'
  $out = New-Object System.Collections.Generic.List[string]
  function Add($title, $value) {
    $out.Add("== $title")
    $out.Add((($value | Out-String -Width 400).Trim()))
  }
  function Try-Start($name, $options) {
    Write-Host "Checking: $name (up to 25 seconds)"
    $log = Join-Path $work "$name.log"
    $list = @('--enable-logging=file', "--log-file=`"$log`"") + $options
    try { $p = Start-Process -FilePath $exe -ArgumentList $list -PassThru -ErrorAction Stop }
    catch { Add "start $name" ('could not start: ' + $_.Exception.Message); return }
    $null = $p.Handle
    $begin = Get-Date
    $state = 'no window after 25 s, still running'
    while (((Get-Date) - $begin).TotalSeconds -lt 25) {
      $p.Refresh()
      if ($p.HasExited) { $state = 'exited, code 0x{0:X8}' -f $p.ExitCode; break }
      if ($p.MainWindowHandle -ne 0) { $state = "window shown: $($p.MainWindowTitle)"; break }
      Start-Sleep -Milliseconds 200
    }
    $seconds = ((Get-Date) - $begin).TotalSeconds
    if (-not $p.HasExited) { Start-Sleep 5; $p.Refresh(); if ($p.HasExited) { $state += ', then exited, code 0x{0:X8}' -f $p.ExitCode } }
    Add "start $name" ('{0} ({1:N1} s)' -f $state, $seconds)
    if ($options -and -not $p.HasExited) { taskkill.exe /PID $p.Id /T /F 2>&1 | Out-Null; Start-Sleep 1 }
    if (Test-Path $log) { Add "log $name" (Get-Content $log -Tail 40 -ErrorAction SilentlyContinue) }
  }
  Add 'windows' ((Get-CimInstance Win32_OperatingSystem | ForEach-Object { "$($_.Caption) $($_.Version) $($_.OSArchitecture)" }))
  Add 'app' "$exe`nversion $((Get-Item $exe).VersionInfo.ProductVersion), files $((Get-ChildItem $app -Recurse -File -ErrorAction SilentlyContinue | Measure-Object).Count), downloaded mark $([bool](Get-Item $exe -Stream Zone.Identifier -ErrorAction SilentlyContinue))"
  Add 'smart app control (0 off, 1 on, 2 evaluation)' (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy' -ErrorAction SilentlyContinue).VerifiedAndReputablePolicyState
  Add 'security products' (Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntiVirusProduct -ErrorAction SilentlyContinue | ForEach-Object displayName)
  Add 'graphics' (Get-CimInstance Win32_VideoController | ForEach-Object { "$($_.Name) $($_.DriverVersion)" })
  Add 'already running' (Get-Process 'LLM Wiki' -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id) $($_.StartTime) $($_.Path)" })
  foreach ($name in 'LLM Wiki', 'llm-wiki-app') {
    $data = Join-Path $env:APPDATA $name
    if (Test-Path $data) {
      Add "settings $name" (Get-ChildItem $data | ForEach-Object { "$($_.LastWriteTime.ToString('s')) $($_.Length) $($_.Name)" })
      Add "crash reports $name" (Get-ChildItem (Join-Path $data 'Crashpad') -Recurse -Filter *.dmp -ErrorAction SilentlyContinue | ForEach-Object { "$($_.LastWriteTime.ToString('s')) $($_.Name)" })
      Add "running mark $name" (Get-Content (Join-Path $data 'running-instance.json') -ErrorAction SilentlyContinue)
    }
  }
  Try-Start 'normal' @()
  Try-Start 'new-settings' @("--user-data-dir=`"$work\profile1`"")
  Try-Start 'new-settings-no-gpu' @("--user-data-dir=`"$work\profile2`"", '--disable-gpu')
  Start-Sleep 3
  foreach ($log in 'Application', 'Microsoft-Windows-CodeIntegrity/Operational', 'Microsoft-Windows-Windows Defender/Operational', 'Microsoft-Windows-AppLocker/EXE and DLL') {
    $events = Get-WinEvent -FilterHashtable @{ LogName = $log; StartTime = $since } -ErrorAction SilentlyContinue |
      Where-Object { $_.Message -like '*LLM Wiki*' } | Select-Object -First 6
    Add "events $log" ($events | ForEach-Object { "$($_.TimeCreated.ToString('s')) $($_.ProviderName) $($_.Id)`n$($_.Message)" })
  }
  $text = ($out -join "`r`n").Replace($env:USERPROFILE, '%USERPROFILE%').Replace($env:COMPUTERNAME, '%COMPUTERNAME%')
  [IO.File]::WriteAllText($file, $text, (New-Object Text.UTF8Encoding $true))
  Remove-Item (Join-Path $work 'profile1'), (Join-Path $work 'profile2') -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host "Done: $file"
  if (-not $env:LLM_WIKI_EXE) { notepad.exe $file }
}
