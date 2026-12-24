param(
  [Parameter(Mandatory=$true)][string]$Workspace,
  [Parameter(Mandatory=$true)][string]$Whisper,
  [Parameter(Mandatory=$true)][string]$Model,
  [Parameter(Mandatory=$true)][string]$LinuxNode,
  [Parameter(Mandatory=$true)][string]$Python,
  [Parameter(Mandatory=$true)][string]$Models,
  [Parameter(Mandatory=$true)][string]$Handoff
)
$ErrorActionPreference = 'Stop'
$created = $false
$stream = $null
$job = [IntPtr]::Zero
try {
  if (-not [System.IO.Path]::IsPathFullyQualified($Handoff) -or $Handoff -notmatch '^[A-Za-z]:[\\/]' -or (Test-Path -LiteralPath $Handoff)) { throw 'Handoff must be a new absolute directory' }
  $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
  [System.IO.Directory]::CreateDirectory($Handoff) | Out-Null
  $created = $true
  $acl = [System.Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($sid)
  $acl.SetAccessRuleProtection($true, $false)
  $inherit = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit
  $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', $inherit, 'None', 'Allow'))
  Set-Acl -LiteralPath $Handoff -AclObject $acl
  # A Windows job closes all Windows children when the launcher terminates.
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FleetUsbJob {
 [StructLayout(LayoutKind.Sequential)] struct Basic { public long A, B; public uint Flags; public UIntPtr Min, Max; public uint Active; public UIntPtr Affinity; public uint Priority, Scheduling; }
 [StructLayout(LayoutKind.Sequential)] struct Io { public ulong A,B,C,D,E,F; }
 [StructLayout(LayoutKind.Sequential)] struct Extended { public Basic Basic; public Io Io; public UIntPtr P,J,PP,PJ; }
 [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr a, string b);
 [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr h, int c, ref Extended x, uint n);
 [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr h, IntPtr p);
 [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
 [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
 public static void Assign(IntPtr h, IntPtr p) { if (!AssignProcessToJobObject(h,p)) throw new Exception(); }
 public static IntPtr Create() { var h=CreateJobObject(IntPtr.Zero,null); if(h==IntPtr.Zero) throw new Exception(); var x=new Extended(); x.Basic.Flags=0x2000; if(!SetInformationJobObject(h,9,ref x,(uint)Marshal.SizeOf(typeof(Extended)))) { CloseHandle(h); throw new Exception(); } return h; }
}
'@
  $job = [FleetUsbJob]::Create()
  $bytes = [byte[]]::new(32)
  [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
  $secret = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')
  $file = Join-Path $Handoff 'secret.txt'
  $stream = [System.IO.FileStream]::new($file, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::Read, 4096, [System.IO.FileOptions]::DeleteOnClose)
  $encoded = [System.Text.Encoding]::ASCII.GetBytes($secret)
  $stream.Write($encoded, 0, $encoded.Length); $stream.Flush()
  [Array]::Clear($bytes, 0, $bytes.Length); [Array]::Clear($encoded, 0, $encoded.Length); $secret = $null
  $start = [System.Diagnostics.ProcessStartInfo]::new()
  $start.FileName = (Get-Command node -ErrorAction Stop).Source
  $start.UseShellExecute = $false
  $start.RedirectStandardInput = $true
  foreach ($value in @((Join-Path $PSScriptRoot 'launch.cjs'), '--workspace', $Workspace, '--whisper', $Whisper, '--model', $Model, '--linux-node', $LinuxNode, '--python', $Python, '--models', $Models, '--handoff', $Handoff)) { $start.ArgumentList.Add($value) }
  $process = [System.Diagnostics.Process]::Start($start)
  [FleetUsbJob]::Assign($job, $process.Handle)
  $process.StandardInput.WriteLine('go'); $process.StandardInput.Close()
  $process.WaitForExit()
  if ($process.ExitCode -ne 0) { throw 'Launcher failed' }
} catch {
  [Console]::Error.WriteLine('Local USB voice fixture could not start or stopped unexpectedly.')
  exit 1
} finally {
  if ($null -ne $stream) { $stream.Dispose() }
  if ($created) { Remove-Item -LiteralPath $Handoff -Force -ErrorAction SilentlyContinue }
  if ($job -ne [IntPtr]::Zero) { [FleetUsbJob]::CloseHandle($job) | Out-Null }
}
