param(
  [int]$Port = 3000
)

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$LocalUrl = "http://127.0.0.1:$Port/"

$LanIps = [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() |
  Where-Object { $_.OperationalStatus -eq 'Up' -and $_.NetworkInterfaceType -ne 'Loopback' } |
  ForEach-Object { $_.GetIPProperties().UnicastAddresses } |
  Where-Object { $_.Address.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork } |
  Select-Object -ExpandProperty Address |
  ForEach-Object { $_.ToString() } |
  Where-Object { $_ -ne "127.0.0.1" -and $_ -notlike "169.254.*" }

$Shared = [hashtable]::Synchronized(@{
  Root = $Root
  Rooms = [hashtable]::Synchronized(@{
    "PRV-COUPLE" = [PSCustomObject]@{
      id = "PRV-COUPLE"
      name = "Notre Film a Distance"
      contentId = "film-nuit-tokyo"
      platform = "prime"
      visibility = "private"
      inviteCode = "LOVE26"
      ownerName = "Amine (Admin)"
      ownerHasPlatform = $true
      maxParticipants = 2
      currentParticipants = 2
      durationSec = 4200
      remainingSec = 3500
      status = "live"
      rules = "Salon prive sur invitation uniquement."
    }
  })
  Events = [hashtable]::Synchronized(@{})
  Members = [hashtable]::Synchronized(@{})
  StreamState = [hashtable]::Synchronized(@{})
  EventSeq = 0
  Lock = New-Object System.Object
})

$WorkerScript = {
  param($Client, $Shared)

  $Mime = @{
    ".html" = "text/html; charset=utf-8"
    ".css"  = "text/css; charset=utf-8"
    ".js"   = "application/javascript; charset=utf-8"
    ".json" = "application/json; charset=utf-8"
    ".svg"  = "image/svg+xml"
    ".png"  = "image/png"
    ".jpg"  = "image/jpeg"
    ".ico"  = "image/x-icon"
    ".mp4"  = "video/mp4"
    ".webm" = "video/webm"
  }

  function Send-Response {
    param($Stream, [string]$Status, [string]$ContentType, [byte[]]$Body)
    $Header = "HTTP/1.1 $Status`r`nContent-Type: $ContentType`r`nContent-Length: $($Body.Length)`r`nCache-Control: no-cache`r`nAccess-Control-Allow-Origin: *`r`nAccess-Control-Allow-Methods: GET, POST, OPTIONS`r`nAccess-Control-Allow-Headers: Content-Type`r`nConnection: close`r`n`r`n"
    $HeaderBytes = [System.Text.Encoding]::ASCII.GetBytes($Header)
    $Stream.Write($HeaderBytes, 0, $HeaderBytes.Length)
    if ($Body.Length -gt 0) { $Stream.Write($Body, 0, $Body.Length) }
    $Stream.Flush()
  }

  function Send-Json {
    param($Stream, [string]$Json, [string]$Status = "200 OK")
    $Bytes = [System.Text.Encoding]::UTF8.GetBytes($Json)
    Send-Response -Stream $Stream -Status $Status -ContentType "application/json; charset=utf-8" -Body $Bytes
  }

  function To-JsonArray {
    param([array]$Items)
    if (-not $Items -or $Items.Count -eq 0) { return "[]" }
    $parts = @()
    foreach ($it in $Items) {
      $parts += ($it | ConvertTo-Json -Depth 10 -Compress)
    }
    return "[" + ($parts -join ",") + "]"
  }

  try {
    $Stream = $Client.GetStream()
    $Stream.ReadTimeout = 4000

    # Read raw bytes until end of HTTP headers (\r\n\r\n) so Content-Length matches exact UTF-8 bytes
    $Mem = New-Object System.IO.MemoryStream
    $Chunk = New-Object byte[] 4096
    $HeaderEndIndex = -1
    while ($HeaderEndIndex -lt 0) {
      $Read = $Stream.Read($Chunk, 0, $Chunk.Length)
      if ($Read -le 0) { break }
      $Mem.Write($Chunk, 0, $Read)
      $All = $Mem.ToArray()
      for ($i = 0; $i -le $All.Length - 4; $i++) {
        if ($All[$i] -eq 13 -and $All[$i+1] -eq 10 -and $All[$i+2] -eq 13 -and $All[$i+3] -eq 10) {
          $HeaderEndIndex = $i
          break
        }
      }
      if ($Mem.Length -gt 65536) { break }
    }

    if ($HeaderEndIndex -lt 0) {
      $Client.Close()
      return
    }

    $AllBytes = $Mem.ToArray()
    $HeaderStr = [System.Text.Encoding]::ASCII.GetString($AllBytes, 0, $HeaderEndIndex)
    $HeaderLines = $HeaderStr -split "`r`n"
    $RequestLine = $HeaderLines[0]
    if ([string]::IsNullOrWhiteSpace($RequestLine)) {
      $Client.Close()
      return
    }

    $ContentLength = 0
    foreach ($Line in $HeaderLines) {
      if ($Line -match '^Content-Length:\s*(\d+)') {
        $ContentLength = [int]$Matches[1]
      }
    }

    $BodyOffset = $HeaderEndIndex + 4
    $BodyText = ""
    if ($ContentLength -gt 0 -and $ContentLength -lt 1048576) {
      $BodyMs = New-Object System.IO.MemoryStream
      $InitialBodyLen = $AllBytes.Length - $BodyOffset
      if ($InitialBodyLen -gt 0) {
        $Take = [Math]::Min($InitialBodyLen, $ContentLength)
        $BodyMs.Write($AllBytes, $BodyOffset, $Take)
      }
      while ($BodyMs.Length -lt $ContentLength) {
        $Need = [Math]::Min($Chunk.Length, $ContentLength - [int]$BodyMs.Length)
        $n = $Stream.Read($Chunk, 0, $Need)
        if ($n -le 0) { break }
        $BodyMs.Write($Chunk, 0, $n)
      }
      $BodyText = [System.Text.Encoding]::UTF8.GetString($BodyMs.ToArray())
    }

    $Parts = $RequestLine.Split(' ')
    $Method = if ($Parts.Length -ge 1) { $Parts[0].ToUpper() } else { "GET" }
    $RawPath = if ($Parts.Length -ge 2) { $Parts[1] } else { "/" }
    $SplitUrl = $RawPath.Split('?', 2)
    $RoutePath = $SplitUrl[0]
    $QueryStr = if ($SplitUrl.Length -gt 1) { $SplitUrl[1] } else { "" }

    if ($Method -eq "OPTIONS") {
      Send-Response -Stream $Stream -Status "204 No Content" -ContentType "text/plain" -Body ([byte[]]@())
      return
    }

    if ($RoutePath -eq "/api/health") {
      Send-Json $Stream "{`"ok`":true,`"mode`":`"http-lan`",`"rooms`":$($Shared.Rooms.Count)}"
      return
    }

    if ($RoutePath -eq "/api/rooms" -and $Method -eq "GET") {
      $list = @()
      [System.Threading.Monitor]::Enter($Shared.Lock)
      try { $list = @($Shared.Rooms.Values) } finally { [System.Threading.Monitor]::Exit($Shared.Lock) }
      $arrJson = To-JsonArray $list
      Send-Json $Stream "{`"ok`":true,`"rooms`":$arrJson}"
      return
    }

    if ($RoutePath -eq "/api/rooms" -and $Method -eq "POST") {
      $room = $BodyText | ConvertFrom-Json
      if ($room -and $room.id) {
        [System.Threading.Monitor]::Enter($Shared.Lock)
        try { $Shared.Rooms[$room.id] = $room } finally { [System.Threading.Monitor]::Exit($Shared.Lock) }
        $rJson = $room | ConvertTo-Json -Depth 10 -Compress
        Send-Json $Stream "{`"ok`":true,`"room`":$rJson}"
      } else {
        Send-Json $Stream "{`"ok`":false,`"error`":`"Room invalide`"}" "400 Bad Request"
      }
      return
    }

    if ($RoutePath -eq "/api/rooms/delete" -and $Method -eq "POST") {
      $req = $BodyText | ConvertFrom-Json
      [System.Threading.Monitor]::Enter($Shared.Lock)
      try {
        if ($req.roomId -and $Shared.Rooms.ContainsKey($req.roomId)) {
          $Shared.Rooms.Remove($req.roomId)
          $Shared.Events.Remove($req.roomId)
          $Shared.Members.Remove($req.roomId)
          $Shared.StreamState.Remove($req.roomId)
        }
      } finally { [System.Threading.Monitor]::Exit($Shared.Lock) }
      Send-Json $Stream "{`"ok`":true}"
      return
    }

    if ($RoutePath -eq "/api/rooms/verify-code" -and $Method -eq "POST") {
      $req = $BodyText | ConvertFrom-Json
      $code = ([string]$req.code).Trim().ToUpper()
      $roomId = ([string]$req.roomId).Trim()
      $found = $null
      [System.Threading.Monitor]::Enter($Shared.Lock)
      try {
        foreach ($r in $Shared.Rooms.Values) {
          if ($roomId -and $r.id -eq $roomId) {
            if (-not $r.inviteCode -or ([string]$r.inviteCode).ToUpper() -eq $code -or $req.ownerId -eq $r.ownerId) {
              $found = $r; break
            }
          } elseif ($code -and (($r.inviteCode -and ([string]$r.inviteCode).ToUpper() -eq $code) -or ([string]$r.id).ToUpper() -eq $code)) {
            $found = $r; break
          }
        }
      } finally { [System.Threading.Monitor]::Exit($Shared.Lock) }
      if ($found) {
        $rJson = $found | ConvertTo-Json -Depth 10 -Compress
        Send-Json $Stream "{`"ok`":true,`"room`":$rJson}"
      } else {
        Send-Json $Stream "{`"ok`":false,`"error`":`"Code invalide`"}" "404 Not Found"
      }
      return
    }

    if ($RoutePath -eq "/api/rooms/join" -and $Method -eq "POST") {
      $req = $BodyText | ConvertFrom-Json
      $rid = [string]$req.roomId
      if ($rid -and $req.user -and $req.user.id) {
        $membersArr = @()
        $st = $null
        $seqNow = 0
        [System.Threading.Monitor]::Enter($Shared.Lock)
        try {
          if (-not $Shared.Members.ContainsKey($rid)) { $Shared.Members[$rid] = [hashtable]::Synchronized(@{}) }
          $Shared.Members[$rid][[string]$req.user.id] = $req.user
          $Shared.EventSeq++
          $seqNow = $Shared.EventSeq
          if (-not $Shared.Events.ContainsKey($rid)) { $Shared.Events[$rid] = New-Object System.Collections.ArrayList }
          [void]$Shared.Events[$rid].Add(@{
            seq = $seqNow
            payload = @{
              type = "member_joined"
              roomId = $rid
              senderId = [string]$req.user.id
              userName = [string]$req.user.name
            }
          })
          $membersArr = @($Shared.Members[$rid].Values)
          if ($Shared.StreamState.ContainsKey($rid)) { $st = $Shared.StreamState[$rid] }
        } finally { [System.Threading.Monitor]::Exit($Shared.Lock) }
        $mJson = To-JsonArray $membersArr
        $sJson = if ($st) { $st | ConvertTo-Json -Depth 10 -Compress } else { "null" }
        Send-Json $Stream "{`"ok`":true,`"members`":$mJson,`"streamState`":$sJson,`"latestSeq`":$seqNow}"
      } else {
        Send-Json $Stream "{`"ok`":false}" "400 Bad Request"
      }
      return
    }

    if ($RoutePath -eq "/api/rooms/leave" -and $Method -eq "POST") {
      $req = $BodyText | ConvertFrom-Json
      $rid = [string]$req.roomId
      $uid = [string]$req.userId
      [System.Threading.Monitor]::Enter($Shared.Lock)
      try {
        if ($rid -and $uid -and $Shared.Members.ContainsKey($rid) -and $Shared.Members[$rid].ContainsKey($uid)) {
          $Shared.Members[$rid].Remove($uid)
        }
      } finally { [System.Threading.Monitor]::Exit($Shared.Lock) }
      Send-Json $Stream "{`"ok`":true}"
      return
    }

    if ($RoutePath -eq "/api/rooms/event" -and $Method -eq "POST") {
      $ev = $BodyText | ConvertFrom-Json
      if ($ev -and $ev.roomId) {
        $rid = [string]$ev.roomId
        $seqNow = 0
        [System.Threading.Monitor]::Enter($Shared.Lock)
        try {
          if ($ev.type -eq "stream_source") {
            $Shared.StreamState[$rid] = @{
              mode = [string]$ev.mode
              url = [string]$ev.url
              label = [string]$ev.label
              isPlaying = $true
            }
          } elseif ($ev.type -eq "playback" -and $Shared.StreamState.ContainsKey($rid)) {
            $Shared.StreamState[$rid].isPlaying = [bool]$ev.isPlaying
            $Shared.StreamState[$rid].progress = $ev.progress
          }
          $Shared.EventSeq++
          $seqNow = $Shared.EventSeq
          if (-not $Shared.Events.ContainsKey($rid)) {
            $Shared.Events[$rid] = New-Object System.Collections.ArrayList
          }
          [void]$Shared.Events[$rid].Add(@{ seq = $seqNow; payload = $ev })
          if ($Shared.Events[$rid].Count -gt 60) {
            $Shared.Events[$rid].RemoveAt(0)
          }
        } finally { [System.Threading.Monitor]::Exit($Shared.Lock) }
        Send-Json $Stream "{`"ok`":true,`"seq`":$seqNow}"
      } else {
        Send-Json $Stream "{`"ok`":false}" "400 Bad Request"
      }
      return
    }

    if ($RoutePath -eq "/api/rooms/events" -and $Method -eq "GET") {
      $qRoom = ""
      $qSince = 0
      foreach ($pair in $QueryStr.Split('&')) {
        $kv = $pair.Split('=', 2)
        if ($kv[0] -eq "roomId" -and $kv.Length -gt 1) { $qRoom = [System.Uri]::UnescapeDataString($kv[1]) }
        if ($kv[0] -eq "since" -and $kv.Length -gt 1) { [void][int]::TryParse($kv[1], [ref]$qSince) }
      }
      $out = @()
      $membersArr = @()
      $seqNow = 0
      [System.Threading.Monitor]::Enter($Shared.Lock)
      try {
        $seqNow = $Shared.EventSeq
        if ($qRoom -and $Shared.Events.ContainsKey($qRoom)) {
          foreach ($e in $Shared.Events[$qRoom]) {
            if ($e.seq -gt $qSince) { $out += $e }
          }
        }
        if ($qRoom -and $Shared.Members.ContainsKey($qRoom)) {
          $membersArr = @($Shared.Members[$qRoom].Values)
        }
      } finally { [System.Threading.Monitor]::Exit($Shared.Lock) }
      $evJson = To-JsonArray $out
      $mJson = To-JsonArray $membersArr
      Send-Json $Stream "{`"ok`":true,`"events`":$evJson,`"members`":$mJson,`"latestSeq`":$seqNow}"
      return
    }

    # Static file serving
    $PathOnly = $RoutePath.TrimStart('/')
    if ([string]::IsNullOrWhiteSpace($PathOnly)) { $PathOnly = "index.html" }
    $PathOnly = [System.Uri]::UnescapeDataString($PathOnly).Replace('/', [System.IO.Path]::DirectorySeparatorChar)
    $FullPath = [System.IO.Path]::GetFullPath((Join-Path $Shared.Root $PathOnly))

    if ($FullPath.StartsWith($Shared.Root, [System.StringComparison]::OrdinalIgnoreCase) -and (Test-Path $FullPath -PathType Leaf)) {
      $Ext = [System.IO.Path]::GetExtension($FullPath).ToLower()
      $ContentType = if ($Mime.ContainsKey($Ext)) { $Mime[$Ext] } else { "application/octet-stream" }
      $Body = [System.IO.File]::ReadAllBytes($FullPath)
      Send-Response -Stream $Stream -Status "200 OK" -ContentType $ContentType -Body $Body
    } else {
      $Body = [System.Text.Encoding]::UTF8.GetBytes("404 Not Found")
      Send-Response -Stream $Stream -Status "404 Not Found" -ContentType "text/plain; charset=utf-8" -Body $Body
    }
  } catch {
    # Ignore client disconnect / timeout
  } finally {
    try { $Client.Close() } catch {}
  }
}

$Pool = [runspacefactory]::CreateRunspacePool(1, 16)
$Pool.Open()

$Tcp = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Any, $Port)
$Tcp.Start()

Write-Host "=====================================================" -ForegroundColor Cyan
Write-Host "  ciné-supporteur.com - Serveur Multi-Thread actif !" -ForegroundColor Green
Write-Host "  Sur ce PC       : $LocalUrl" -ForegroundColor Yellow
foreach ($ip in $LanIps) {
  Write-Host "  Sur telephone   : http://${ip}:$Port/ (meme Wi-Fi)" -ForegroundColor Cyan
}
Write-Host "  Appuyez sur Ctrl+C pour arreter le serveur." -ForegroundColor Gray
Write-Host "=====================================================" -ForegroundColor Cyan

$Handles = New-Object System.Collections.ArrayList

try {
  while ($true) {
    $Client = $Tcp.AcceptTcpClient()
    $Ps = [powershell]::Create()
    $Ps.RunspacePool = $Pool
    [void]$Ps.AddScript($WorkerScript).AddArgument($Client).AddArgument($Shared)
    $Async = $Ps.BeginInvoke()
    [void]$Handles.Add(@{ Ps = $Ps; Async = $Async })

    # Clean finished workers
    for ($i = $Handles.Count - 1; $i -ge 0; $i--) {
      if ($Handles[$i].Async.IsCompleted) {
        try { $Handles[$i].Ps.EndInvoke($Handles[$i].Async) } catch {}
        $Handles[$i].Ps.Dispose()
        $Handles.RemoveAt($i)
      }
    }
  }
} finally {
  $Tcp.Stop()
  $Pool.Close()
  $Pool.Dispose()
}
