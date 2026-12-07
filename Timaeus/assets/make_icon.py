# -*- coding: utf-8 -*-
"""
Timaeus Minimalist Light Flat Application Icon Generator
(4x Supersampled 2048 -> 512x512 PNG & Multi-size Windows ICO)

Design language:
  - Luminous flat alabaster squircle tile with crisp hairline neutral rim
  - Pure 3-shape flat geometric emblem (zero clutter, zero heavy shadows):
      1. Left open-folio plane in airy glacier-sky blue (#C6DCFA)
      2. Right open-folio plane in serene editorial cerulean (#5889E2)
      3. Floating Platonic diamond above the spine in calm ink-slate (#2B4060)
         (evoking Plato's Timaeus geometry + calm Markdown reading & writing)
  - Light-colored, ultra-minimalist, flat-leaning, unmistakably distinct from Typora
"""
from PIL import Image, ImageDraw, ImageFilter
import math
import os

W = 2048  # 4x supersampling for razor-sharp anti-aliased edges
OUT = 512
GRID = 88.0
S = W / GRID


def sc(v):
    return v * S


def pt(x, y):
    return (x * S, y * S)


def squircle_mask(size, margin_px, power=4.4):
    """True continuous-curvature superellipse mask (computed cleanly at full resolution)."""
    mask = Image.new("L", (size, size), 0)
    px = mask.load()
    c = (size - 1) / 2.0
    r = (size - 2.0 * margin_px) / 2.0
    inv_r = 1.0 / r
    # Compute smooth anti-aliased edge using 1px band in normalized superellipse metric
    aa = 1.25 * inv_r
    for y in range(size):
        dy = abs(y - c) * inv_r
        if dy > 1.0 + aa:
            continue
        dy_p = dy ** power
        for x in range(size):
            dx = abs(x - c) * inv_r
            if dx > 1.0 + aa:
                continue
            val = (dx ** power + dy_p) ** (1.0 / power)
            if val <= 1.0 - aa:
                px[x, y] = 255
            elif val < 1.0 + aa:
                alpha = int(255 * (1.0 + aa - val) / (2.0 * aa))
                px[x, y] = max(0, min(255, alpha))
    return mask


def draw_rounded_poly(draw, pts, radius, fill):
    """Draw a flat convex polygon with precision rounded corners."""
    n = len(pts)
    poly_pts = []
    for i in range(n):
        p_prev = pts[(i - 1) % n]
        p_curr = pts[i]
        p_next = pts[(i + 1) % n]
        v1 = (p_prev[0] - p_curr[0], p_prev[1] - p_curr[1])
        v2 = (p_next[0] - p_curr[0], p_next[1] - p_curr[1])
        l1 = math.hypot(*v1)
        l2 = math.hypot(*v2)
        r = min(radius, l1 * 0.45, l2 * 0.45)
        u1 = (v1[0] / l1, v1[1] / l1)
        u2 = (v2[0] / l2, v2[1] / l2)
        p1 = (p_curr[0] + u1[0] * r, p_curr[1] + u1[1] * r)
        p2 = (p_curr[0] + u2[0] * r, p_curr[1] + u2[1] * r)
        steps = 12
        for s in range(steps + 1):
            t = s / float(steps)
            mt = 1.0 - t
            bx = mt * mt * p1[0] + 2 * mt * t * p_curr[0] + t * t * p2[0]
            by = mt * mt * p1[1] + 2 * mt * t * p_curr[1] + t * t * p2[1]
            poly_pts.append((bx, by))
    draw.polygon(poly_pts, fill=fill)


def main():
    margin_px = sc(4.0)
    sq_mask = squircle_mask(W, margin_px, power=4.4)

    canvas = Image.new("RGBA", (W, W), (0, 0, 0, 0))

    # Flat luminous warm-alabaster squircle tile (whisper-light top->bottom step, practically flat)
    tile = Image.new("RGBA", (W, W), (249, 250, 253, 255))
    td = ImageDraw.Draw(tile)
    for y in range(W):
        t = y / float(W - 1)
        r = int(252 + (244 - 252) * t)
        g = int(253 + (247 - 253) * t)
        b = int(255 + (252 - 255) * t)
        td.line([(0, y), (W, y)], fill=(r, g, b, 255))
    tile.putalpha(sq_mask)
    canvas.alpha_composite(tile)

    # Crisp thin 0.95-unit neutral hairline border (razor-sharp on both light & dark taskbars)
    inner_mask = squircle_mask(W, margin_px + sc(0.95), power=4.4)
    border_alpha = Image.new("L", (W, W), 0)
    ba = border_alpha.load()
    m1 = sq_mask.load()
    m2 = inner_mask.load()
    for y in range(W):
        for x in range(W):
            diff = m1[x, y] - m2[x, y]
            if diff > 0:
                ba[x, y] = diff
    border_layer = Image.new("RGBA", (W, W), (218, 226, 238, 255))
    border_layer.putalpha(border_alpha)
    canvas.alpha_composite(border_layer)

    # Flat geometric emblem (3 pure shapes, optically centered inside 88x88 grid)
    art = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    d = ImageDraw.Draw(art)

    # 1. Left open-folio plane (airy glacier-sky blue)
    left_folio = [
        pt(17.5, 37.2),
        pt(41.8, 44.4),
        pt(41.8, 68.4),
        pt(17.5, 61.2),
    ]
    draw_rounded_poly(d, left_folio, sc(3.4), fill=(196, 219, 250, 255))

    # 2. Right open-folio plane (serene cerulean-blue)
    right_folio = [
        pt(46.2, 44.4),
        pt(70.5, 37.2),
        pt(70.5, 61.2),
        pt(46.2, 68.4),
    ]
    draw_rounded_poly(d, right_folio, sc(3.4), fill=(90, 139, 228, 255))

    # 3. Floating Platonic diamond centered above the open spine (calm editorial slate)
    diamond = [
        pt(44.0, 18.2),
        pt(54.8, 29.0),
        pt(44.0, 39.8),
        pt(33.2, 29.0),
    ]
    draw_rounded_poly(d, diamond, sc(2.2), fill=(50, 78, 120, 255))

    canvas.alpha_composite(art)

    # Downsample 4x -> 512x512 with LANCZOS for ultra-clean vector-crisp edges
    final_512 = canvas.resize((OUT, OUT), Image.LANCZOS)

    out_dir = os.path.dirname(os.path.abspath(__file__))
    png_path = os.path.join(out_dir, "icon.png")
    ico_path = os.path.join(out_dir, "icon.ico")

    final_512.save(png_path, format="PNG", optimize=True)

    ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    final_512.save(ico_path, format="ICO", sizes=ico_sizes)
    print(f"Generated {png_path} ({os.path.getsize(png_path)} B) and {ico_path} ({os.path.getsize(ico_path)} B)")


if __name__ == "__main__":
    main()
