"""Convert the GGG PoE2 passive tree export (data.json) into a Path of Building (PoE2) tree.lua.

Usage:
  python convert_to_pob.py <export_dir> <pob_template_tree.json> <out_dir>

  export_dir              folder containing data.json from poe2-skilltree-export
  pob_template_tree.json  TreeData/<latest>/tree.json of the installed PoB (assets, constants, sprite coords are reused)
  out_dir                 where tree.lua is written

New node icons / ascendancy art that PoB's template sprite sheets do not contain simply render blank;
everything else (positions, connections, stats, classes, ascendancies) comes from the export.
"""
import json
import math
import os
import re
import sys

RADII = None  # filled from template constants


def strip(s):
    s = re.sub(r'<[^>]*>\{([^}]*)\}', r'\1', s)
    s = re.sub(r'\[([^\]|]+)\|([^\]]+)\]', r'\2', s)
    return re.sub(r'\[([^\]]+)\]', r'\1', s)


def dds(icon):
    return re.sub(r'\.png$', '.dds', icon or '')


def nopng(p):
    return re.sub(r'\.png$', '', p or '')


# ---------------- Lua serialisation ----------------
IDENT = re.compile(r'^[A-Za-z_][A-Za-z0-9_]*$')
LUA_KEYWORDS = {'and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'if', 'in', 'local',
                'nil', 'not', 'or', 'repeat', 'return', 'then', 'true', 'until', 'while', 'goto'}


def lua_str(s):
    return '"' + s.replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n').replace('\r', '') + '"'


def lua_key(k):
    if isinstance(k, int):
        return '[%d]' % k
    if IDENT.match(k) and k not in LUA_KEYWORDS:
        return k
    return '[' + lua_str(k) + ']'


def lua(v, ind=1, out=None):
    top = out is None
    out = [] if top else out
    pad = '\t' * ind
    if isinstance(v, bool):
        out.append('true' if v else 'false')
    elif isinstance(v, int):
        out.append(str(v))
    elif isinstance(v, float):
        out.append(repr(int(v)) if v.is_integer() else repr(v))
    elif isinstance(v, str):
        out.append(lua_str(v))
    elif v is None:
        out.append('nil')
    elif isinstance(v, (list, dict)):
        items = list(enumerate(v, 1)) if isinstance(v, list) else list(v.items())
        items = [(k, x) for k, x in items if x is not None]
        if not items:
            out.append('{}')
        else:
            out.append('{\n')
            for i, (k, x) in enumerate(items):
                out.append(pad + lua_key(k) + '=')
                lua(x, ind + 1, out)
                out.append(',\n' if i < len(items) - 1 else '\n')
            out.append('\t' * (ind - 1) + '}')
    else:
        raise TypeError(type(v))
    return ''.join(out) if top else None


# ---------------- conversion ----------------
def signed_orbit(a, b, conn):
    """PoB stores arcs as +-index into orbitRadii; sign says which side of the chord the centre lies."""
    cx, cy = conn['orbitX'], conn['orbitY']
    r = math.hypot(a['x'] - cx, a['y'] - cy)
    idx = min(range(1, len(RADII)), key=lambda i: abs(RADII[i] - r))
    dx, dy = b['x'] - a['x'], b['y'] - a['y']
    mx, my = a['x'] + dx / 2, a['y'] + dy / 2
    side = (cx - mx) * dy + (cy - my) * (-dx)
    return idx if side > 0 else -idx


def convert(export_dir, template_path):
    global RADII
    d = json.load(open(os.path.join(export_dir, 'data.json'), encoding='utf-8'))
    t = json.load(open(template_path, encoding='utf-8'))
    RADII = t['constants']['orbitRadii']
    dds_keys = set(k for f in t['ddsCoords'].values() for k in f)
    tnodes = t['nodes']
    gn = d['nodes']

    # ---- ascendancy names ----
    asc_name, asc_class = {}, {}
    for ci, c in enumerate(d['classes']):
        for a in c['ascendancies']:
            asc_name[a['id']] = a['name']
            asc_class[a['id']] = ci
    for n in gn.values():
        aid = n.get('ascendancyId')
        if aid and aid not in asc_name:
            st = [m for m in gn.values() if m.get('isAscendancyStart') and m.get('ascendancyId') == aid]
            asc_name[aid] = (st[0]['name'] if st and st[0]['name'] else None) or aid
            base = re.sub(r'\d+\w*$', '', aid)
            asc_class[aid] = next((i for i, c in enumerate(d['classes']) if c['name'] == base), None)
    for aid in asc_name:
        if not asc_name[aid]:
            st = [m for m in gn.values() if m.get('isAscendancyStart') and m.get('ascendancyId') == aid]
            asc_name[aid] = (st[0]['name'] if st and st[0]['name'] else None) or aid
    # names must be unique across classes for PoB's ascendNameMap
    seen = {}
    for aid, nm in list(asc_name.items()):
        if nm in seen and seen[nm] != aid:
            asc_name[aid] = '%s (%s)' % (nm, aid)
        seen[asc_name[aid]] = aid

    def overlay(name, notable):
        size = 'Large' if notable else 'Small'
        keys = {'alloc': f'{name}Frame{size}Allocated', 'path': f'{name}Frame{size}CanAllocate', 'unalloc': f'{name}Frame{size}Normal'}
        return keys if all(v in dds_keys for v in keys.values()) else None

    # oracle-style "planned" overlays, taken from the template where available
    planned = {}
    for tn in tnodes.values():
        if tn.get('unlockConstraint') and tn.get('nodeOverlay'):
            planned['notable' if tn.get('isNotable') else 'normal'] = tn['nodeOverlay']

    # variant ascendancies with no nodes of their own (Abyssal Lich -> Lich)
    variants = {}
    asc_with_nodes = set(n.get('ascendancyId') for n in gn.values() if n.get('ascendancyId'))
    for c in d['classes']:
        for a in c['ascendancies']:
            if a['id'] not in asc_with_nodes:
                base = next((b for b in asc_with_nodes if a['id'].startswith(b) and b != a['id']), None)
                if base:
                    variants[a['id']] = (base, a.get('overridePairs') or {})

    so = d['skillOverrides']

    def opt(sk, extra=None):
        o = so[str(sk)]
        r = {'icon': dds(o.get('icon')), 'id': o['skill'], 'name': strip(o['name']), 'stats': [strip(s) for s in o.get('stats', [])]}
        if extra:
            r.update(extra)
        return r

    nodes = {}
    for nid, n in gn.items():
        if nid == 'root':
            continue
        sk = n['skill']
        p = {
            'skill': sk, 'stringId': n['id'], 'name': strip(n['name']), 'icon': dds(n.get('icon')),
            'stats': [strip(s) for s in n.get('stats', [])],
            'group': int(n['group']), 'orbit': n['orbit'], 'orbitIndex': n['orbitIndex'], 'connections': [],
        }
        for k in ('isNotable', 'isKeystone', 'isJewelSocket', 'isAscendancyStart', 'isMultipleChoice',
                  'isMultipleChoiceOption', 'recipe', 'isBlighted', 'grantedStrength', 'grantedDexterity',
                  'grantedIntelligence', 'grantedPassivePoints', 'weaponPassivePointsGranted', 'passivePointsGranted',
                  'keystonesInRadius', 'isMultipleChoiceVariant'):
            if k in n:
                p[k] = n[k]
        if 'multipleChoiceParent' in n:
            p['multipleChoiceParent'] = int(n['multipleChoiceParent'])
        if n.get('flavourText'):
            ft = n['flavourText']
            p['flavourText'] = ' '.join(ft) if isinstance(ft, list) else ft
        if n.get('isFree'):
            p['isFreeAllocate'] = True
        if n.get('isMastery'):
            p['isOnlyImage'] = True
        if n.get('activeEffectImage'):
            p['activeEffectImage'] = nopng(n['activeEffectImage'])
        if n.get('classStartIndex'):
            p['classesStart'] = [d['classes'][i]['name'] for i in n['classStartIndex']]
        aid = n.get('ascendancyId')
        if aid:
            p['ascendancyName'] = asc_name[aid]
            ov = overlay(asc_name[aid], n.get('isNotable') or n.get('isMultipleChoice'))
            if ov:
                p['nodeOverlay'] = ov
        uc = n.get('unlockConstraint')
        if uc:
            u = {'nodes': [int(x) for x in uc.get('nodes', [])]}
            if uc.get('ascendancy'):
                u['ascendancy'] = asc_name.get(uc['ascendancy'], uc['ascendancy'])
            p['unlockConstraint'] = u
            p['connectionArt'] = 'CharacterPlanned'
            tn = tnodes.get(nid)
            if tn and tn.get('nodeOverlay'):
                p['nodeOverlay'] = tn['nodeOverlay']
            elif not p.get('isOnlyImage') and planned:
                p['nodeOverlay'] = planned.get('notable' if n.get('isNotable') else 'normal')
        if n.get('variantEffects'):
            p['stats'] = p['stats'] + ['Variant: ' + ' / '.join(strip(s) for s in v.get('stats', [])) for v in n['variantEffects']]
        if n.get('isGenericAttribute'):
            p['isAttribute'] = True
            p['options'] = [opt(26297), opt(14927), opt(57022)]
        nodes[nid] = p

    # unlock constraints may reference nodes missing from the export (unreleased content)
    for nid in list(nodes):
        u = nodes[nid].get('unlockConstraint')
        if u and u['nodes']:
            kept = [x for x in u['nodes'] if str(x) in nodes]
            if not kept:
                del nodes[nid]
            else:
                u['nodes'] = kept

    # class-specific node swaps
    for c in d['classes']:
        ov = c.get('overridePairs') or {}
        if isinstance(ov, dict):
            for nid, sk in ov.items():
                if nid in nodes and str(sk) in so:
                    nodes[nid]['isSwitchable'] = True
                    nodes[nid].setdefault('options', {})[c['name']] = opt(sk)
    # variant ascendancies
    for vid, (base, pairs) in variants.items():
        vname = asc_name[vid]
        for nid, p in nodes.items():
            if gn[nid].get('ascendancyId') != base:
                continue
            o = {'ascendancyName': vname}
            ovl = overlay(vname, p.get('isNotable'))
            if ovl:
                o['nodeOverlay'] = ovl
            if isinstance(pairs, dict) and nid in pairs and str(pairs[nid]) in so:
                o.update(opt(pairs[nid]))
            p['isSwitchable'] = True
            p.setdefault('options', {})[vname] = o

    # connections
    done = set()
    for nid, n in gn.items():
        if nid not in nodes:
            continue
        arcs = {c['to']: c for c in n.get('connections', [])}
        for o in n['out']:
            if o == nid or o not in nodes:
                continue
            key = tuple(sorted((nid, o)))
            if key in done:
                continue
            done.add(key)
            a, b = nid, o
            # PoB keeps multiple-choice links on the parent
            if gn[a].get('isMultipleChoiceOption') and not gn[b].get('isMultipleChoiceOption'):
                a, b = b, a
            conn = arcs.get(o) or next((c for c in gn[o].get('connections', []) if c['to'] == nid), None)
            orbit = 0
            if conn and conn.get('orbit') and 'x' in gn[a] and 'x' in gn[b]:
                orbit = signed_orbit(gn[a], gn[b], conn)
            nodes[a]['connections'].append({'id': int(b), 'orbit': orbit})

    # groups
    groups = {}
    for gid, g in d['groups'].items():
        groups[int(gid)] = {'x': g['x'], 'y': g['y'], 'orbits': g['orbits'], 'nodes': [int(x) for x in g['nodes'] if x in nodes]}

    # ---- extra art from the export's own sprite sheets (used where PoB's template has none) ----
    sprites = {}       # png name -> {assetName: {x,y,w,h}}
    pngs = {}          # png name -> source webp
    adir = os.path.join(export_dir, 'assets')

    def sheet(webp):
        return json.load(open(os.path.join(adir, webp + '.json'), encoding='utf-8'))['frames']

    if os.path.isdir(adir):
        best = {}
        for key, f in sheet('skills').items():
            path = dds(key.split(':', 1)[1])
            if path not in dds_keys and (path not in best or f['frame']['w'] > best[path]['w']):
                best[path] = f['frame']
        used = set(p['icon'] for p in nodes.values())
        for p in nodes.values():
            opts = p.get('options') or {}
            for o in (opts.values() if isinstance(opts, dict) else opts):
                used.add(o.get('icon'))
        sp = {k: v for k, v in best.items() if k in used}
        if sp:
            sprites['skills-export.png'] = sp; pngs['skills-export.png'] = 'skills.webp'
        me = {}
        for key, f in sheet('mastery-effect-active').items():
            name = nopng(key.split(':', 1)[1])
            if name not in dds_keys:
                me[name] = f['frame']
        if me:
            sprites['mastery-export.png'] = me; pngs['mastery-export.png'] = 'mastery-effect-active.webp'

    def class_art(cname, idx, asset):
        """Register Classes<name> from background-<class>.webp frame Class<idx>; returns True if available."""
        fn = 'background-%s' % cname.lower()
        if not os.path.exists(os.path.join(adir, fn + '.json')):
            return False
        fr = next((f['frame'] for k, f in sheet(fn).items() if k.endswith(':Class%d' % idx)), None)
        if not fr:
            return False
        png = fn + '.png'
        sprites.setdefault(png, {})[asset] = fr
        pngs[png] = fn + '.webp'
        return True

    # classes
    bbox = {}
    for n in gn.values():
        aid = n.get('ascendancyId')
        if aid and 'x' in n:
            b = bbox.setdefault(aid, [1e9, 1e9, -1e9, -1e9])
            b[0] = min(b[0], n['x']); b[1] = min(b[1], n['y']); b[2] = max(b[2], n['x']); b[3] = max(b[3], n['y'])
    started = set(cn for n in gn.values() for i in n.get('classStartIndex', []) for cn in [d['classes'][i]['name']])
    classes = []
    for ci, c in enumerate(d['classes']):
        if c['name'] not in started:
            continue
        cimg = 'Classes' + c['name']
        if cimg not in dds_keys and not class_art(c['name'], 0, cimg):
            cimg = 'ClassesWitch'
        entry = {
            'name': c['name'], 'integerId': ci, 'base_str': c['base_str'], 'base_dex': c['base_dex'], 'base_int': c['base_int'],
            'background': {'image': cimg, 'section': 'AscendancyBackground', 'width': 1500, 'height': 1500, 'x': 0, 'y': 0,
                           'active': {'width': 2000, 'height': 2000}, 'bg': {'width': 2000, 'height': 2000}},
            'ascendancies': [],
        }
        ids = [a['id'] for a in c['ascendancies']] + sorted(a for a, k in asc_class.items() if k == ci and a not in [x['id'] for x in c['ascendancies']])
        for aid in ids:
            if aid not in asc_with_nodes and aid not in variants:
                continue
            base = variants[aid][0] if aid in variants else aid
            b = bbox[base]
            img = 'Classes' + asc_name[aid]
            listed = [x['id'] for x in c['ascendancies']]
            if img not in dds_keys and not (aid in listed and class_art(c['name'], listed.index(aid) + 1, img)):
                img = cimg
            a = {'id': asc_name[aid], 'internalId': aid, 'name': asc_name[aid],
                 'background': {'image': img, 'section': 'AscendancyBackground', 'width': 1500, 'height': 1500,
                                'x': (b[0] + b[2]) / 2, 'y': (b[1] + b[3]) / 2}}
            if aid in variants:
                a['replace'] = asc_name[base]
                for other in entry['ascendancies']:
                    if other['internalId'] == base:
                        other['replaceBy'] = asc_name[aid]
            entry['ascendancies'].append(a)
        classes.append(entry)

    tree = {
        'tree': d['tree'],
        'classes': classes,
        'groups': groups,
        'nodes': {int(k): v for k, v in nodes.items()},
        'jewelSlots': d['jewelSlots'],
        'min_x': d['min_x'], 'min_y': d['min_y'], 'max_x': d['max_x'], 'max_y': d['max_y'],
        'constants': t['constants'],
        'assets': t['assets'],
        'connectionArt': t['connectionArt'],
        'nodeOverlay': t['nodeOverlay'],
        'ddsCoords': t['ddsCoords'],
    }
    for k in t:
        if k not in tree:
            tree[k] = t[k]
    # PoB's spriteCoords path omits the texture-layer argument, so register as ddsCoords [x, y, w, h, layer=1]
    for png, entries in sprites.items():
        tree['ddsCoords'] = dict(tree['ddsCoords'])
        tree['ddsCoords'][png] = {k: [f['x'], f['y'], f['w'], f['h'], 1] for k, f in entries.items()}
    return tree, pngs


def main():
    if len(sys.argv) != 4:
        print(__doc__)
        sys.exit(1)
    export_dir, template, out_dir = sys.argv[1:]
    tree, pngs = convert(export_dir, template)
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, 'tree.lua'), 'w', encoding='utf-8', newline='\n') as f:
        f.write('return ' + lua(tree) + '\n')
    if pngs:
        from PIL import Image  # pip install pillow
        for png, webp in pngs.items():
            Image.open(os.path.join(export_dir, 'assets', webp)).save(os.path.join(out_dir, png))
    n = tree['nodes']
    print('classes:', len(tree['classes']), 'ascendancies:', sum(len(c['ascendancies']) for c in tree['classes']),
          'nodes:', len(n), 'groups:', len(tree['groups']))
    icons = set(x['icon'] for x in n.values())
    known = set(k for f in tree['ddsCoords'].values() for k in f)
    print('icons still without art:', len(icons - known), 'of', len(icons), sorted(icons - known)[:8])
    print('extra sprite sheets:', pngs)


if __name__ == '__main__':
    main()
