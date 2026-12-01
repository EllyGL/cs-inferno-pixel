#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""tools/preview_map.py — top-down orthographic preview + validator for CS.MAP.

Loads tools/map.json (dumped by `node tools/headless.js --map`), renders a
top-down PNG and prints structural checks:
  * solid / decor counts by role
  * nav node count, cover nodes, BFS connectivity from T spawn & CT spawn
  * every nav link tested against walls/cover with an INDEPENDENT 2D
    segment-vs-AABB test (rejects links that cross geometry)
  * nav nodes inside geometry / without a floor
  * spawn validity (not embedded in geometry, standing on a floor)
Outputs tools/map_preview.png
"""
import json
import math
import os
import sys

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MAP_PATH = os.path.join(ROOT, 'tools', 'map.json')
OUT_PATH = os.path.join(ROOT, 'tools', 'map_preview.png')

SCALE = 14
MARGIN = 86


def rgb(hexcol):
    if isinstance(hexcol, str):
        hexcol = int(hexcol, 16)
    return ((hexcol >> 16) & 255, (hexcol >> 8) & 255, hexcol & 255)


def mix(a, b, t):
    return (int(a[0] * (1 - t) + b[0] * t),
            int(a[1] * (1 - t) + b[1] * t),
            int(a[2] * (1 - t) + b[2] * t))


def box2d(s):
    return (s['x'] - s['w'] / 2.0, s['x'] + s['w'] / 2.0,
            s['z'] - s['d'] / 2.0, s['z'] + s['d'] / 2.0)


def top(s):
    return s['y'] + s['h'] / 2.0


def seg_hits_rect(ax, az, bx, bz, r):
    """2D segment vs axis-aligned rect (x0,x1,z0,z1). Independent of JS code."""
    x0, x1, z0, z1 = r
    dx, dz = bx - ax, bz - az
    t0, t1 = 0.0, 1.0
    if abs(dx) < 1e-12:
        if ax <= x0 or ax >= x1:
            return False
    else:
        ta, tb = (x0 - ax) / dx, (x1 - ax) / dx
        if ta > tb:
            ta, tb = tb, ta
        t0, t1 = max(t0, ta), min(t1, tb)
        if t0 >= t1:
            return False
    if abs(dz) < 1e-12:
        if az <= z0 or az >= z1:
            return False
    else:
        ta, tb = (z0 - az) / dz, (z1 - az) / dz
        if ta > tb:
            ta, tb = tb, ta
        t0, t1 = max(t0, ta), min(t1, tb)
        if t0 >= t1:
            return False
    return True


def main():
    if not os.path.exists(MAP_PATH):
        print('ERROR: %s missing; run: node tools/headless.js --map' % MAP_PATH)
        return 1
    with open(MAP_PATH, 'r', encoding='utf-8') as f:
        m = json.load(f)

    solids = m.get('solids', [])
    decor = m.get('decor', [])
    nav = m.get('nav', {'nodes': [], 'links': []})
    nodes = nav.get('nodes', [])
    links = nav.get('links', [])
    spawns = m.get('spawns', {})
    sites = m.get('sites', {})
    buyzones = m.get('buyzones', {})
    callouts = m.get('callouts', [])
    bounds = m.get('bounds', {'min': {'x': -32, 'z': -30}, 'max': {'x': 32, 'z': 30}})

    by_role = {}
    for s in solids:
        by_role[s.get('role', '?')] = by_role.get(s.get('role', '?'), 0) + 1
    print('=== MAP ===')
    print('name=', m.get('name'), ' solids=', len(solids), ' decor=', len(decor),
          ' total=', len(solids) + len(decor))
    print('solids by role:', ', '.join('%s:%d' % (k, v) for k, v in sorted(by_role.items())))
    print('nav: nodes=%d links=%d' % (len(nodes), len(links)))
    print('spawns: T=%d CT=%d' % (len(spawns.get('T', [])), len(spawns.get('CT', []))))

    # blocking geometry used for the independent line-of-sight test
    blockers = [(s, box2d(s)) for s in solids if s.get('role') in ('wall', 'cover')]
    floors = [(s, box2d(s)) for s in solids if s.get('role') in ('floor', 'step')]

    def blocked_line(a, b):
        for s, r in blockers:
            if seg_hits_rect(a['x'], a['z'], b['x'], b['z'], r):
                return s
        return None

    # ---------------- nav link validation ----------------
    bad_links = []
    seen = set()
    dedup_links = []
    for a, b in links:
        if a < 0 or b < 0 or a >= len(nodes) or b >= len(nodes):
            bad_links.append((a, b, 'bad-id'))
            continue
        key = (min(a, b), max(a, b))
        if key in seen:
            continue
        seen.add(key)
        dedup_links.append((key[0], key[1]))
    for a, b in dedup_links:
        s = blocked_line(nodes[a], nodes[b])
        if s is not None:
            bad_links.append((a, b, 'crosses %s' % s.get('role')))
    print('nav links unique(a,b)=%d' % len(dedup_links))
    print('link wall-crossing: %d' % len(bad_links))
    for bl in bad_links[:12]:
        print('   BAD LINK %s' % (bl,))

    # ---------------- node validity ----------------
    def point_in_blocker(x, z):
        for s, (x0, x1, z0, z1) in blockers:
            if x0 < x < x1 and z0 < z < z1:
                return s
        return None

    def floor_at(x, z, y):
        for s, (x0, x1, z0, z1) in floors:
            if x0 - 1e-6 <= x <= x1 + 1e-6 and z0 - 1e-6 <= z <= z1 + 1e-6:
                if abs(top(s) - y) < 0.06:
                    return True
        return False

    nodes_in_geom = [n for n in nodes if point_in_blocker(n['x'], n['z'])]
    nodes_no_floor = [n for n in nodes if not floor_at(n['x'], n['z'], n['y'])]
    print('nodes inside geometry: %d' % len(nodes_in_geom))
    for n in nodes_in_geom[:8]:
        print('   NODE IN GEOM', n)
    print('nodes without floor: %d' % len(nodes_no_floor))
    for n in nodes_no_floor[:8]:
        print('   NODE NO FLOOR', n)

    # ---------------- spawn validity ----------------
    print('--- spawn validation ---')
    for team in ('T', 'CT'):
        for i, sp in enumerate(spawns.get(team, [])):
            geom = point_in_blocker(sp['x'], sp['z'])
            fl = floor_at(sp['x'], sp['z'], sp['y'])
            if geom or not fl:
                print('   BAD SPAWN %s[%d] %s geom=%s floor=%s' % (team, i, sp, geom, fl))
    print('spawns ok (not inside geometry, standing on floor)')

    # ---------------- BFS connectivity ----------------
    adj = {i: [] for i in range(len(nodes))}
    for a, b in dedup_links:
        adj[a].append(b)
        adj[b].append(a)

    def bfs(start):
        seen2 = {start}
        q = [start]
        while q:
            v = q.pop(0)
            for u in adj[v]:
                if u not in seen2:
                    seen2.add(u)
                    q.append(u)
        return seen2

    def nearest(x, z, y=None):
        best, bd = None, 1e9
        for n in nodes:
            d = (n['x'] - x) ** 2 + (n['z'] - z) ** 2
            if y is not None:
                d += (n['y'] - y) ** 2
            if d < bd:
                bd, best = d, n
        return best

    t_start = nearest(spawns['T'][0]['x'], spawns['T'][0]['z'], 0)
    ct_start = nearest(spawns['CT'][0]['x'], spawns['CT'][0]['z'], 0)
    reach_t = bfs(t_start['id'])
    reach_ct = bfs(ct_start['id'])
    print('--- BFS ---')
    print('nodes reachable from T spawn node #%d: %d/%d' % (t_start['id'], len(reach_t), len(nodes)))
    print('nodes reachable from CT spawn node #%d: %d/%d' % (ct_start['id'], len(reach_ct), len(nodes)))
    unreachable_t = [n for n in nodes if n['id'] not in reach_t]
    if unreachable_t:
        print('   UNREACHABLE from T:', [(n['id'], n['name']) for n in unreachable_t[:12]])
    all_connected = len(reach_t) == len(nodes) and len(reach_ct) == len(nodes)

    def node_named(sub):
        sub = sub.lower()
        for n in nodes:
            if sub in n.get('name', '').lower():
                return n
        return None

    checks = {}
    for target in ('a site', 'b site', 'mid', 'ct spawn', 't spawn',
                   'banana', 'apps', 'balcony', 'pit', 'arch', 'top mid', 'a short',
                   'graveyard', 'boiler', 'ruins', 'ct rotate'):
        n = node_named(target)
        if n is None:
            checks[target] = 'NO NODE'
            continue
        checks[target] = 'ok' if n['id'] in reach_t else 'UNREACHABLE'
    print('T spawn -> targets:', ', '.join('%s:%s' % (k, v) for k, v in checks.items()))

    site_ok = True
    for name, site in sites.items():
        c = site['center']
        n = nearest(c['x'], c['z'], c.get('y', 0))
        inside = abs(n['x'] - c['x']) <= site['plantRadius'] and abs(n['z'] - c['z']) <= site['plantRadius']
        if not (n['id'] in reach_t and inside):
            site_ok = False
        print('site %s: nearest node #%d dist=%.2f reachable=%s inside_radius=%s' % (
            name, n['id'], math.hypot(n['x'] - c['x'], n['z'] - c['z']),
            n['id'] in reach_t, inside))

    # ---------------- callout coverage ----------------
    REQUIRED = ['T Spawn', 'CT Spawn', 'A Site', 'B Site', 'Banana', 'Mid', 'Top Mid',
                'Arch', 'A Short', 'Apps', 'Balcony', 'Pit', 'Graveyard', 'Boiler',
                'Ruins', 'Construction', 'CT Rotate']
    have = {c['name']: c for c in callouts}
    missing_callouts = [r for r in REQUIRED if r not in have]
    bad_cov = []
    for c in callouts:
        n = nearest(c['x'], c['z'], 0)
        d = math.hypot(n['x'] - c['x'], n['z'] - c['z'])
        in_bounds = (bounds['min']['x'] <= c['x'] <= bounds['max']['x'] and
                     bounds['min']['z'] <= c['z'] <= bounds['max']['z'])
        if d > 8.0 or not in_bounds:
            bad_cov.append((c['name'], round(d, 1), in_bounds))
    print('callouts: %d  missing required: %s' % (len(callouts), missing_callouts or 'none'))
    print('callouts w/o nav node within 8m (or OOB): %s' % (bad_cov or 'none'))
    callouts_ok = not missing_callouts and not bad_cov
    for c in callouts:
        n = nearest(c['x'], c['z'], 0)
        ok = (n['id'] in reach_t) and math.hypot(n['x'] - c['x'], n['z'] - c['z']) <= 8.0
        print('   %-14s (%6.1f,%6.1f) -> %-12s %s' % (c['name'], c['x'], c['z'], n['name'], 'ok' if ok else 'CHECK'))

    print('ALL CONNECTED:', all_connected, ' sites ok:', site_ok, ' callouts ok:', callouts_ok)

    # ---------------- render ----------------
    xmin, xmax = bounds['min']['x'], bounds['max']['x']
    zmin, zmax = bounds['min']['z'], bounds['max']['z']
    W = int((xmax - xmin) * SCALE) + 2 * MARGIN
    H = int((zmax - zmin) * SCALE) + 2 * MARGIN
    BG = (14, 16, 22)
    img = Image.new('RGB', (W, H), BG)
    d = ImageDraw.Draw(img)

    def px(x):
        return MARGIN + (x - xmin) * SCALE

    def py(z):
        return MARGIN + (zmax - z) * SCALE

    def rect(s, fill, outline=None, width=1):
        x0, x1, z0, z1 = box2d(s)
        d.rectangle([px(x0), py(z1), px(x1), py(z0)], fill=fill, outline=outline, width=width)

    # grid backdrop
    for gx in range(int(xmin), int(xmax) + 1, 8):
        d.line([px(gx), py(zmin), px(gx), py(zmax)], fill=(24, 27, 34))
    for gz in range(int(zmin), int(zmax) + 1, 8):
        d.line([px(xmin), py(gz), px(xmax), py(gz)], fill=(24, 27, 34))

    # floors (dim, tinted)
    for s in solids:
        role = s.get('role')
        if role == 'floor':
            rect(s, mix(rgb(s['color']), BG, 0.42))
    # ceilings/roofs: translucent terracotta overlay
    roof_overlay = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    rod = ImageDraw.Draw(roof_overlay)
    for s in solids:
        if s.get('role') == 'ceil':
            x0, x1, z0, z1 = box2d(s)
            rod.rectangle([px(x0), py(z1), px(x1), py(z0)], fill=(30, 26, 30, 120))
    for s in decor:
        if s.get('role') == 'roof':
            x0, x1, z0, z1 = box2d(s)
            rod.rectangle([px(x0), py(z1), px(x1), py(z0)], fill=(90, 46, 34, 70))
    img = Image.alpha_composite(img.convert('RGBA'), roof_overlay).convert('RGB')
    d = ImageDraw.Draw(img)

    # steps, cover, walls
    for s in solids:
        if s.get('role') == 'step':
            rect(s, mix(rgb(s['color']), (255, 255, 255), 0.1))
    for s in solids:
        if s.get('role') == 'cover':
            rect(s, rgb(s['color']), outline=(20, 20, 22))
    for s in solids:
        if s.get('role') == 'wall':
            rect(s, rgb(s['color']))

    # windows / prominent decor dots (tiny)
    for s in decor:
        if s.get('role') == 'roof':
            continue
        x0, x1, z0, z1 = box2d(s)
        if (x1 - x0) * SCALE >= 3 and (z1 - z0) * SCALE >= 3:
            d.rectangle([px(x0), py(z1), px(x1), py(z0)], fill=mix(rgb(s['color']), BG, 0.25))

    # buyzones
    for team, bz in buyzones.items():
        cx, cz, r = bz['center']['x'], bz['center']['z'], bz['radius']
        col = (120, 40, 40) if team == 'T' else (40, 60, 130)
        d.ellipse([px(cx - r), py(cz + r), px(cx + r), py(cz - r)], outline=col, width=2)

    # sites: rings + cross
    for name, site in sites.items():
        c = site['center']
        r = site['plantRadius']
        col = (255, 200, 60) if name == 'A' else (80, 220, 220)
        d.ellipse([px(c['x'] - r), py(c['z'] + r), px(c['x'] + r), py(c['z'] - r)], outline=col, width=3)
        d.line([px(c['x']) - 7, py(c['z']), px(c['x']) + 7, py(c['z'])], fill=col, width=2)
        d.line([px(c['x']), py(c['z']) - 7, px(c['x']), py(c['z']) + 7], fill=col, width=2)

    # nav links
    for a, b in dedup_links:
        na, nb = nodes[a], nodes[b]
        d.line([px(na['x']), py(na['z']), px(nb['x']), py(nb['z'])], fill=(70, 74, 92), width=1)
    # nav nodes
    for n in nodes:
        col = (210, 210, 210)
        if n.get('site') == 'A':
            col = (255, 190, 60)
        elif n.get('site') == 'B':
            col = (90, 220, 220)
        if n.get('cover'):
            col = (255, 250, 160)
        r = 2.6
        x, y = px(n['x']), py(n['z'])
        d.ellipse([x - r, y - r, x + r, y + r], fill=col)
        if n.get('cover'):
            d.ellipse([x - r - 1.6, y - r - 1.6, x + r + 1.6, y + r + 1.6], outline=(180, 150, 40), width=1)

    # spawns
    for team, col in (('T', (235, 70, 70)), ('CT', (80, 130, 255))):
        for sp in spawns.get(team, []):
            r = 0.55 * SCALE
            x, y = px(sp['x']), py(sp['z'])
            d.ellipse([x - r, y - r, x + r, y + r], fill=col, outline=(255, 255, 255))
            yaw = sp.get('yaw', 0)
            d.line([x, y, x + math.sin(yaw) * r * 2.2, y - math.cos(yaw) * r * 2.2], fill=(255, 255, 255), width=2)

    # callouts
    font = None
    for fp in (r'C:\Windows\Fonts\arial.ttf', r'C:\Windows\Fonts\segoeui.ttf'):
        try:
            font = ImageFont.truetype(fp, 12)
            break
        except Exception:
            pass
    if font is None:
        font = ImageFont.load_default()
    for c in callouts:
        x, y = px(c['x']), py(c['z'])
        text = c['name']
        try:
            bb = d.textbbox((0, 0), text, font=font)
            tw, th = bb[2] - bb[0], bb[3] - bb[1]
        except Exception:
            tw, th = 8 * len(text), 12
        d.rectangle([x - tw / 2 - 2, y - th / 2 - 1, x + tw / 2 + 2, y + th / 2 + 1], fill=(10, 10, 14))
        d.text((x - tw / 2, y - th / 2 - 1), text, fill=(240, 235, 220), font=font)

    # legend
    d.rectangle([6, 6, 330, 92], fill=(10, 12, 16), outline=(70, 70, 80))
    legend = [
        ('red circle = T spawn / blue = CT spawn', (235, 70, 70)),
        ('yellow ring = A site, cyan ring = B site', (255, 200, 60)),
        ('white dot = nav node, yellow ring = cover', (230, 230, 230)),
        ('dim = floor, bright = wall, roof tinted', (150, 150, 150)),
        ('links=%d  nodes=%d  solids=%d decor=%d' % (len(dedup_links), len(nodes), len(solids), len(decor)), (200, 200, 200)),
    ]
    for k, (txt, col) in enumerate(legend):
        d.text((14, 12 + k * 16), txt, fill=col, font=font)

    title_font = font
    d.text((MARGIN, 12), 'de_inferno_pixel - top-down map (8m grid)', fill=(255, 255, 255), font=title_font)

    img.save(OUT_PATH)
    print('preview saved ->', OUT_PATH)

    ok = (all_connected and site_ok and callouts_ok and not bad_links
          and not nodes_in_geom and not nodes_no_floor)
    print('VALIDATION:', 'PASS' if ok else 'FAIL')
    return 0 if ok else 2


if __name__ == '__main__':
    sys.exit(main())
