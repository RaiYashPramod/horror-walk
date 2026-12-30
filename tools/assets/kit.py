"""The architecture kit: everything the shell of the mall is made of.

Wall pieces are faces, not blocks. Their footprint is the wall cells that they clad, and their front lies on the edge
of those cells: 0.25 m ahead of the origin. `client/src/render/dressing.ts` puts one on every wall that can be seen.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import numpy as np

from lib.common import export_pack, out_path, piece, reset_scene, seed
from lib.materials import Atlas, crop, fill, grain, grout, mix, noise, smoothstep, stencil
from lib.mesh import SIDES, MeshBuilder
from lib.text import lettering

WALL_HEIGHT = 3.6
DADO = 1.2
FACE = 0.25
# Neighbouring pieces overlap by this much, or rounding in the compressed file would leave cracks between them.
LAP = 0.001
CEILING = WALL_HEIGHT
# Of the glowing tubes that `lights.ts` draws.
TUBE_Z = WALL_HEIGHT - 0.08


# ---- pictures ----------------------------------------------------------------------------------------------------

def edges_kept(width):
    """0 at the left and right edges, 1 between: whatever is masked with it leaves the seams to the neighbours alone."""
    x = (np.arange(width) + 0.5) / width
    return (smoothstep(0, 0.16, x) * smoothstep(0, 0.16, 1 - x))[None, :]


def plaster(kind, height=480, width=200):
    """The upper 2.4 m of an indoor wall, 1 m wide. Every kind has the same edges, so that any two join up."""
    metre = height / (WALL_HEIGHT - DADO)
    down = np.arange(height)[:, None] / metre
    inside = edges_kept(width)
    picture = fill(height, width, 0x6A726E)
    picture += (noise("plaster/blotch", height, width, (6, 2), octaves=5)[..., None] - 0.5) * 0.14
    # Soot and damp under the ceiling, everywhere.
    top = np.clip(1 - down / 0.5, 0, 1) ** 1.5 * (0.35 + 0.5 * noise("plaster/top", height, width, (3, 5), octaves=4))
    picture = mix(picture, 0x3B3E38, top)
    # Hands, trolleys and mops, just above the tiles.
    low = np.clip((down - 1.9) / 0.5, 0, 1) ** 2 * (0.2 + 0.5 * noise("plaster/low", height, width, (6, 4), octaves=4))
    picture = mix(picture, 0x45463F, low)
    rough = np.full((height, width), 0.9)

    if kind == "a":
        # Paint has come off, down to the undercoat, with a dark rim to it.
        flakes = noise("plaster/flakes", height, width, (7, 3), octaves=5) * inside * np.clip(down / 0.4, 0, 1)
        picture = mix(picture, 0x3E413C, smoothstep(0.59, 0.62, flakes) * 0.6)
        picture = mix(picture, 0x68665D, smoothstep(0.62, 0.65, flakes) * 0.8)
        picture = stencil(picture, "L1", round(1.45 * metre), round(width * 0.62), 4)
    if kind == "b":
        streaks = noise("plaster/streaks b", height, width, (1, 18), octaves=3) * inside
        picture = mix(picture, 0x4D4F47, smoothstep(0.5, 0.85, streaks) * np.clip(1 - down / 1.6, 0, 1) * 0.55)
    if kind == "c":
        # Water ran down from the ceiling for years: each run ends somewhere, with a tide mark.
        runs = noise("plaster/runs", 1, width, (1, 7), octaves=3)
        ragged = noise("plaster/ragged", height, width, (9, 9), octaves=4) - 0.5
        reach = 0.4 + 1.9 * smoothstep(0.3, 0.75, runs) + 0.5 * ragged
        wet = np.clip((reach - down) / 0.5, 0, 1) * inside
        wander = noise("plaster/wander", height, width, (5, 12), octaves=4)
        picture = mix(picture, 0x494A3D, wet * (0.4 + 0.6 * wander) * 0.9)
        tide = np.exp(-(((reach - down) / 0.03) ** 2)) * inside
        picture = mix(picture, 0x35332A, tide * 0.3)
        mould = smoothstep(0.55, 0.75, noise("plaster/mould", height, width, (14, 7), octaves=4)) * wet
        picture = mix(picture, 0x20241F, mould * 0.75)
        rough = rough - 0.3 * wet * wander

    picture += (grain("plaster/grain", height, width)[..., None] - 0.5) * 0.03
    return picture, rough


def dado(kind, height=256, width=160):
    """Glazed tiles up to 1.2 m, half a metre wide; it repeats sideways."""
    down, across = 8, 3
    picture = fill(height, width, 0x4A5857)
    tone = np.random.default_rng(seed(f"dado/tone {kind}")).random((down, across)) - 0.5
    ys = (np.arange(height) * down // height)[:, None]
    xs = (np.arange(width) * across // width)[None, :]
    picture += tone[ys, xs][..., None] * 0.055
    # The row at the top is a border in another colour.
    picture = mix(picture, 0x2F3B40, (ys == 0) * np.ones((1, width)) * 0.8)
    joints = grout(height, width, down, across, 1.3)
    rough = 0.3 + 0.12 * noise("dado/worn", height, width, (6, 4), octaves=3)
    if kind == "b":
        # A few have fallen off and left their mortar.
        gone = (np.random.default_rng(seed("dado/gone")).random((down, across)) < 0.17)[ys, xs] * (ys > 0) * 1.0
        bed = 0.75 + 0.5 * noise("dado/bed", height, width, (40, 26), octaves=2)
        picture = mix(picture, fill(height, width, 0x5B5A52) * bed[..., None], gone)
        rough = rough + 0.6 * gone
    picture = mix(picture, 0x23282A, joints * 0.85)
    dirt = np.clip(np.linspace(-0.6, 1, height), 0, 1)[:, None] ** 1.5 * (0.5 + 0.7 * noise("dado/dirt", height, width, (6, 3)))
    dirt = np.clip(dirt + 0.25 * smoothstep(0.5, 0.8, noise("dado/film", height, width, (3, 3), octaves=5)), 0, 0.85)
    picture = mix(picture, 0x26261F, dirt)
    return picture, np.clip(rough + 0.5 * joints + 0.55 * dirt, 0.25, 0.95)


def concrete(height=480, width=200):
    """An outside wall, floor to top: bare render, black with rain at the top and with splashes at the foot."""
    down = np.arange(height)[:, None] / height * WALL_HEIGHT
    picture = fill(height, width, 0x5E625F)
    picture += (noise("concrete/blotch", height, width, (9, 3), octaves=5)[..., None] - 0.5) * 0.2
    # Ragged and faint, or a whole wall of them looks like a curtain that one could walk through.
    streaks = 0.5 * noise("concrete/streaks", height, width, (1, 12), octaves=3) + 0.5 * noise("concrete/ragged", height, width, (7, 6), octaves=4)
    picture = mix(picture, 0x2A2D2A, smoothstep(0.42, 0.75, streaks) * np.clip(1.15 - down / 2.4, 0, 1) * 0.6)
    # The joints of the shuttering that it was poured into.
    for joint in (1.2, 2.4):
        picture = mix(picture, 0x262927, np.exp(-(((down - joint) / 0.012) ** 2)) * np.ones((1, width)) * 0.7)
    foot = np.clip((down - 2.9) / 0.7, 0, 1) * (0.4 + 0.6 * noise("concrete/foot", height, width, (8, 4)))
    picture = mix(picture, 0x2B2A25, foot)
    picture += (grain("concrete/grain", height, width)[..., None] - 0.5) * 0.06
    return picture, 0.95


def tiled(kind, height=504, width=240):
    """A wall tiled up to 2.1 m, 1 m wide: small pale glazed tiles between two dark bands. b: some have come off."""
    down, across = 14, 6
    picture = fill(height, width, 0x7B8A80)
    tone = np.random.default_rng(seed("tiled/tone")).random((down, across)) - 0.5
    ys = (np.arange(height) * down // height)[:, None]
    xs = (np.arange(width) * across // width)[None, :]
    picture += tone[ys, xs][..., None] * 0.07
    bands = ((ys == 0) | (ys == 6)) * np.ones((1, width))
    picture = mix(picture, 0x1F3A36, bands * 0.92)
    joints = grout(height, width, down, across, 1.4)
    rough = 0.28 + 0.14 * noise("tiled/worn", height, width, (8, 4), octaves=3)
    if kind == "b":
        # They came away in one patch, and left their mortar.
        patch = noise("tiled/gone", down, across, (4, 3), octaves=1)
        patch[0] = patch[-1] = patch[:, 0] = patch[:, -1] = 0
        gone = (patch > np.quantile(patch, 0.8))[ys, xs] * 1.0
        bed = 0.75 + 0.5 * noise("tiled/bed", height, width, (60, 26), octaves=2)
        picture = mix(picture, fill(height, width, 0x55534B) * bed[..., None], gone)
        rough = rough + 0.6 * gone
        runs = smoothstep(0.45, 0.8, noise("tiled/runs", height, width, (1, 12), octaves=3)) * edges_kept(width)
        picture = mix(picture, 0x3A3A2E, runs * 0.55)
    picture = mix(picture, 0x1C2122, joints * 0.85)
    dirt = np.clip(np.linspace(-1.2, 1, height), 0, 1)[:, None] ** 1.4 * (0.5 + 0.7 * noise("tiled/dirt", height, width, (6, 3)))
    dirt = np.clip(dirt + 0.22 * smoothstep(0.5, 0.8, noise("tiled/film", height, width, (4, 3), octaves=5)), 0, 0.85)
    picture = mix(picture, 0x26261F, dirt)
    return picture, np.clip(rough + 0.5 * joints + 0.5 * dirt, 0.25, 0.95)


def checker(size=240):
    """A metre of floor in quarter-metre tiles, dark and pale by turns."""
    y, x = np.mgrid[0:size, 0:size] * 4 // size
    pale = ((x + y) % 2).astype(float)
    picture = mix(fill(size, size, 0x23292A), 0x7A8077, pale)
    tone = np.random.default_rng(seed("checker/tone")).random((4, 4)) - 0.5
    picture += tone[y, x][..., None] * 0.06
    dirt = smoothstep(0.3, 0.8, noise("checker/dirt", size, size, (2, 2), octaves=5))
    picture = mix(picture, 0x34352E, dirt * 0.6)
    joints = grout(size, size, 4, 4, 1.2)
    picture = mix(picture, 0x15191A, joints * 0.8)
    picture += (grain("checker/grain", size, size)[..., None] - 0.5) * 0.03
    return picture, np.clip(0.4 + 0.4 * dirt + 0.3 * joints, 0.12, 0.95)


def hazard(height, width):
    """Slanted stripes in black and a yellow that has gone dull. They repeat along the longer side."""
    y, x = np.mgrid[0:height, 0:width]
    stripes = (((x + y) // 14) % 2).astype(float)
    picture = mix(fill(height, width, 0x111312), 0x6E6424, stripes)
    worn = smoothstep(0.55, 0.7, noise("hazard/worn", height, width, (5, 5), octaves=4))
    return mix(picture, 0x2C2E2B, worn * 0.8), 0.6 + 0.3 * worn


def breaker_front(height=260, width=170):
    """The lid of the breaker box, 0.42 m by 0.64 m: a hazard border, and what it is in both languages."""
    picture, rough = metal("breaker/lid", 0x363E3C, height, width, rust=0.68)
    stripes, worn = hazard(height, width)
    y, x = np.mgrid[0:height, 0:width]
    inset = np.minimum(np.minimum(y, height - 1 - y), np.minimum(x, width - 1 - x))
    border = (inset < 15).astype(float)
    picture = mix(picture, stripes, border)
    rough = rough + (worn - rough) * border
    picture = mix(picture, 0x141717, ((inset >= 15) & (inset < 17)) * 1.0)
    for text, tall, top in (("MAIN", 34, 40), ("मेन", 46, 88)):
        mask = lettering(text, tall)
        left = (width - mask.shape[1]) // 2
        part = picture[top : top + tall, left : left + mask.shape[1]]
        part[:] = mix(part, 0xC4C9C1, mask * 0.95)
    return picture, rough


def cracks(name, size, count):
    """Thin jagged lines across a square, 0..1."""
    gen = np.random.default_rng(seed(name))
    mask = np.zeros((size, size))
    for _ in range(count):
        at = gen.random(2) * size
        way = gen.random() * 2 * np.pi
        for _ in range(int(size * 1.1)):
            way += (gen.random() - 0.5) * 0.7
            at = at + (np.sin(way), np.cos(way))
            y, x = at.astype(int)
            if not (0 <= y < size and 0 <= x < size):
                break
            mask[y, x] = 1
    return mask


def terrazzo(kind, size=240):
    """A metre of floor: four tiles of grey terrazzo under years of dust. a: plain. b: cracked. c: water on it."""
    name = f"floor_{kind}"
    picture = fill(size, size, 0x666D6B)
    chips = noise(f"{name}/chips", size, size, (70, 70), octaves=1)
    picture = mix(picture, 0x8A908C, smoothstep(0.74, 0.84, chips) * 0.6)
    picture = mix(picture, 0x3F4646, (1 - smoothstep(0.16, 0.26, chips)) * 0.7)
    tone = np.random.default_rng(seed(f"{name}/tone")).random((2, 2)) - 0.5
    picture += np.kron(tone, np.ones((size // 2, size // 2)))[..., None] * 0.06
    dirt = smoothstep(0.35, 0.8, noise(f"{name}/dirt", size, size, (2, 2), octaves=5))
    picture = mix(picture, 0x3F403A, dirt * 0.6)
    joints = grout(size, size, 2, 2, 1.5)
    picture = mix(picture, 0x24282A, joints * 0.8)
    rough = 0.55 + 0.35 * dirt

    if kind == "b":
        lines = cracks(f"{name}/cracks", size, 5)
        beside = np.clip(sum(np.roll(lines, s, axis=a) for s in (-1, 1) for a in (0, 1)), 0, 1)
        picture = mix(picture, 0x15191A, np.clip(lines + 0.45 * beside, 0, 1) * 0.9)
        # A corner has broken out of one tile.
        y, x = np.mgrid[0:size, 0:size] / size
        hole = smoothstep(0.0, 0.03, 0.17 - (np.abs(x - 0.5) + np.abs(y - 0.5)) + 0.1 * (noise(f"{name}/hole", size, size, (12, 12)) - 0.5))
        hole = hole * (x > 0.5) * (y > 0.5)
        picture = mix(picture, 0x34332E, hole)
        rough = rough + 0.4 * hole
    if kind == "c":
        # Damp all over, with standing water in the middle; dark, and smooth enough to streak under a lamp.
        y, x = np.mgrid[0:size, 0:size] / size - 0.5
        far = np.hypot(x * 0.9 + 0.03, y * 1.15 - 0.02) + 0.55 * (noise(f"{name}/wet", size, size, (3, 3), octaves=4) - 0.5)
        inside = edges_kept(size) * edges_kept(size).T
        wet = (1 - smoothstep(0.2, 0.42, far)) * inside
        picture = picture * (1 - 0.12 - 0.22 * wet[..., None])
        rim = np.exp(-(((wet - 0.25) / 0.2) ** 2)) * inside
        picture = mix(picture, 0x2E2B20, rim * 0.35)
        rough = 0.42 + (0.18 + 0.15 * dirt) * (1 - smoothstep(0.1, 1, wet))
    picture += (grain(f"{name}/grain", size, size)[..., None] - 0.5) * 0.03
    return picture, np.clip(rough + 0.3 * joints * (kind != "c"), 0.12, 0.95)


def tarmac(size=240):
    picture = fill(size, size, 0x2C2F31)
    stones = grain("tarmac/stones", size, size)
    soft = (stones + np.roll(stones, 1, axis=0) + np.roll(stones, 1, axis=1)) / 3
    picture += (soft[..., None] - 0.5) * 0.16
    inside = edges_kept(size) * edges_kept(size).T
    oil = smoothstep(0.5, 0.75, noise("tarmac/oil", size, size, (3, 3), octaves=4)) * inside
    picture = mix(picture, 0x17191A, oil * 0.1)
    dust = smoothstep(0.5, 0.8, noise("tarmac/dust", size, size, (4, 4), octaves=4)) * inside
    picture = mix(picture, 0x45443E, dust * 0.1)
    return picture, np.clip(0.9 - 0.15 * oil + 0.05 * dust, 0, 0.95)


def ceiling_board(kind, size=160):
    """One half-metre board of mineral fibre."""
    picture = fill(size, size, 0x70736C)
    pits = noise("board/pits", size, size, (54, 54), octaves=1)
    picture = mix(picture, 0x45473F, (1 - smoothstep(0.1, 0.2, pits)) * 0.7)
    picture += (noise(f"board/tone {kind}", size, size, (2, 2), octaves=4)[..., None] - 0.5) * 0.14
    if kind == "b":
        # Rings, where it got wet and dried, again and again.
        y, x = np.mgrid[0:size, 0:size] / size - 0.5
        far = np.hypot(x + 0.08, y - 0.05) + 0.24 * (noise("board/ragged", size, size, (4, 4), octaves=4) - 0.5)
        faint = 0.45 + 0.8 * noise("board/faint", size, size, (3, 3), octaves=3)
        picture = mix(picture, 0x55503F, (1 - smoothstep(0.22, 0.36, far)) * 0.55 * faint)
        for ring, width in ((0.2, 0.02), (0.33, 0.014)):
            picture = mix(picture, 0x3A3324, np.exp(-(((far - ring) / width) ** 2)) * 0.55 * faint)
    y = np.abs(np.arange(size) - (size - 1) / 2) / (size / 2)
    edge = np.maximum(y[:, None], y[None, :])
    picture = mix(picture, 0x33352F, smoothstep(0.88, 1, edge) * 0.55)
    return picture, 0.95


def slats(height=256, width=128):
    """A metre of shutter: old paint, dust on it, rust under it. The slats themselves are modelled."""
    picture = fill(height, width, 0x475153)
    picture += (noise("slats/tone", height, width, (3, 3), octaves=4)[..., None] - 0.5) * 0.12
    runs = noise("slats/runs", height, width, (2, 16), octaves=4)
    picture = mix(picture, 0x41443F, smoothstep(0.45, 0.8, runs) * 0.6)
    rust = smoothstep(0.63, 0.75, noise("slats/rust", height, width, (6, 5), octaves=5))
    picture = mix(picture, 0x2E2722, rust * 0.75)
    picture += (grain("slats/grain", height, width)[..., None] - 0.5) * 0.03
    return picture, 0.5 + 0.4 * rust, 0.25 * (1 - rust)


def metal(name, colour, height, width, rust=0.6):
    picture = fill(height, width, colour)
    picture += (noise(f"{name}/tone", height, width, (8, 2), octaves=4)[..., None] - 0.5) * 0.12
    worn = smoothstep(rust, rust + 0.12, noise(f"{name}/rust", height, width, (14, 3), octaves=4))
    return mix(picture, 0x2E2722, worn * 0.75), 0.55 + 0.35 * worn


def strip_plastic(height=432, width=96):
    """Old PVC, 1.8 m of it: cloudy, scratched, filthy at the foot. Gives the picture and how much it hides."""
    picture = fill(height, width, 0x1D3034)
    picture += (noise("strip/cloud", height, width, (7, 2), octaves=4)[..., None] - 0.5) * 0.16
    scratches = smoothstep(0.6, 0.8, noise("strip/scratches", height, width, (3, 9), octaves=4))
    picture = mix(picture, 0x3A4C4B, scratches * 0.5)
    foot = np.clip(np.linspace(-1.2, 1, height), 0, 1)[:, None] * (0.4 + 0.6 * noise("strip/foot", height, width, (8, 4), octaves=4))
    picture = mix(picture, 0x23251F, foot)
    return picture, 0.42 + 0.4 * foot, np.clip(0.7 + 0.15 * scratches + 0.35 * foot, 0, 0.93)


def tarpaulin(height=432, width=240):
    """1.8 m by 1 m of coarse cloth: faded, creased, wet from the foot up."""
    picture = fill(height, width, 0x202E33)
    picture += (noise("sheet/fade", height, width, (5, 3), octaves=5)[..., None] - 0.5) * 0.16
    y, x = np.mgrid[0:height, 0:width]
    picture += (((x + y) % 3 == 0) * 0.02)[..., None]
    damp = np.clip(np.linspace(-0.9, 1, height), 0, 1)[:, None] * (0.3 + 0.7 * noise("sheet/damp", height, width, (5, 5), octaves=4))
    picture = mix(picture, 0x0F1414, damp * 0.8)
    patches = smoothstep(0.62, 0.68, noise("sheet/stains", height, width, (6, 4), octaves=4)) * edges_kept(width)
    return mix(picture, 0x14140F, patches * 0.6), 0.95, 1.0


def exit_picture(lit=True, height=88, width=240):
    """Letters on a tired panel, in both languages: green on a warm one, or with no light behind them."""
    picture = fill(height, width, 0x4A2D12 if lit else 0x16130F)
    picture *= (0.65 + 0.6 * noise("exit/tired", height, width, (2, 4), octaves=3))[..., None]
    for text, tall, middle in (("EXIT", 26, 0.25), ("निकास", 35, 0.72)):
        mask = lettering(text, tall)
        # The headline of the Hindi sticks out over its letters, so it is centred a little lower.
        y, x = (height - tall) // 2, round(width * middle - mask.shape[1] / 2)
        part = picture[y : y + tall, x : x + mask.shape[1]]
        part[:] = mix(part, 0x46FF82 if lit else 0x2A4033, mask)
    picture *= (0.75 + 0.35 * noise("exit/tube", 1, width, (1, 3), octaves=2))[..., None]
    y, x = np.mgrid[0:height, 0:width]
    border = np.minimum(np.minimum(y, height - 1 - y), np.minimum(x, width - 1 - x)) < 3
    return mix(picture, 0x000000, border * 1.0)


def way_out(height=230, width=208):
    """What is seen through the open exit: steps up into a night that is less dark than the mall."""
    picture = fill(height, width, 0x040606)
    y, x = np.mgrid[0:height, 0:width] / np.array([height, width])[:, None, None]
    steps, top, foot = 9, 0.34, 1.0
    for i in range(steps):
        # From the top down, each one nearer, taller and darker.
        a, b = (top + (foot - top) * (k / steps) ** 1.35 for k in (i, i + 1))
        reach = 0.27 + 0.23 * (b - top) / (foot - top)
        inside = (y >= a) & (y < b) & (np.abs(x - 0.5) < reach)
        light = 0.34 * (1 - i / steps) ** 1.5 + 0.03
        tread = inside & (y < a + (b - a) * 0.35)
        picture = np.where(inside[..., None], np.array([0.62, 0.86, 0.9]) * light * 0.45, picture)
        picture = np.where(tread[..., None], np.array([0.62, 0.86, 0.9]) * light, picture)
    sky = (y < top) & (y > 0.06) & (np.abs(x - 0.5) < 0.27)
    glow = 0.26 + 0.2 * (y / top) + 0.08 * (noise("out/sky", height, width, (3, 3), octaves=4) - 0.5)
    return np.where(sky[..., None], np.array([0.5, 0.72, 0.8]) * glow[..., None], picture)


# ---- meshes ------------------------------------------------------------------------------------------------------

def spot(side, across, out, up):
    """A point seen from in front of `side`: that far to the onlooker's right, toward them, and above the floor."""
    facing, right, _ = SIDES[side]
    x, y, _ = facing * out + right * across
    return (x, y, up)


def block(mesh, side, across, out, up, rects):
    """A box given as three (from, to) pairs as in `spot`. `rects` is as for `MeshBuilder.box`."""
    a, b = (spot(side, across[i], out[i], up[i]) for i in (0, 1))
    mesh.box([min(p) for p in zip(a, b)], [max(p) for p in zip(a, b)], rects)


def face(mesh, side, across, out, up, rect):
    block(mesh, side, across, (out, out), up, {side: rect})


class Kit:
    def __init__(self):
        self.atlas = atlas = Atlas("kit", 1024)
        # Tallest first; the widths fill each row of the atlas exactly.
        self.plaster = {kind: atlas.add(f"plaster_{kind}", *plaster(kind)) for kind in "abc"}
        self.concrete = atlas.add("concrete", *concrete())
        self.floor = {kind: atlas.add(f"floor_{kind}", *terrazzo(kind)) for kind in "abc"}
        self.tarmac = atlas.add("tarmac", *tarmac())
        self.dado = {kind: atlas.add(f"dado_{kind}", *dado(kind)) for kind in "ab"}
        self.board = {kind: atlas.add(f"board_{kind}", *ceiling_board(kind)) for kind in "ab"}
        self.slats = atlas.add("slats", *slats())
        self.steel = atlas.add("steel", *metal("steel", 0x5A6162, 256, 48), 0.25)
        self.dark = atlas.add("dark", fill(256, 16, 0x060707), 0.95)
        self.guard = atlas.add("guard", *metal("guard", 0x565A54, 256, 32, rust=0.7))
        self.enamel = atlas.add("enamel", *metal("enamel", 0x777C75, 256, 16, rust=0.72))
        self.material = atlas.material()
        self.tiles = tiles = Atlas("kit_tiles", 1024)
        self.tiled = {kind: tiles.add(f"tiled_{kind}", *tiled(kind)) for kind in "ab"}
        self.above = tiles.add("above", *plaster("b"))
        self.checker = tiles.add("checker", *checker())
        self.lid = tiles.add("lid", *breaker_front())
        self.casing = tiles.add("casing", *metal("casing", 0x4E5655, 256, 64, rust=0.66))
        self.grip = tiles.add("grip", *metal("grip", 0xA9AFA6, 128, 32, rust=0.74))
        self.black = tiles.add("black", fill(64, 16, 0x0A0B0B), 0.6)
        self.bulb = {on: tiles.add(f"bulb_{on}", fill(64, 48, colour), 0.5) for on, colour in ((False, 0x12110F), (True, 0xFFE2B4))}
        self.tiles_material = tiles.material()

    def make(self, name, footprint, height, draw, material=None, **about):
        mesh = MeshBuilder()
        draw(mesh)
        piece(name, mesh.build(name, material or self.material), footprint, height, **about)

    # -- walls

    def clad(self, mesh, side, out, left, right, plaster, dado):
        """Plaster over tiles, on one face of something. `left` and `right` are metres from its middle."""
        width = right - left
        face(mesh, side, (left - LAP, right + LAP), out, (DADO, WALL_HEIGHT + LAP), crop(plaster, 0, 0, width, 1))
        for i in range(round(width / 0.5)):
            a = left + i * 0.5
            face(mesh, side, (a - LAP, a + 0.5 + LAP), out, (-LAP, DADO), dado)

    def skirting(self, mesh, width, rect=None):
        """Along the foot of a panel. It has no top: a ledge a centimetre deep, lit from above, sparkles along every
        wall where nothing smooths edges."""
        face(mesh, "front", (-width / 2 - LAP, width / 2 + LAP), FACE + 0.01, (-LAP, 0.1), rect or crop(self.tarmac, 0, 0, width, 0.1))

    def walls(self):
        def panel(kind, tiles):
            def draw(mesh):
                self.clad(mesh, "front", FACE, -0.5, 0.5, self.plaster[kind], self.dado[tiles])
                self.skirting(mesh, 1)
            return draw

        def tiled_panel(kind):
            def draw(mesh):
                ends, top = (-0.5 - LAP, 0.5 + LAP), 2.1
                face(mesh, "front", ends, FACE, (-LAP, top), self.tiled[kind])
                face(mesh, "front", ends, FACE, (top, WALL_HEIGHT + LAP), crop(self.above, 0, 0, 1, (WALL_HEIGHT - top) / (WALL_HEIGHT - DADO)))
                self.skirting(mesh, 1, self.black)
            return draw

        def with_conduit(mesh):
            panel("a", "a")(mesh)
            # A broken run of conduit in the shape of an L: from the front its foot points right. The client's tests
            # rely on that to tell which way round the panel is drawn.
            mesh.pipe(((0.3, 0.265, 2.3), (0.3, 0.265, 1.6), (0.0, 0.265, 1.6)), 0.015, self.steel)
            mesh.box((0.25, FACE, 2.3), (0.35, 0.29, 2.42), self.steel, bevel=0.006)

        self.make("wall_panel_a", (2, 1), WALL_HEIGHT, with_conduit)
        self.make("wall_panel_b", (2, 1), WALL_HEIGHT, panel("b", "a"))
        self.make("wall_panel_c", (2, 1), WALL_HEIGHT, panel("c", "b"))
        # It shows the left half of the picture, so it has to stand at the onlooker's right end of a row of panels.
        def half(mesh):
            self.clad(mesh, "front", FACE, -0.25, 0.25, self.plaster["b"], self.dado["a"])
            self.skirting(mesh, 0.5)
        self.make("wall_panel_half_a", (1, 1), WALL_HEIGHT, half)
        self.make("wall_panel_d", (2, 1), WALL_HEIGHT, tiled_panel("a"), self.tiles_material)
        self.make("wall_panel_e", (2, 1), WALL_HEIGHT, tiled_panel("b"), self.tiles_material)
        for name, width in (("wall_outer_a", 1.0), ("wall_outer_half_a", 0.5)):
            self.make(name, (round(width * 2), 1), WALL_HEIGHT, lambda mesh: face(
                mesh, "front", (-width / 2 - LAP, width / 2 + LAP), FACE, (-LAP, WALL_HEIGHT + LAP), crop(self.concrete, 0, 0, width, 1)))

        def corner(mesh):
            # A guard over the edge where the fronts of two walls meet, at +x and +y.
            low, high = FACE - 0.035, FACE + 0.012
            mesh.box((low, low, 0), (high, high, WALL_HEIGHT), dict.fromkeys(("front", "back", "east", "west"), self.guard))
        self.make("wall_corner", (1, 1), WALL_HEIGHT, corner)

        def pillar(mesh):
            for side in ("front", "back", "east", "west"):
                self.clad(mesh, side, 0.5, -0.5, 0.5, self.plaster["c" if side == "back" else "b"], self.dado["a"])
                face(mesh, side, (-0.5, 0.5), 0.51, (0, 0.14), crop(self.tarmac, 0, 0, 1, 0.14))
                block(mesh, side, (-0.52, 0.52), (0.5, 0.53), (WALL_HEIGHT - 0.12, WALL_HEIGHT), dict.fromkeys((side, "bottom"), crop(self.plaster["b"], 0, 0.3, 1, 0.35)))
            for x in (-1, 1):
                for y in (-1, 1):
                    a, b = (0.465, 0.522)
                    mesh.box((min(x * a, x * b), min(y * a, y * b), 0), (max(x * a, x * b), max(y * a, y * b), WALL_HEIGHT),
                             dict.fromkeys(("front", "back", "east", "west"), self.guard))
        self.make("pillar", (2, 2), WALL_HEIGHT, pillar)

    # -- floors and ceilings

    def floors(self):
        half = 0.5 + LAP
        for kind in "abc":
            self.make(f"floor_tile_{kind}", (2, 2), 0, lambda mesh: mesh.panel(
                "top", (-half, -half, 0), (half, half, 0), self.floor[kind]))
        self.make("floor_tile_d", (2, 2), 0, lambda mesh: mesh.panel(
            "top", (-half, -half, 0), (half, half, 0), self.checker), self.tiles_material)
        self.make("floor_tarmac", (2, 2), 0, lambda mesh: mesh.panel("top", (-half, -half, 0), (half, half, 0), self.tarmac))
        half = 0.25 + LAP
        for name, rect in (("floor_tile_half_a", self.floor["a"]), ("floor_tarmac_half", self.tarmac)):
            self.make(name, (1, 1), 0, lambda mesh: mesh.panel("top", (-half, -half, 0), (half, half, 0), crop(rect, 0, 0, 0.5, 0.5)))

    def ceilings(self):
        quarters = [(x, y) for y in (-0.5, 0) for x in (-0.5, 0)]

        def flat(mesh, x, y, kind):
            mesh.panel("bottom", (x - LAP, y - LAP, CEILING), (x + 0.5 + LAP, y + 0.5 + LAP, CEILING), self.board[kind])

        def sagging(mesh, x, y, drop, kind):
            """The board hangs through in the middle."""
            at = lambda i, j: (x + i * 0.25, y + j * 0.25, CEILING - drop * (i == 1 and j == 1))
            for i in (0, 1):
                for j in (0, 1):
                    # From below, −x is to the right.
                    mesh.quad((at(i + 1, j), at(i, j), at(i, j + 1), at(i + 1, j + 1)),
                              crop(self.board[kind], (1 - i) / 2, (1 - j) / 2, (2 - i) / 2, (2 - j) / 2))

        def plain(mesh):
            for x, y in quarters:
                flat(mesh, x, y, "a")

        def stained(mesh):
            # One ring is enough: two alike side by side look printed.
            for quarter in quarters[:2]:
                flat(mesh, *quarter, "a")
            sagging(mesh, *quarters[2], 0.05, "b")
            sagging(mesh, *quarters[3], 0.025, "a")

        def cavity(mesh):
            """The dark above the boards, closed so that nothing else shows."""
            low, high = -0.5 - LAP, 0.5 + LAP
            top = CEILING + 0.5
            mesh.panel("bottom", (low, low, top), (high, high, top), self.dark)
            for side in ("front", "back", "east", "west"):
                face(mesh, side, (low, high), low, (CEILING - LAP, top), self.dark)

        def missing(mesh):
            cavity(mesh)
            mesh.pipe(((-0.1, 0.18, 4.05), (-0.12, 0.2, 3.6), (-0.06, 0.24, 3.2), (-0.08, 0.2, 2.95)), 0.009, self.dark, sides=5)
            mesh.pipe(((0.24, -0.5, 3.68), (0.2, -0.2, 3.42), (0.16, 0.1, 3.4), (0.22, 0.5, 3.7)), 0.012, self.dark, sides=5)
            mesh.pipe(((0.12, -0.3, 4.05), (0.15, -0.26, 3.55), (0.13, -0.3, 3.3)), 0.007, self.steel, sides=5)

        def hanging(mesh):
            cavity(mesh)
            flat(mesh, *quarters[0], "a")
            flat(mesh, *quarters[2], "b")
            # Held by one corner of the grid, turned by its own weight.
            corners = [(0.03, 0.03, 3.6), (0.25, 0.31, 3.3), (0.12, 0.45, 2.98), (-0.1, 0.17, 3.28)]
            mesh.quad(corners, self.board["b"])
            mesh.quad(corners[::-1], self.board["a"])
            mesh.pipe(((0.3, -0.3, 4.05), (0.28, -0.26, 3.6), (0.33, -0.22, 3.25)), 0.009, self.dark, sides=5)

        def with_grid(draw, size=1.0):
            """The bars at the low edges of every board; those at the high edges belong to the next piece."""
            def both(mesh):
                draw(mesh)
                z = CEILING - 0.006
                for i in range(round(size * 2)):
                    at = -size / 2 + i * 0.5
                    mesh.panel("bottom", (at - 0.012, -size / 2, z), (at + 0.012, size / 2, z), self.enamel)
                    mesh.panel("bottom", (-size / 2, at - 0.012, z), (size / 2, at + 0.012, z), crop(self.enamel, 0, 0.3, 1, 0.5))
            return both

        for name, draw in (("ceiling_tile_a", plain), ("ceiling_tile_b", stained),
                           ("ceiling_tile_missing", missing), ("ceiling_tile_hanging", hanging)):
            self.make(name, (2, 2), WALL_HEIGHT, with_grid(draw))
        self.make("ceiling_tile_half_a", (1, 1), WALL_HEIGHT, with_grid(lambda mesh: flat(mesh, -0.25, -0.25, "a"), 0.5))

    # -- fittings

    def fixtures(self):
        def housing(mesh, rect):
            z = TUBE_Z
            mesh.box((-0.65, -0.045, z + 0.025), (0.65, 0.045, CEILING), dict.fromkeys(("front", "back", "east", "west", "bottom"), rect))
            for s in (-1, 1):
                # A wing of the reflector, seen from below and from outside.
                inner, outer = (s * 0.045, z + 0.045), (s * 0.13, z + 0.005)
                below = [(-0.65 * s, *outer), (0.65 * s, *outer), (0.65 * s, *inner), (-0.65 * s, *inner)]
                mesh.quad(below, rect)
                mesh.quad(below[::-1], self.steel)
                # The sockets on either side of the slot for the tube.
                mesh.box((s * 0.625 - 0.022, -0.028, z - 0.035), (s * 0.625 + 0.022, 0.028, z + 0.03), rect)

        def dead(mesh):
            housing(mesh, self.guard)
            # Wide enough to hide the unlit bar that lights.ts leaves there.
            for a, b, rect in ((-0.6, -0.5, self.dark), (-0.5, 0.52, self.enamel), (0.52, 0.6, self.dark)):
                mesh.pipe(((a, 0, TUBE_Z), (b, 0, TUBE_Z)), 0.035, rect)

        self.make("tube_fixture", (3, 1), WALL_HEIGHT, lambda mesh: housing(mesh, self.enamel))
        self.make("tube_fixture_dead", (3, 1), WALL_HEIGHT, dead)

    def curtain(self, mesh, side, out, bottom, top, pitch=0.15):
        """Shutter slats 2 m wide, each leaning out at its foot."""
        count = round((top - bottom) / pitch)
        for i in range(count):
            z = bottom + i * (top - bottom) / count
            foot, head = z + 0.02, z + (top - bottom) / count
            for a in (-1, 0):
                # The halves are mirrored and start at different heights, or the rust would show that they repeat.
                v = (i * pitch + 0.37 * (a == 0)) % 0.84
                left, right = (0, 1) if a else (1, 0)
                at = lambda across, up, o: spot(side, across, o, up)
                mesh.quad((at(a, foot, out + 0.018), at(a + 1, foot, out + 0.018), at(a + 1, head, out), at(a, head, out)),
                          crop(self.slats, left, 0.85 - v, right, 0.98 - v))
                mesh.quad((at(a, z, out), at(a + 1, z, out), at(a + 1, foot, out + 0.018), at(a, foot, out + 0.018)),
                          crop(self.slats, left, 0.98 - v, right, 1 - v))

    def shutters(self):
        rim = ("front", "top", "bottom", "east", "west")

        def shop(bottom):
            def draw(mesh):
                self.curtain(mesh, "front", FACE + 0.02, bottom + 0.05, 2.9)
                mesh.box((-1, FACE, bottom), (1, FACE + 0.05, bottom + 0.05), dict.fromkeys(rim, self.steel))
                mesh.box((-1.06, FACE, 2.9), (1.06, FACE + 0.09, 3.2), dict.fromkeys(rim, crop(self.slats, 0, 0, 1, 0.3)))
                for s in (-1, 1):
                    mesh.box((s * 1.03 - 0.03, FACE, 0), (s * 1.03 + 0.03, FACE + 0.06, 2.9), dict.fromkeys(("front", "east", "west"), self.guard))
            return draw
        self.make("shutter_closed", (4, 1), 3.2, shop(0), gap=0)

        def jammed(mesh):
            """Stuck a hand's breadth above the floor. The wall itself shows under it: nothing here may look like a way
            through, since players hide and crawl."""
            foot, low = 0.3, 0.1
            shop(foot)(mesh)
            # Somebody pried at it: the last slats hang down to one side, with the rail bent along their edge.
            at = lambda across, up, out: spot("front", across, FACE + out, up)
            mesh.quad((at(-1, low, 0.03), at(0.35, foot - 0.06, 0.055), at(0.35, foot, 0.03), at(-1, foot, 0.02)), crop(self.slats, 0, 0.5, 1, 0.68))
            mesh.quad((at(-1, low - 0.045, 0.035), at(0.35, foot - 0.1, 0.06), at(0.35, foot - 0.05, 0.065), at(-1, low, 0.04)), self.enamel)
            # A bar across it all, padlocked in the middle; dark, to stand out from slats that the torch turns white.
            iron = crop(self.tarmac, 0.1, 0.1, 0.9, 0.2)
            block(mesh, "front", (-1.04, 1.04), (FACE + 0.045, FACE + 0.06), (0.98, 1.05), dict.fromkeys(rim, iron))
            block(mesh, "front", (-0.08, 0.08), (FACE + 0.06, FACE + 0.068), (0.93, 1.1), dict.fromkeys(rim, self.guard))
            block(mesh, "front", (-0.045, 0.045), (FACE + 0.066, FACE + 0.095), (0.83, 0.94), dict.fromkeys(rim, self.dark))
            mesh.pipe([at(a, up, 0.08) for a, up in ((-0.028, 0.93), (-0.028, 0.985), (0.028, 0.985), (0.028, 0.93))], 0.007, self.dark, sides=5)
        self.make("shutter_half", (4, 1), 3.2, jammed, gap=0.3)

        def gate(mesh):
            for side in ("front", "back"):
                self.curtain(mesh, side, 0.005, 0.08, WALL_HEIGHT, pitch=0.176)
            mesh.box((-1, -0.035, 0), (1, 0.035, 0.08), dict.fromkeys(("front", "back", "top", "bottom"), self.steel))
        self.make("gate_shutter", (4, 1), WALL_HEIGHT, gate)

        def lintel(length):
            """What hangs over an opening: a boxed-in shutter, rolled up, with its last slats showing."""
            def draw(mesh):
                bottom = 2.95
                for i in range(max(1, round(length))):
                    a = -length / 2 + i
                    b = min(a + 1, length / 2)
                    for side in ("front", "back"):
                        face(mesh, side, (a - LAP, b + LAP), 0.262, (bottom, WALL_HEIGHT), crop(self.plaster["b"], 0, 0.02, b - a, 0.29))
                ends = (-length / 2 - LAP, length / 2 + LAP)
                mesh.panel("bottom", (ends[0], -0.262, bottom), (ends[1], 0.262, bottom), self.dark)
                for side in ("front", "back"):
                    block(mesh, side, ends, (0.25, 0.28), (bottom - 0.04, bottom + 0.03), dict.fromkeys(("front", "back", "top", "bottom"), self.steel))
                mesh.box((ends[0], -0.02, bottom - 0.14), (ends[1], 0.02, bottom), dict.fromkeys(("front", "back", "bottom"), crop(self.slats, 0, 0.4, 1, 0.54)))
            return draw
        self.make("shopfront_frame", (4, 1), WALL_HEIGHT, lintel(2.0))
        self.make("shopfront_frame_half", (1, 1), WALL_HEIGHT, lintel(0.5))

    def exit(self):
        out = Atlas("kit_out", 256)
        view = out.add("view", way_out(), 0.95)
        steel = out.add("steel", fill(230, 16, 0x050606), 0.8)

        def doorway(mesh):
            """It has to read as open: whoever stands before it is out. The shutter before it is what shuts."""
            face(mesh, "front", (-1, 1), FACE + 0.02, (0, 2.3), view)
            for s in (-1, 1):
                # The leaves, folded back.
                block(mesh, "front", (s * 1.02 - 0.05, s * 1.02 + 0.05), (FACE, FACE + 0.09), (0, 2.35), dict.fromkeys(("front", "east", "west"), steel))
            block(mesh, "front", (-1.07, 1.07), (FACE, FACE + 0.09), (2.3, 2.38), dict.fromkeys(("front", "bottom", "top"), crop(steel, 0, 0, 1, 0.1)))
        self.make("exit_door", (4, 1), 2.38, doorway, out.material(emission=1.0))

        for name, lit in (("exit_sign", True), ("exit_sign_dead", False)):
            atlas = Atlas("kit_sign" if lit else "kit_sign_dead", 256)
            words = atlas.add("words", exit_picture(lit), 0.5)
            case = atlas.add("case", fill(16, 16, 0x050505), 0.7)
            rects = {"front": words, **dict.fromkeys(("back", "east", "west", "top", "bottom"), case)}
            self.make(name, (2, 1), 2.92, lambda mesh: mesh.box((-0.59, FACE, 2.48), (0.59, FACE + 0.06, 2.92), rects),
                      atlas.material(emission=1.7 if lit else 0.0))

    def breaker(self):
        """What has to be found. Its middle is at chest height, and its lever is as large as a forearm.
        `client/src/render/breakerBoxes.ts` puts the light in the lamp and along the edge; the sizes are the same there."""
        low, high, wide, deep = 0.9, 1.8, 0.3, 0.12
        rim = ("front", "top", "bottom", "east", "west")

        def box(on):
            def draw(mesh):
                mesh.box((-wide, FACE, low), (wide, FACE + deep, high), dict.fromkeys(rim, self.casing), bevel=0.012)
                # The lid leaves room on the onlooker's right for the lever.
                block(mesh, "front", (-0.27, 0.13), (FACE + deep, FACE + deep + 0.012), (0.96, 1.6), {**dict.fromkeys(rim, self.casing), "front": self.lid})
                # A pilot lamp in a dark collar, over the lid.
                block(mesh, "front", (-0.135, -0.005), (FACE + deep, FACE + deep + 0.012), (1.635, 1.765), dict.fromkeys(rim, self.black))
                block(mesh, "front", (-0.12, -0.02), (FACE + deep + 0.012, FACE + deep + 0.03), (1.65, 1.75), dict.fromkeys(rim, self.bulb[on]))
                # The slot that the lever moves in, and its pivot.
                block(mesh, "front", (0.175, 0.265), (FACE + deep, FACE + deep + 0.01), (1.0, 1.7), dict.fromkeys(rim, self.black))
                block(mesh, "front", (0.185, 0.255), (FACE + deep + 0.01, FACE + deep + 0.04), (1.31, 1.39), dict.fromkeys(rim, self.casing))
                way = 1 if on else -1
                at = lambda across, out, up: spot("front", across, FACE + deep + out, up)
                mesh.pipe((at(0.22, 0.03, 1.35), at(0.22, 0.055, 1.35 + way * 0.2)), 0.016, self.casing, sides=6)
                mesh.pipe((at(0.22, 0.052, 1.35 + way * 0.17), at(0.22, 0.066, 1.35 + way * 0.33)), 0.03, self.grip, sides=8)
                # Up to the ceiling.
                for across in (-0.14, 0.06):
                    mesh.pipe((at(across, 0.04 - deep, high - 0.02), at(across, 0.04 - deep, WALL_HEIGHT)), 0.018, self.casing, sides=6)
                block(mesh, "front", (-0.2, 0.12), (FACE, FACE + 0.07), (2.6, 2.64), dict.fromkeys(rim, self.casing))
            return draw
        for name, on in (("breaker_box", False), ("breaker_box_on", True)):
            self.make(name, (1, 1), WALL_HEIGHT, box(on), self.tiles_material, gap=0, overhang=0.23)

    def covers(self):
        """Something to hide behind in the cells that one can hide in. People walk through it, so there is nothing
        solid about it, and it ends well above the floor. The client makes it sway: whatever is lower moves more.
        Each is a cell wide and hangs from a rail along the front of the cell; the wall is behind."""
        atlas = Atlas("kit_cover", 512)
        picture, rough, hides = strip_plastic()
        plastic = atlas.add("plastic", picture, rough, alpha=hides)
        picture, rough, hides = tarpaulin()
        cloth = atlas.add("cloth", picture, rough, alpha=hides)
        rust = atlas.add("rail", *metal("rail", 0x3F4544, 128, 24, rust=0.6))
        material = atlas.material(transparent=True)
        top, foot, out = 2.12, 0.3, 0.17

        def rail(mesh):
            mesh.box((-0.25 - LAP, out - 0.02, top), (0.25 + LAP, out + 0.02, top + 0.04), dict.fromkeys(("front", "back", "top", "bottom"), rust))
            mesh.box((-0.008, out - 0.008, top + 0.04), (0.008, out + 0.008, WALL_HEIGHT), dict.fromkeys(("front", "back", "east", "west"), rust))

        def strips(mesh):
            rail(mesh)
            # Two to a cell, wide and limp: each is bowed across, wanders on its way down and curls at its foot, where it
            # is torn at a slant. Straight narrow ones looked like bars.
            for x, turn, low, tear, sway in ((-0.127, 0.22, 0.3, 0.16, 1), (0.12, -0.3, 0.46, -0.13, -1)):
                rows = []
                for k in range(7):
                    share = k / 6
                    row = []
                    for i in range(4):
                        u = i / 1.5 - 1
                        foot_here = low + max(0, tear * u) + (0.05 if i == 1 else 0)
                        wander = sway * (0.018 * np.sin(4.2 * share) + 0.035 * share**3)
                        row.append((
                            x + u * 0.104 * (1 - 0.12 * share) + wander,
                            out + 0.02 * (1 - u * u) + u * np.sin(turn) * 0.1 * (0.3 + 0.7 * share) - sway * 0.035 * share**4,
                            top - (top - foot_here) * share,
                        ))
                    rows.append(row)
                mesh.cloth(rows, plastic)
        self.make("cover_strips", (1, 1), WALL_HEIGHT, strips, material, gap=0.27, passable=True)

        def sheet(mesh):
            rail(mesh)
            # One hook at either end and slack between them; folds that meet those of the next one, deeper lower down.
            rows = []
            for k in range(6):
                share = k / 5
                row = []
                for i in range(9):
                    u = i / 8
                    y = out + (0.012 + 0.04 * share) * np.sin(2 * np.pi * u) + 0.015 * share * np.sin(4 * np.pi * u + 1) - 0.015 * share * np.sin(1)
                    head = top - 0.07 * np.sin(np.pi * u)
                    hem = foot + (0.0, 0.05, 0.02, 0.09, 0.13, 0.06, 0.1, 0.03, 0.0)[i]
                    row.append((-0.25 + 0.5 * u, y, head - (head - hem) * share))
                rows.append(row)
            mesh.cloth(rows, crop(cloth, 0, 0, 0.5, 1))
        self.make("cover_sheet", (1, 1), WALL_HEIGHT, sheet, material, gap=0.3, passable=True)

    def railing(self):
        def draw(mesh):
            for z in (0.55, 0.8, 1.05):
                mesh.pipe(((-0.5 - LAP, 0, z), (0.5 + LAP, 0, z)), 0.026 if z > 1 else 0.012, self.steel, sides=6)
            mesh.pipe(((0, 0, 0), (0, 0, 1.05)), 0.022, self.steel, sides=6)
            mesh.box((-0.06, -0.06, 0), (0.06, 0.06, 0.015), self.steel)
        self.make("railing", (2, 1), 1.08, draw)


def main():
    reset_scene()
    kit = Kit()
    for part in (kit.walls, kit.floors, kit.ceilings, kit.fixtures, kit.shutters, kit.exit, kit.breaker, kit.covers, kit.railing):
        part()
    print("exported", export_pack(out_path()))


main()
