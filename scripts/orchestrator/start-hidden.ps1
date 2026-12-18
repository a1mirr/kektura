param([Parameter(Mandatory = $true)][string]$Script, [Parameter(Mandatory = $true)][string]$Directory)
$ErrorActionPreference = "Stop"
$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
$created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
  CommandLine = "cmd.exe /d /c `"$Script`""
  CurrentDirectory = $Directory
  ProcessStartupInformation = $startup
}
if ($created.ReturnValue -ne 0) {
  [Console]::Error.WriteLine("Win32_Process.Create returned $($created.ReturnValue)")
  exit 1
}
"pid=$($created.ProcessId)"
