# Builds data/extras.json : Pokemon cards (mostly promos) missing from TCGdex, plus images for
# cards that have none. Source : TCGCSV (daily mirror of the TCGplayer catalogue).
# The browser cannot call TCGCSV directly (no CORS), hence this static file.
# Run :  powershell -ExecutionPolicy Bypass -File tools/build-extras.ps1
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$headers = @{ 'User-Agent' = 'HoloVault/1.0' }
$dex = 'https://api.tcgdex.net/v2'
$csv = 'https://tcgcsv.com/tcgplayer/3'
$outFile = Join-Path (Split-Path $PSScriptRoot -Parent) 'data/extras.json'

# set : TCGdex set id ; group : TCGplayer group ; stamps : also keep stamped prints (Staff, Pokemon Center...)
$sources = @(
  @{ set = 'mep';    group = 24451; add = $true;  stamps = $true }
  @{ set = 'svp';    group = 22872; add = $true;  stamps = $false }
  @{ set = 'swshp';  group = 2545;  add = $true;  stamps = $false }
  @{ set = 'smp';    group = 1861;  add = $false; stamps = $false }
  @{ set = '30th-c'; group = 24837; add = $false; stamps = $false }
)
# Sets that do not exist at all in TCGdex
$newSets = @(
  @{ set = 'x-mcd26'; group = 24938; name = "McDonald's Collection 2026" }
)

function Get-Json($url, $h) {
  for ($i = 1; $i -le 3; $i++) {
    try { return Invoke-RestMethod $url -Headers $h -TimeoutSec 60 } catch { if ($i -eq 3) { throw }; Start-Sleep 2 }
  }
}
function Get-Norm([string]$s) { ($s.Trim().ToUpper() -replace '/.*$', '') -replace '^0+(?=\w)', '' }
function Get-Key([string]$s) {
  $d = $s.Normalize([Text.NormalizationForm]::FormD) -replace '\p{M}', ''
  ($d.ToLower() -replace '[^a-z0-9]', '')
}
function Get-Field($p, $name) { ($p.extendedData | Where-Object { $_.name -eq $name } | Select-Object -First 1).value }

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
  if (-not $v) { return $null }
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
    [pscustomobject]@{ id = $p.productId; number = ($n -replace '/.*$', '').Trim(); name = $s.name; label = $s.label; rarity = (Get-Field $p 'Rarity'); prices = $byId[$p.productId]; images = $p.imageCount }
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
$done = @{}; foreach ($c in $cards) { $done[$c.id] = $true }
foreach ($id in $keep.Keys) { if (-not $done[$id]) { [void]$cards.Add($keep[$id]) } }

$sorted = @($cards | Sort-Object { $_.set }, { (Get-Norm $_.number).PadLeft(8, '0') }, { $_.id })
$data = [ordered]@{ updated = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); sets = @($sets); cards = $sorted; images = $images }
New-Item -ItemType Directory -Force (Split-Path $outFile) | Out-Null
[IO.File]::WriteAllText($outFile, ($data | ConvertTo-Json -Depth 8 -Compress), (New-Object Text.UTF8Encoding $false))
Write-Host "OK : $($cards.Count) cards, $($images.Count) images, $((Get-Item $outFile).Length) bytes"
