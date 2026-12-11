# PoE2 passive skill tree planner

A small, poeplanner-style planner for the Path of Exile 2 passive tree, built straight from GGG's
official tree export (`tree/data.json` + `tree/assets/`).

**Open it:** https://kalllak17.github.io/poe2_1_0_passive_skill_tree/

## Features
- All classes and ascendancies in the export (incl. Abyssal Lich and new/unnamed ones); the ascendancy shows in the centre circle.
- Click to allocate the shortest path; click an allocated node to remove it and everything depending on it
  (hover preview: blue = added, violet = removed).
- Weapon set 1 / 2 allocation with separate point counters (tree 123, weapon sets 24 each, ascendancy 8).
- Attribute nodes take the selected Str/Dex/Int; right-click an allocated one to cycle.
- Oracle's hidden nodes appear once *The Unseen Path* is allocated.
- Node search, summed stats and attributes (tree / + weapon set 1 / + weapon set 2).
- The build lives in the URL — copy the address bar to share a build.
- "Copy PoB code" produces a Path of Building import code for tree version `0_6` (see below).

## Run locally
The page must be served over http (opening `index.html` directly won't load the data):
```powershell
python -m http.server 8765
```
then open http://localhost:8765/.

## Path of Building (PoE2)
`tools/` converts this tree into a PoB tree version `0_6` so PoB can use it before it ships its own:
```powershell
python tools\convert_to_pob.py tree "$env:APPDATA\Path of Building Community (PoE2)\TreeData\0_5\tree.json" pob-tree-0_6
powershell -ExecutionPolicy Bypass -File tools\install-pob-tree.ps1 -Staging pob-tree-0_6
```
Close PoB first. The installer copies the tree into `TreeData\0_6`, registers it in `GameVersions.lua` and adds
unarmed-weapon stubs for Duelist/Shadow/Templar to `Modules\Data.lua` (backups `*.bak`).
A PoB update overwrites those two files — re-run the installer afterwards. Needs Python + Pillow.

## Updating the tree
Replace `tree/data.json` and `tree/assets/` with a newer export.

Tree data and art © Grinding Gear Games, from their public passive tree export (see `tree/EXPORT_README.md`).
This is a fan project, not affiliated with GGG.
