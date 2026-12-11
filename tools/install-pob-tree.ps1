# Installs the converted tree into Path of Building (PoE2) as tree version 0_6.
# Run convert_to_pob.py first (see README). Re-running is safe.
param(
  [string]$Version = "0_6",
  [string]$Template = "0_5",
  [string]$PobDir = "$env:APPDATA\Path of Building Community (PoE2)",
  [string]$Staging = (Join-Path $PSScriptRoot "..\pob-tree-0_6")
)
$ErrorActionPreference = "Stop"

if (Get-Process -Name "Path of Building-PoE2" -ErrorAction SilentlyContinue) {
  Write-Warning "Path of Building is running - close it before installing, then start it again."
}
$tpl = Join-Path $PobDir "TreeData\$Template"
$dst = Join-Path $PobDir "TreeData\$Version"
if (-not (Test-Path (Join-Path $Staging "tree.lua"))) { throw "No tree.lua in $Staging - run convert_to_pob.py first." }

New-Item -ItemType Directory -Force $dst | Out-Null
# reuse the template version's art (sprite sheets, orbit images); the converted tree.lua references them
Get-ChildItem $tpl -File | Where-Object { $_.Name -notin @("tree.lua", "tree.json") } |
  ForEach-Object { Copy-Item $_.FullName (Join-Path $dst $_.Name) -Force }
Get-ChildItem $Staging -File | ForEach-Object { Copy-Item $_.FullName (Join-Path $dst $_.Name) -Force }
Write-Host "Tree files copied to $dst"

# register the version in GameVersions.lua (backup kept once)
$gv = Join-Path $PobDir "GameVersions.lua"
if (-not (Test-Path "$gv.bak")) { Copy-Item $gv "$gv.bak" }
$text = [IO.File]::ReadAllText($gv)
if ($text -notmatch [regex]::Escape("`"$Version`"")) {
  $num = $Version.Replace("_", ".")
  $text = $text -replace '(treeVersionList = \{[^}]*?)\s*\}', "`$1, `"$Version`" }"
  $entry = "`t[`"$Version`"] = {`n`t`tdisplay = `"$Version`",`n`t`tnum = $num,`n`t},`n"
  $text = $text -replace '(treeVersions = \{\r?\n)', "`$1$entry"
  [IO.File]::WriteAllText($gv, $text)
  Write-Host "Registered tree version $Version in GameVersions.lua (backup: GameVersions.lua.bak)"
} else {
  Write-Host "Tree version $Version already registered in GameVersions.lua"
}
# PoB has no unarmed-weapon data for classes it does not know yet (Duelist=3, Shadow=4, Templar=5)
$dl = Join-Path $PobDir "Modules\Data.lua"
$dtext = [IO.File]::ReadAllText($dl)
$added = @()
foreach ($pair in @(@(0, "Marauder", 6), @(3, "Duelist", 6), @(4, "Shadow", 5), @(5, "Templar", 6))) {
  $id = $pair[0]
  if ($dtext -notmatch "data\.unarmedWeaponData = \{[\s\S]*?\[$id\] = \{") {
    $line = "`t[$id] = { type = `"None`", AttackRate = 1.65, CritChance = data.characterConstants[`"unarmed_base_critical_strike_chance`"] / 100, PhysicalMin = 2, PhysicalMax = $($pair[2]) }, -- $($pair[1]) (added by install-pob-tree.ps1)`n"
    $dtext = $dtext -replace '(data\.unarmedWeaponData = \{\r?\n)', "`$1$line"
    $added += $pair[1]
  }
}
if ($added.Count) {
  if (-not (Test-Path "$dl.bak")) { Copy-Item $dl "$dl.bak" }
  [IO.File]::WriteAllText($dl, $dtext)
  Write-Host "Added unarmed weapon data for: $($added -join ', ') (backup: Modules\Data.lua.bak)"
}
Write-Host "Done. Start Path of Building; new builds use $Version, existing builds can switch via the tree version dropdown."
