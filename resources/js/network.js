// Rete locale, letta con uno script PowerShell senza installare nulla e senza amministratore: ping della /24 (due
// passate, più altre per i dispositivi già visti che tacciono), poi la tabella dei vicini di Windows per i MAC e il DNS del router per i nomi. Solo osservazione.

import { t } from './i18n.js';
import { PORTS, SERVICES } from './identify.js';

const backslashes = (path) => path.replace(/\//g, '\\');
let workPromise = null;

/** Cartella di lavoro, con lo script aggiornato. */
function workDir() {
  workPromise ??= (async () => {
    const dir = `${backslashes(await Neutralino.os.getPath('temp'))}\\laro`;
    await Neutralino.filesystem.createDirectory(dir).catch(() => {});
    await Neutralino.filesystem.writeFile(`${dir}\\laro.ps1`, SCRIPT);
    return dir;
  })();
  return workPromise;
}

/** Esegue lo script; i parametri passano da un file JSON, mai dalla riga di comando. */
async function runScript(request) {
  const dir = await workDir();
  const file = `${dir}\\request-${request.action}.json`;
  await Neutralino.filesystem.writeFile(file, JSON.stringify(request));
  const { stdOut, stdErr } = await Neutralino.os.execCommand(
    `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${dir}\\laro.ps1" -Request "${file}"`);
  let result;
  try {
    result = JSON.parse(stdOut.trim().split(/\r?\n/).pop());
  } catch {
    throw new Error(stdErr.trim() || t('badAnswer'));
  }
  if (result.error) throw new Error(t(result.code) || result.error);
  return result;
}

/**
 * Scansiona la rete. Con `expected` (MAC del router) una rete diversa non viene toccata: risponde solo { network }.
 * `known`: IP dei dispositivi già visti, su cui insistere se non rispondono subito.
 * { network: { id, name, prefix, gateway }, entries: [{ ip, mac, name, kind }] | null }
 */
export async function scanNetwork(expected, known = []) {
  const result = await runScript({ action: 'scan', expected: expected || '', known });
  return { network: result.network, entries: result.entries ?? null };
}

/**
 * Interroga un solo dispositivo, su richiesta: prova a collegarsi alle porte note e chiede come si presenta (mDNS e
 * UPnP). Nessun accesso e nessuna password. Risposte grezze per identify.js, con il MAC se ha risposto; null se la rete non è quella attesa.
 */
export async function identifyDevice(ip, expected) {
  const result = await runScript({ action: 'identify', ip, expected, ports: Object.keys(PORTS).map(Number), services: SERVICES });
  return result.open ? result : null;
}

/** Crea o toglie il collegamento nell'Esecuzione automatica dell'utente. */
export const setAutostart = (on, exe, dir, args) => runScript({ action: 'autostart', on, exe, dir, args });

/**
 * Notifica di Windows a nome di Laro. Non quella di Neutralino: passa dall'area di notifica, dice "ok" anche quando
 * Windows non la mostra e nelle prove non compariva. Errore se le notifiche di Laro sono spente.
 */
export const showToast = (title, text, icon) => runScript({ action: 'notify', title, text, icon });

export async function autostartEnabled() {
  const data = backslashes(await Neutralino.os.getPath('data'));
  return Neutralino.filesystem.getStats(`${data}\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\Laro.lnk`)
    .then(() => true, () => false);
}

// Solo ASCII: Windows PowerShell 5.1 legge uno script senza BOM nella code page ANSI. Risponde con una riga JSON,
// anch'essa ASCII (gli altri caratteri come \uXXXX).
export const SCRIPT = String.raw`
param([Parameter(Mandatory = $true)][string]$Request)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Write-Result($value) {
  $json = $value | ConvertTo-Json -Compress -Depth 5
  [regex]::Replace($json, '[^\x20-\x7e]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
}

function Invoke-PingAll([string[]]$ips) {
  $pings = @($ips | ForEach-Object { New-Object Net.NetworkInformation.Ping })
  $tasks = @(for ($i = 0; $i -lt $ips.Count; $i++) { $pings[$i].SendPingAsync($ips[$i], 1000) })
  try { [Threading.Tasks.Task]::WaitAll($tasks, 10000) | Out-Null } catch { }
  for ($i = 0; $i -lt $ips.Count; $i++) {
    if ($tasks[$i].Status -eq 'RanToCompletion' -and $tasks[$i].Result.Status -eq 'Success') { $ips[$i] }
    $pings[$i].Dispose()
  }
}

function New-MdnsQuery([string]$name) {
  $q = New-Object Collections.Generic.List[byte]
  $q.AddRange([byte[]](0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0))
  foreach ($l in $name.Split('.')) { $q.Add([byte]$l.Length); $q.AddRange([Text.Encoding]::ASCII.GetBytes($l)) }
  # PTR, answer sent back to this port only
  $q.AddRange([byte[]](0, 0, 12, 0x80, 1))
  , $q.ToArray()
}

function Get-Page([string]$url) {
  try {
    $page = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 3 -MaximumRedirection 0 -ErrorAction Stop
    $text = if ($page.Content -is [byte[]]) { [Text.Encoding]::UTF8.GetString($page.Content) } else { [string]$page.Content }
    $text.Substring(0, [Math]::Min($text.Length, 20000))
  } catch { }
}

try {
  $req = Get-Content -Raw -Encoding UTF8 -LiteralPath $Request | ConvertFrom-Json

  if ($req.action -eq 'autostart') {
    $lnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'Laro.lnk'
    if ($req.on) {
      $s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
      $s.TargetPath = $req.exe
      $s.Arguments = $req.args
      $s.WorkingDirectory = $req.dir
      $s.IconLocation = "$($req.exe),0"
      $s.Description = 'Laro'
      $s.Save()
    } elseif (Test-Path -LiteralPath $lnk) { Remove-Item -LiteralPath $lnk -Force }
    Write-Result @{ ok = $true }
    exit 0
  }

  if ($req.action -eq 'notify') {
    # the name shown by Windows comes from this per-user key: no Start menu shortcut needed
    $appId = 'it.leo.laro'
    $key = "HKCU:\Software\Classes\AppUserModelId\$appId"
    if (-not (Test-Path -LiteralPath $key)) { New-Item -Path $key -Force | Out-Null }
    New-ItemProperty -LiteralPath $key -Name DisplayName -Value 'Laro' -Force | Out-Null
    if ($req.icon) { New-ItemProperty -LiteralPath $key -Name IconUri -Value $req.icon -Force | Out-Null }
    [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
    [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime] | Out-Null
    $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
    $xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text/><text/></binding></visual></toast>')
    # device names come from the network: always text nodes, never markup
    $nodes = $xml.GetElementsByTagName('text')
    $nodes.Item(0).AppendChild($xml.CreateTextNode([string]$req.title)) | Out-Null
    $nodes.Item(1).AppendChild($xml.CreateTextNode([string]$req.text)) | Out-Null
    $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId)
    $notifier.Show((New-Object Windows.UI.Notifications.ToastNotification $xml))
    # known only after the first notification
    $setting = ''
    try { $setting = [string]$notifier.Setting } catch { }
    if ($setting -like 'Disabled*') { Write-Result @{ error = $setting; code = 'errToastOff' }; exit 0 }
    Write-Result @{ ok = $true }
    exit 0
  }

  # connected physical adapters with a gateway, Wi-Fi first
  $up = @(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' } |
    Sort-Object @{ Expression = { if ($_.NdisPhysicalMedium -eq 9) { 0 } else { 1 } } })
  $adapter = $null
  foreach ($a in $up) {
    $route = Get-NetRoute -InterfaceIndex $a.ifIndex -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Select-Object -First 1
    $addr = Get-NetIPAddress -InterfaceIndex $a.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($route -and $addr -and $route.NextHop -ne '0.0.0.0') { $adapter = $a; break }
  }
  if (-not $adapter) { Write-Result @{ error = 'not connected'; code = 'errNoNetwork' }; exit 0 }
  $gateway = $route.NextHop
  $own = $addr.IPAddress

  # the router MAC tells one network from another: nothing else is touched before this check
  Invoke-PingAll @($gateway) | Out-Null
  $router = Get-NetNeighbor -InterfaceIndex $adapter.ifIndex -IPAddress $gateway -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $router -or $router.LinkLayerAddress -notmatch '^([0-9A-F]{2}-){5}[0-9A-F]{2}$' -or $router.LinkLayerAddress -eq '00-00-00-00-00-00') {
    Write-Result @{ error = 'router not found'; code = 'errNoRouter' }; exit 0
  }
  $base = $own.Substring(0, $own.LastIndexOf('.'))
  $label = (Get-NetConnectionProfile -InterfaceIndex $adapter.ifIndex -ErrorAction SilentlyContinue | Select-Object -First 1).Name
  $network = @{ id = $router.LinkLayerAddress; name = [string]$label; prefix = "$base.0/24"; gateway = $gateway }
  if ($req.expected -and $req.expected -ne $router.LinkLayerAddress) { Write-Result @{ network = $network }; exit 0 }

  if ($req.action -eq 'identify') {
    $ip = [string]$req.ip
    if ($ip -notmatch '^\d+\.\d+\.\d+\.\d+$' -or -not $ip.StartsWith("$base.")) { Write-Result @{ error = 'not on this network'; code = 'errNotHere' }; exit 0 }
    $clients = @{}
    $tasks = @{}
    foreach ($port in $req.ports) { $clients[$port] = New-Object Net.Sockets.TcpClient; $tasks[$port] = $clients[$port].ConnectAsync($ip, $port) }

    $replies = New-Object Collections.ArrayList
    $seen = @{}
    $udp = New-Object Net.Sockets.UdpClient (New-Object Net.IPEndPoint ([Net.IPAddress]::Parse($own), 0))
    # a closed UDP port must not break the next receive (SIO_UDP_CONNRESET)
    $udp.Client.IOControl(-1744830452, [byte[]](0, 0, 0, 0), $null) | Out-Null
    $crlf = [string][char]13 + [char]10
    $search = [Text.Encoding]::ASCII.GetBytes((@('M-SEARCH * HTTP/1.1', 'HOST: 239.255.255.250:1900', 'MAN: "ssdp:discover"', 'MX: 1', 'ST: ssdp:all', '', '') -join $crlf))
    foreach ($round in 1, 2) {
      foreach ($to in $ip, '239.255.255.250') { $udp.Send($search, $search.Length, $to, 1900) | Out-Null }
      foreach ($s in $req.services) {
        $q = New-MdnsQuery $s
        foreach ($to in $ip, '224.0.0.251') { $udp.Send($q, $q.Length, $to, 5353) | Out-Null }
      }
      $deadline = (Get-Date).AddSeconds(2)
      while ((Get-Date) -lt $deadline) {
        if (-not $udp.Available) { Start-Sleep -Milliseconds 30; continue }
        $from = New-Object Net.IPEndPoint ([Net.IPAddress]::Any, 0)
        try { $data = $udp.Receive([ref]$from) } catch { continue }
        # the multicast question reaches everybody: only this device matters
        if ($from.Address.ToString() -ne $ip -or $data.Length -gt 9000 -or $replies.Count -ge 100) { continue }
        $b64 = [Convert]::ToBase64String($data)
        if (-not $seen[$b64]) { $seen[$b64] = $true; $replies.Add(@{ port = $from.Port; data = $b64 }) | Out-Null }
      }
    }
    $udp.Close()

    $open = @($req.ports | Where-Object { $tasks[$_].Status -eq 'RanToCompletion' })
    $refused = @($req.ports | Where-Object {
      $tasks[$_].IsFaulted -and $tasks[$_].Exception.GetBaseException().SocketErrorCode -eq 'ConnectionRefused' }).Count
    foreach ($c in $clients.Values) { $c.Close() }

    # self descriptions, only from the device itself
    $pages = New-Object Collections.ArrayList
    $urls = @($replies | Where-Object { $_.port -ne 5353 } | ForEach-Object {
      if ([Text.Encoding]::ASCII.GetString([Convert]::FromBase64String($_.data)) -match '(?im)^LOCATION:\s*(http://\S+)') { $Matches[1] }
    } | Sort-Object -Unique | Where-Object { try { ([uri]$_).Host -eq $ip } catch { $false } } | Select-Object -First 3)
    foreach ($u in $urls) { $text = Get-Page $u; if ($text) { $pages.Add(@{ kind = 'upnp'; text = $text }) | Out-Null } }
    if ($open -contains 8008) {
      $text = Get-Page ("http://" + $ip + ":8008/setup/eureka_info?params=name")
      if ($text) { $pages.Add(@{ kind = 'cast'; text = $text }) | Out-Null }
    }
    # the MAC only if the device answered now, by any means
    $mac = ''
    if ($open.Count -or $refused -or $replies.Count -or (Invoke-PingAll @($ip))) {
      $mac = [string](Get-NetNeighbor -InterfaceIndex $adapter.ifIndex -IPAddress $ip -ErrorAction SilentlyContinue | Select-Object -First 1).LinkLayerAddress
    }
    Write-Result @{ network = $network; mac = $mac; open = $open; refused = $refused; replies = @($replies.ToArray()); pages = @($pages.ToArray()) }
    exit 0
  }

  $ips = @(1..254 | ForEach-Object { "$base.$_" } | Where-Object { $_ -ne $own })
  $alive = @{}
  Invoke-PingAll $ips | ForEach-Object { $alive[$_] = $true }
  Invoke-PingAll @($ips | Where-Object { -not $alive[$_] }) | ForEach-Object { $alive[$_] = $true }

  # a sleeping phone wakes its Wi-Fi only now and then: spaced retries, only for devices already seen
  foreach ($round in 1..4) {
    $silent = @($ips | Where-Object { $req.known -contains $_ -and -not $alive[$_] })
    if (-not $silent.Count) { break }
    Start-Sleep -Milliseconds 700
    Invoke-PingAll $silent | ForEach-Object { $alive[$_] = $true }
  }

  # who ignores the ping still answers ARP: only a fresh answer (Reachable) counts, an old entry (Stale) does not
  $entries = @(Get-NetNeighbor -InterfaceIndex $adapter.ifIndex -AddressFamily IPv4 | Where-Object {
    $_.IPAddress.StartsWith("$base.") -and $_.LinkLayerAddress -match '^([0-9A-F]{2}-){5}[0-9A-F]{2}$' -and
    $_.LinkLayerAddress -ne '00-00-00-00-00-00' -and $_.LinkLayerAddress -ne 'FF-FF-FF-FF-FF-FF' -and
    ($alive[$_.IPAddress] -or $_.State -eq 'Reachable')
  } | ForEach-Object {
    $name = ''
    try {
      $ptr = Resolve-DnsName -Name $_.IPAddress -Type PTR -Server $gateway -DnsOnly -QuickTimeout -ErrorAction Stop
      $name = [string]($ptr | Where-Object { $_.NameHost } | Select-Object -First 1).NameHost
    } catch { }
    @{ ip = $_.IPAddress; mac = $_.LinkLayerAddress; name = $name; kind = $(if ($_.IPAddress -eq $gateway) { 'router' } else { '' }) }
  })
  $entries += @{ ip = $own; mac = $adapter.MacAddress; name = $env:COMPUTERNAME; kind = 'self' }
  Write-Result @{ network = $network; entries = $entries }
} catch {
  Write-Result @{ error = $_.Exception.GetBaseException().Message; code = '' }
}
`;
