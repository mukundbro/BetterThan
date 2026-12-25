# VeilStream — One-Click Windows Local Launcher (Zero dependencies, no Admin required!)
# Uses System.Net.Sockets.TcpListener to serve http://localhost:8080 cleanly.

param(
  [int]$Port = 8080
)

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Url = "http://localhost:$Port/"

$MimeTypes = @{
  ".html" = "text/html; charset=utf-8"
  ".css"  = "text/css; charset=utf-8"
  ".js"   = "text/javascript; charset=utf-8"
  ".json" = "application/json; charset=utf-8"
  ".svg"  = "image/svg+xml"
  ".png"  = "image/png"
  ".ico"  = "image/x-icon"
  ".md"   = "text/markdown; charset=utf-8"
}

$Listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port)
$Listener.Start()

Write-Host ""
Write-Host "  Lowkey is running at $Url" -ForegroundColor Cyan
Write-Host "  Press Ctrl+C to stop the server." -ForegroundColor DarkGray
Write-Host ""

if ($env:VEILSTREAM_NO_BROWSER -ne "1") {
  Start-Process $Url
}

try {
  while ($true) {
    $Client = $Listener.AcceptTcpClient()
    try {
      $Stream = $Client.GetStream()
      $Reader = New-Object System.IO.StreamReader($Stream, [System.Text.Encoding]::ASCII, $false, 4096, $true)
      $ReqLine = $Reader.ReadLine()
      if ([string]::IsNullOrEmpty($ReqLine)) { continue }

      # Drain headers
      while ($true) {
        $Line = $Reader.ReadLine()
        if ([string]::IsNullOrEmpty($Line)) { break }
      }

      $Parts = $ReqLine.Split(' ')
      $RawPath = if ($Parts.Length -ge 2) { $Parts[1] } else { "/" }
      $CleanPath = ($RawPath -split '\?')[0].TrimStart('/')
      $CleanPath = [Uri]::UnescapeDataString($CleanPath)
      if ([string]::IsNullOrEmpty($CleanPath)) { $CleanPath = "index.html" }

      $FullPath = [System.IO.Path]::GetFullPath((Join-Path $Root ($CleanPath -replace '/', '\')))
      if (-not $FullPath.StartsWith($Root, [System.StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path $FullPath -PathType Leaf)) {
        $Body = [System.Text.Encoding]::UTF8.GetBytes("Not found")
        $Header = "HTTP/1.1 404 Not Found`r`nContent-Type: text/plain`r`nContent-Length: $($Body.Length)`r`nConnection: close`r`n`r`n"
      } else {
        $Ext = [System.IO.Path]::GetExtension($FullPath).ToLower()
        $Ct = if ($MimeTypes.ContainsKey($Ext)) { $MimeTypes[$Ext] } else { "application/octet-stream" }
        $Body = [System.IO.File]::ReadAllBytes($FullPath)
        $Header = "HTTP/1.1 200 OK`r`nContent-Type: $Ct`r`nCache-Control: no-cache`r`nContent-Length: $($Body.Length)`r`nConnection: close`r`n`r`n"
      }

      $HeaderBytes = [System.Text.Encoding]::ASCII.GetBytes($Header)
      $Stream.Write($HeaderBytes, 0, $HeaderBytes.Length)
      $Stream.Write($Body, 0, $Body.Length)
      $Stream.Flush()
    } catch {
      # ignore aborted client connections
    } finally {
      $Client.Close()
    }
  }
} finally {
  $Listener.Stop()
}
