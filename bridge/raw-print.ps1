# Envia um ficheiro de bytes (ESC/POS) em modo RAW para uma impressora instalada no Windows.
param([Parameter(Mandatory)][string]$PrinterName, [Parameter(Mandatory)][string]$Path)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class RawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public class DocInfo { public string Name; public string Output; public string Type; }
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool OpenPrinter(string n, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] static extern int StartDocPrinter(IntPtr h, int level, [In] DocInfo i);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] static extern bool WritePrinter(IntPtr h, byte[] b, int n, out int w);
  public static int Send(string printer, byte[] data) {
    IntPtr h; if (!OpenPrinter(printer, out h, IntPtr.Zero)) return -1;
    try {
      int id = StartDocPrinter(h, 1, new DocInfo { Name = "PennyPOS", Type = "RAW" }); if (id == 0) return -2;
      int w = 0; bool ok = StartPagePrinter(h) && WritePrinter(h, data, data.Length, out w) && EndPagePrinter(h);
      EndDocPrinter(h); return ok && w == data.Length ? id : -3;
    } finally { ClosePrinter(h); }
  }
}
'@
$id = [RawPrinter]::Send($PrinterName, [IO.File]::ReadAllBytes($Path))
if ($id -lt 0) { Write-Output "A impressora do Windows '$PrinterName' nao foi encontrada ou recusou o trabalho ($id)."; exit 1 }
# O trabalho sai da fila quando o Windows o entrega à impressora. Se ficar preso é retirado,
# para que uma nova tentativa não produza dois talões.
for ($i = 0; $i -lt 30; $i++) {
  $job = Get-PrintJob -PrinterName $PrinterName -ID $id -ErrorAction SilentlyContinue
  if (-not $job -or "$($job.JobStatus)" -match 'Printed|Complete') { exit 0 }
  Start-Sleep -Milliseconds 500
}
Remove-PrintJob -PrinterName $PrinterName -ID $id -ErrorAction SilentlyContinue
Write-Output "A impressora nao aceitou o trabalho ($($job.JobStatus)). Verifique se esta ligada e com papel."
exit 1
