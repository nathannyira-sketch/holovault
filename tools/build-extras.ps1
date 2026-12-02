# Builds data/extras.json : Pokemon cards (mostly promos) missing from TCGdex, plus images for
# cards that have none. Source : TCGCSV (daily mirror of the TCGplayer catalogue).
# The browser cannot call TCGCSV directly (no CORS), hence this static file.
# Run :  powershell -ExecutionPolicy Bypass -File tools/build-extras.ps1
# -Simulate me06 -OutFile x.json : pretends TCGdex does not know that set (to test a new release)
param([string]$OutFile, [string]$Simulate)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$headers = @{ 'User-Agent' = 'HoloVault/1.0' }
$dex = 'https://api.tcgdex.net/v2'
$csv = 'https://tcgcsv.com/tcgplayer/3'
if (-not $OutFile) { $OutFile = Join-Path (Split-Path $PSScriptRoot -Parent) 'data/extras.json' }

# set : TCGdex set id ; group : TCGplayer group ; stamps : also keep stamped prints (Staff, Pokemon Center...)
$sources = @(
  @{ set = 'mep';    group = 24451; add = $true;  stamps = $true }
  @{ set = 'svp';    group = 22872; add = $true;  stamps = $false }
  @{ set = 'swshp';  group = 2545;  add = $true;  stamps = $false }
  @{ set = 'smp';    group = 1861;  add = $false; stamps = $false }
)
# Classic collections : reprints that keep the number of the original card (33/181), with an anniversary stamp
$classics = @(
  @{ set = '30th-c';  group = 24837 }
  @{ set = 'cel25cc'; group = 2931 }
)
# Sets that do not exist at all in TCGdex
$newSets = @(
  @{ set = 'x-mcd26'; group = 24938; name = "McDonald's Collection 2026" }
)

function Get-Json($url, $h) {
  for ($i = 1; $i -le 3; $i++) {
    try { $r = Invoke-RestMethod $url -Headers $h -TimeoutSec 60; return $r } catch { if ($i -eq 3) { throw }; Start-Sleep 2 }
  }
}
function Get-Norm([string]$s) { ($s.Trim().ToUpper() -replace '/.*$', '') -replace '^0+(?=\w)', '' }
function Get-Key([string]$s) {
  $d = $s.Normalize([Text.NormalizationForm]::FormD) -replace '\p{M}', ''
  ($d.ToLower() -replace '[^a-z0-9]', '')
}
function Get-Field($p, $name) { ($p.extendedData | Where-Object { $_.name -eq $name } | Select-Object -First 1).value }

# Main sets released recently (or within a week) : completed automatically while TCGdex catches up
$recentDays = 180
$aheadDays = 7

# English name -> French name, learned from cards that exist in both languages
$enAll = Get-Json "$dex/en/cards" @{}
$frAll = Get-Json "$dex/fr/cards" @{}
$frById = @{}; foreach ($c in $frAll) { $frById[$c.id] = $c.name }
$votes = @{}
foreach ($c in $enAll) {
  $f = $frById[$c.id]; if (-not $f) { continue }
  $k = Get-Key $c.name
  if (-not $votes[$k]) { $votes[$k] = @{} }
  $votes[$k][$f] = 1 + [int]$votes[$k][$f]
}
function Get-French([string]$en) {
  $v = $votes[(Get-Key $en)]
  if (-not $v) {
    # new "ex" cards : built from the French species name
    if ($en -match '^Mega (.+?)( [XYZ])? ex$') { $x = $Matches[2]; $b = Get-French $Matches[1]; if ($b) { return "M$([char]0xE9)ga-$b$x-ex" } }
    elseif ($en -match '^(.+) ex$') { $b = Get-French $Matches[1]; if ($b) { return "$b-ex" } }
    return $null
  }
  ($v.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 1).Key
}

# "Kyogre - 117 (Pokemon Center Exclusive)" -> name "Kyogre", label "Pokemon Center Exclusive"
function Split-Name([string]$full, [string]$number) {
  $labels = @([regex]::Matches($full, '[\(\[]([^\)\]]+)[\)\]]') | ForEach-Object { $_.Groups[1].Value } | Where-Object { (Get-Norm $_) -ne (Get-Norm $number) })
  $base = ($full -replace '\s*[\(\[][^\)\]]+[\)\]]', '') -replace '\s+-\s+\S*\d\S*\s*$', ''
  @{ name = $base.Trim(); label = ($labels -join ', ') }
}
function Get-Products($group) {
  $products = (Get-Json "$csv/$group/products" $headers).results
  $prices = (Get-Json "$csv/$group/prices" $headers).results
  $byId = @{}
  foreach ($p in $prices) {
    if (-not $byId[$p.productId]) { $byId[$p.productId] = [ordered]@{} }
    $key = switch -Regex ($p.subTypeName) { '^Reverse' { 'reverseHolofoil'; break } 'Holofoil$' { 'holofoil'; break } default { 'normal' } }
    $byId[$p.productId][$key] = [ordered]@{ marketPrice = $p.marketPrice; lowPrice = $p.lowPrice; midPrice = $p.midPrice; highPrice = $p.highPrice }
  }
  foreach ($p in $products) {
    $n = Get-Field $p 'Number'
    if (-not $n) { continue } # sealed products have no card number
    $s = Split-Name $p.name $n
    [pscustomobject]@{ id = $p.productId; number = ($n -replace '/.*$', '').Trim(); total = $(if ($n -match '/\s*0*(\d+)\s*$') { [int]$Matches[1] } else { 0 }); name = $s.name; label = $s.label; rarity = (Get-Field $p 'Rarity'); prices = $byId[$p.productId]; images = $p.imageCount }
  }
}
function New-Card($p, $set) {
  $c = [ordered]@{ id = "tcgp-$($p.id)"; set = $set; number = $p.number; en = $p.name }
  $fr = Get-French $p.name
  if ($fr) { $c.fr = $fr }
  if ($p.label) { $c.label = $p.label }
  $c.rarity = $p.rarity
  if ($p.prices) { $c.prices = $p.prices }
  $c
}

$cards = New-Object System.Collections.ArrayList
$images = [ordered]@{}
$sets = New-Object System.Collections.ArrayList

# Ids already published must stay available : people may own them, even once TCGdex has the card
$keep = @{}
if (Test-Path $outFile) {
  $old = [IO.File]::ReadAllText($outFile, [Text.Encoding]::UTF8) | ConvertFrom-Json
  foreach ($c in $old.cards) { $keep[$c.id] = $c }
}

foreach ($src in $sources) {
  $en = Get-Json "$dex/en/sets/$($src.set)" @{}
  $fr = Get-Json "$dex/fr/sets/$($src.set)" @{}
  $known = @{}
  foreach ($c in @($en.cards) + @($fr.cards)) { $known[(Get-Norm $c.localId)] = $true }
  $products = @(Get-Products $src.group)
  $added = 0
  if ($src.add) {
    foreach ($p in $products) {
      $missing = -not $known[(Get-Norm $p.number)]
      $stamped = $src.stamps -and $p.label -match 'Staff|Pokemon Center|Stamp|Prerelease|Exclusive'
      if ($missing -or $stamped -or $keep["tcgp-$($p.id)"]) { [void]$cards.Add((New-Card $p $src.set)); $added++ }
    }
  }
  # images : number AND name must both match
  $hasImg = @{}; foreach ($c in @($en.cards) + @($fr.cards)) { if ($c.image) { $hasImg[$c.id] = $true } }
  $img = 0
  foreach ($c in $en.cards) {
    if ($hasImg[$c.id]) { continue }
    $m = @($products | Where-Object { (Get-Norm $_.number) -eq (Get-Norm $c.localId) -and (Get-Key $_.name) -eq (Get-Key $c.name) -and $_.images -gt 0 } | Sort-Object { $_.label.Length })
    if ($m.Count) { $images[$c.id] = $m[0].id; $img++ }
  }
  Write-Host ("{0,-8} products={1} added={2} images={3}" -f $src.set, $products.Count, $added, $img)
}
foreach ($src in $newSets) {
  $products = @(Get-Products $src.group)
  foreach ($p in $products) { [void]$cards.Add((New-Card $p $src.set)) }
  [void]$sets.Add([ordered]@{ id = $src.set; name = $src.name })
  Write-Host ("{0,-8} products={1}" -f $src.set, $products.Count)
}
# ---------- classic collections : images, printed number and original card ----------
$classic = [ordered]@{}
$allSets = @(Get-Json "$dex/en/sets" @{})
$setCards = @{}
function Get-NameKey([string]$s) { Get-Key (($s -replace [char]0x2606, ' star') -replace '\s+(LV\.?X|Prime|LEGEND)$', '') }
foreach ($src in $classics) {
  $en = Get-Json "$dex/en/sets/$($src.set)" @{}
  $left = New-Object System.Collections.ArrayList
  foreach ($p in @(Get-Products $src.group)) { [void]$left.Add($p) }
  $pairs = @()
  foreach ($c in @($en.cards)) {
    $k = Get-NameKey $c.name
    $m = @($left | Where-Object { (Get-NameKey $_.name) -eq $k })
    if (-not $m.Count) { $m = @($left | Where-Object { $a = Get-NameKey $_.name; $a.StartsWith($k) -or $k.StartsWith($a) }) }
    # Darkrai & Cresselia LEGEND : top then bottom half, in the order of the printed numbers
    $p = $m | Sort-Object { [int]((Get-Norm $_.number) -replace '\D', '') } | Select-Object -First 1
    if ($p) { $left.Remove($p); $pairs += , @($c, $p) } else { Write-Host "classic  no match : $($c.id) $($c.name)" }
  }
  foreach ($pair in $pairs) {
    $c = $pair[0]; $p = $pair[1]
    $images[$c.id] = $p.id
    $info = [ordered]@{ printed = "$($p.number)/$($p.total)" }
    # original card : same printed number in a set of that size, with a name that matches
    foreach ($s in @($allSets | Where-Object { $_.cardCount.official -eq $p.total -and $_.id -ne $src.set })) {
      if (-not $setCards.ContainsKey($s.id)) { $setCards[$s.id] = @((Get-Json "$dex/en/sets/$($s.id)" @{}).cards) }
      $o = $setCards[$s.id] | Where-Object { (Get-Norm $_.localId) -eq (Get-Norm $p.number) -and ((Get-NameKey $_.name).StartsWith((Get-NameKey $c.name).Substring(0, [Math]::Min(4, (Get-NameKey $c.name).Length)))) } | Select-Object -First 1
      if ($o) { $info.original = $o.id; break }
    }
    $classic[$c.id] = $info
  }
  Write-Host ("classic  {0} : {1}/{2} matched, {3} originals" -f $src.set, $pairs.Count, @($en.cards).Count, @($pairs | Where-Object { $classic[$_[0].id].original }).Count)
}

# ---------- new main sets ----------
$dexSets = @(Get-Json "$dex/en/sets" @{} | Where-Object { $_.id -ne $Simulate })
$dexByName = @{}; foreach ($s in $dexSets) { $dexByName[(Get-Key $s.name)] = $s.id }
$configured = @($sources + $newSets | ForEach-Object { $_.group })
$now = (Get-Date).ToUniversalTime()
foreach ($g in (Get-Json "$csv/groups" $headers).results) {
  # "ME06: Delta Reign" ; undated groups carry today's date, the prefix test removes them
  if ($g.name -notmatch '^[A-Z]{2,5}\d{0,2}:\s*(.+)$') { continue }
  $setName = $Matches[1].Trim()
  if ($setName -match 'Promo' -or $configured -contains $g.groupId) { continue }
  $date = ([datetime]$g.publishedOn)
  if ($date -lt $now.AddDays(-$recentDays) -or $date -gt $now.AddDays($aheadDays)) { continue }
  $products = @(Get-Products $g.groupId)
  if ($products.Count -lt 40) { continue }
  # "084/103" : almost every card must share the same total, otherwise numbering is not comparable
  $top = $products | Where-Object { $_.total } | Group-Object total | Sort-Object Count -Descending | Select-Object -First 1
  if (-not $top -or $top.Count -lt 0.8 * $products.Count) { Write-Host "skip     $($g.name) (numbering)"; continue }
  $total = [int]$top.Name
  $dexId = $dexByName[(Get-Key $setName)]
  if (-not $dexId) {
    # same set under a slightly different name ? same total and mostly the same cards
    $sample = @($products | Select-Object -First 40)
    foreach ($s in @($dexSets | Where-Object { $_.cardCount.official -eq $total })) {
      $names = @{}; foreach ($c in (Get-Json "$dex/en/sets/$($s.id)" @{}).cards) { $names["$(Get-Norm $c.localId)|$(Get-Key $c.name)"] = $true }
      $hits = @($sample | Where-Object { $names["$(Get-Norm $_.number)|$(Get-Key $_.name)"] }).Count
      if ($hits -ge 0.6 * $sample.Count) { $dexId = $s.id; $dexByName[(Get-Key $setName)] = $s.id; break }
    }
  }
  $known = @{}
  if ($dexId) { foreach ($c in (Get-Json "$dex/en/sets/$dexId" @{}).cards) { $known[(Get-Norm $c.localId)] = $true } }
  $setId = if ($dexId) { $dexId } else { "x-$($g.groupId)" }
  # one product per number : the plainest one (patterns and stamps have a longer label)
  $main = @($products | Where-Object { $_.total -eq $total } | Group-Object { Get-Norm $_.number } | ForEach-Object { $_.Group | Sort-Object { $_.label.Length }, id | Select-Object -First 1 })
  $added = 0
  foreach ($p in $main) {
    if (-not $known[(Get-Norm $p.number)]) {
      $c = New-Card $p $setId; $c.group = $g.groupId; [void]$cards.Add($c); $added++
    }
  }
  if (-not $dexId) { [void]$sets.Add([ordered]@{ id = $setId; name = $setName; total = $total; date = $date.ToString('yyyy-MM-dd'); main = $true }) }
  Write-Host ("{0,-8} {1} : products={2} added={3} tcgdex={4}" -f 'new-set', $g.name, $products.Count, $added, $(if ($dexId) { $dexId } else { 'ABSENT' }))
}

$done = @{}; foreach ($c in $cards) { $done[$c.id] = $true }
foreach ($id in $keep.Keys) {
  if ($done[$id]) { continue }
  $c = $keep[$id]
  # the provisional set now exists in TCGdex : attach the card to the official set
  if ($c.set -like 'x-*' -and $c.group) {
    $g = (Get-Json "$csv/groups" $headers).results | Where-Object { $_.groupId -eq $c.group } | Select-Object -First 1
    if ($g -and $g.name -match '^[A-Z]{2,5}\d{0,2}:\s*(.+)$') { $o = $dexByName[(Get-Key $Matches[1].Trim())]; if ($o) { $c.set = $o } }
  }
  [void]$cards.Add($c)
}

# "official" : id of the same card in TCGdex, once it exists. The app then switches owned cards to it.
$setCache = @{}
$stampRx = 'Staff|Pokemon Center|Stamp|Prerelease|Exclusive|World Championships'
$official = 0
foreach ($c in $cards) {
  if ($c.set -like 'x-*' -or ($c.label -and $c.label -match $stampRx)) { continue }
  if (-not $setCache.ContainsKey($c.set)) { $setCache[$c.set] = if ($c.set -eq $Simulate) { $null } else { Get-Json "$dex/en/sets/$($c.set)" @{} } }
  $num = Get-Norm $c.number; $key = Get-Key $c.en
  # cards of an auto-detected set ("group") share its numbering : the number is enough
  $m = @($setCache[$c.set].cards | Where-Object { (Get-Norm $_.localId) -eq $num -and ($c.group -or (Get-Key $_.name) -eq $key) })
  if ($m.Count) {
    if ($c -is [Collections.IDictionary]) { $c['official'] = $m[0].id } else { $c | Add-Member -NotePropertyName official -NotePropertyValue $m[0].id -Force }
    $official++
  }
}
Write-Host "official links : $official"

$sorted = @($cards | Sort-Object { $_.set }, { (Get-Norm $_.number).PadLeft(8, '0') }, { $_.id })
$data = [ordered]@{ updated = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); sets = @($sets); cards = $sorted; images = $images; classic = $classic }
New-Item -ItemType Directory -Force (Split-Path $outFile) | Out-Null
[IO.File]::WriteAllText($outFile, ($data | ConvertTo-Json -Depth 8 -Compress), (New-Object Text.UTF8Encoding $false))
Write-Host "OK : $($cards.Count) cards, $($images.Count) images, $((Get-Item $outFile).Length) bytes"
