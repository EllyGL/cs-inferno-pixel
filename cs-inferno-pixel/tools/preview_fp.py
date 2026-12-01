#!/usr/bin/env python3
"""tools/preview_fp.py — offline first-person rasterizer for de_inferno_pixel.
Mirrors src/core.js camera math (yaw=0 -> +Z, y up, right-handed) so map geometry can be
verified visually without a browser.

Usage:
  python tools/preview_fp.py                       # renders a default set of views
  python tools/preview_fp.py --pos 6,1.62,-26 --yaw 0 --pitch 0 --out tools/fp_tspawn.png
  python tools/preview_fp.py --spawn CT0
"""
import json, math, os, sys, argparse
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MAP_PATH = os.path.join(ROOT, 'tools', 'map.json')

W, H = 480, 270
NEAR, FAR = 0.05, 300.0
LIGHT = (0.5, 0.82, 0.28)
_l = math.sqrt(sum(c*c for c in LIGHT)); LIGHT = tuple(c/_l for c in LIGHT)
FACE_SHADE = [1.0, 0.46, 0.76, 0.66, 0.9, 0.72]
FACE_N = [(0,1,0),(0,-1,0),(1,0,0),(-1,0,0),(0,0,1),(0,0,-1)]

def norm(v):
    l = math.sqrt(sum(c*c for c in v))
    return tuple(c/l for c in v) if l > 1e-9 else (0,0,0)

def camera_basis(yaw, pitch):
    cp = math.cos(pitch)
    f = (math.sin(yaw)*cp, math.sin(pitch), math.cos(yaw)*cp)
    r = (math.cos(yaw), 0.0, -math.sin(yaw))
    # up = f x r
    u = (f[1]*r[2]-f[2]*r[1], f[2]*r[0]-f[0]*r[2], f[0]*r[1]-f[1]*r[0])
    return f, r, u

def project(p, eye, r, u, f, fov, aspect):
    """world -> view space -> screen; returns (sx, sy, vz) or None if behind camera."""
    d = (p[0]-eye[0], p[1]-eye[1], p[2]-eye[2])
    vx = d[0]*r[0] + d[1]*r[1] + d[2]*r[2]
    vy = d[0]*u[0] + d[1]*u[1] + d[2]*u[2]
    vz = d[0]*(-f[0]) + d[1]*(-f[1]) + d[2]*(-f[2])   # camera looks down -Z, so vz = -dot(d,f)
    return (vx, vy, vz)

def clip_near(poly):
    """poly in view space, clip against z <= -NEAR (i.e. in front of camera)."""
    out = []
    n = len(poly)
    for i in range(n):
        a = poly[i]; b = poly[(i+1) % n]
        ain = a[2] <= -NEAR
        bin_ = b[2] <= -NEAR
        if ain: out.append(a)
        if ain != bin_:
            t = (-NEAR - a[2]) / (b[2] - a[2]) if abs(b[2]-a[2]) > 1e-9 else 0
            out.append((a[0]+(b[0]-a[0])*t, a[1]+(b[1]-a[1])*t, a[2]+(b[2]-a[2])*t))
    return out

def face_verts(cx, cy, cz, w, h, d, rotY):
    hw, hh, hd = w/2, h/2, d/2
    corners = [
        [(-hw,-hh,-hd),(hw,-hh,-hd),(hw,hh,-hd),(-hw,hh,-hd)],
        [(-hw,-hh,hd),(hw,-hh,hd),(hw,hh,hd),(-hw,hh,hd)],
        [(-hw,-hh,-hd),(-hw,-hh,hd),(-hw,hh,hd),(-hw,hh,-hd)],
        [(hw,-hh,-hd),(hw,-hh,hd),(hw,hh,hd),(hw,hh,-hd)],
        [(-hw,-hh,hd),(-hw,-hh,-hd),(-hw,hh,-hd),(-hw,hh,hd)],
        [(hw,-hh,-hd),(hw,-hh,hd),(hw,hh,hd),(hw,hh,-hd)],
    ]
    # canonical cube faces (indices into FACE_N mapping): 0:+Y 1:-Y 2:+X 3:-X 4:+Z 5:-Z
    cs = math.cos(rotY); sn = math.sin(rotY)
    quads = []
    c = cs; s = sn
    # build six quads with correct winding for -Y ... just use face definitions from core cubeFaceCorners
    faces = [
        [(-hw,hh,-hd),(-hw,hh,hd),(hw,hh,hd),(hw,hh,-hd)],       # +Y
        [(-hw,-hh,-hd),(hw,-hh,-hd),(hw,-hh,hd),(-hw,-hh,hd)],   # -Y
        [(hw,-hh,-hd),(hw,hh,-hd),(hw,hh,hd),(hw,-hh,hd)],       # +X
        [(-hw,-hh,-hd),(-hw,-hh,hd),(-hw,hh,hd),(-hw,hh,-hd)],   # -X
        [(-hw,-hh,hd),(hw,-hh,hd),(hw,hh,hd),(-hw,hh,hd)],       # +Z
        [(-hw,-hh,-hd),(-hw,hh,-hd),(hw,hh,-hd),(hw,-hh,-hd)],   # -Z
    ]
    for fi, quad in enumerate(faces):
        n = FACE_N[fi]
        nx = n[0]*c + n[2]*s
        nz = -n[0]*s + n[2]*c
        ny = n[1]
        world = []
        for (px, py, pz) in quad:
            rx = px*c + pz*s
            rz = -px*s + pz*c
            world.append((cx+rx, cy+py, cz+rz))
        quads.append((nx, ny, nz, world, fi))
    return quads

def hexrgb(h):
    return ((h >> 16) & 255, (h >> 8) & 255, h & 255)

def render(mapdata, eye, yaw, pitch, fov, out, aspect=W/H, fog=(26,30,40)):
    f, r, u = camera_basis(yaw, pitch)
    # fov is HORIZONTAL (same as src/core.js), convert to vertical
    fovy = 2*math.atan(math.tan(math.radians(fov)*0.5)/aspect)
    fpx = 1.0/math.tan(fovy/2)
    polys = []
    solids = list(mapdata.get('solids', [])) + list(mapdata.get('decor', []))
    for si, s in enumerate(solids):
        base = hexrgb(s.get('color', 0x888888))
        rotY = s.get('rotY', 0) or 0
        for (nx, ny, nz, world, fi) in face_verts(s['x'], s['y'], s['z'], s['w'], s['h'], s['d'], rotY):
            lit = 0.55 + 0.55*max(0.0, nx*LIGHT[0]+ny*LIGHT[1]+nz*LIGHT[2])
            shade = FACE_SHADE[fi]*(0.55+0.5*lit)
            jitter = 0.93 + ((si*37) % 13)/90.0
            col = tuple(min(255, int(c*shade*jitter)) for c in base)
            vs = [project(v, eye, r, u, f, fov, aspect) for v in world]
            vs = clip_near(vs)
            if len(vs) < 3:
                continue
            # backface cull in view space (normal test via polygon winding)
            a, b, cc = vs[0], vs[1], vs[2]
            cross = (b[0]-a[0])*(cc[1]-a[1]) - (b[1]-a[1])*(cc[0]-a[0])
            if cross > 0:
                continue
            pts = []
            ok = True
            depth = 0.0
            for (vx, vy, vz) in vs:
                z = -vz
                if z <= 0.01:
                    ok = False; break
                sx = (vx*fpx/aspect)/z
                sy = (vy*fpx)/z
                pts.append(((sx*0.5+0.5)*W, (1-(sy*0.5+0.5))*H))
                depth += z
            if not ok or len(pts) < 3:
                continue
            depth /= len(pts)
            # fog
            fo = max(0.0, min(0.82, (depth-38.0)/95.0))
            col = tuple(int(c*(1-fo) + fog[i]*fo) for i, c in enumerate(col))
            polys.append((depth, pts, col))
    polys.sort(key=lambda p: -p[0])
    img = Image.new('RGB', (W, H), (10, 12, 16))
    dr = ImageDraw.Draw(img)
    for depth, pts, col in polys:
        dr.polygon(pts, fill=col)
    # quantize like the shader (5-bit) for pixel-art feel
    px = img.load()
    for yy in range(H):
        for xx in range(W):
            c = px[xx, yy]
            px[xx, yy] = tuple(min(255, int(v/8.2)*8) for v in c)
    big = img.resize((W*3, H*3), Image.NEAREST)
    big.save(out)
    return out

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--pos'); ap.add_argument('--yaw', type=float, default=0)
    ap.add_argument('--pitch', type=float, default=0)
    ap.add_argument('--fov', type=float, default=90)
    ap.add_argument('--out', default=os.path.join(ROOT, 'tools', 'fp.png'))
    ap.add_argument('--spawn', default=None)
    a = ap.parse_args()
    md = json.load(open(MAP_PATH, 'r', encoding='utf-8'))
    if a.spawn:
        team = a.spawn[:-1]; idx = int(a.spawn[-1] or 0)
        sp = md['spawns'][team][idx]
        eye = (sp['x'], sp['y'] + 1.62, sp['z'])
        yaw = sp['yaw']
    elif a.pos:
        x, y, z = [float(v) for v in a.pos.split(',')]
        eye = (x, y, z); yaw = math.radians(a.yaw)
    else:
        sp = md['spawns']['T'][0]
        eye = (sp['x'], sp['y']+1.62, sp['z']); yaw = sp['yaw']
    pitch = math.radians(a.pitch)
    out = render(md, eye, yaw, pitch, a.fov, a.out)
    print('wrote', out, 'eye=', tuple(round(v,2) for v in eye), 'yaw=%.2f' % yaw)

if __name__ == '__main__':
    main()
