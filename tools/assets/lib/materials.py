"""Procedural pictures and the atlas that holds all of a pack's.

    atlas = Atlas("kit", 1024)
    tiles = atlas.add("floor_a", colour, roughness)   # arrays, top row first; gives back a UV rectangle
    ...build meshes with those rectangles...
    material = atlas.material()                       # once; every piece of the pack can use it

Colours are sRGB in 0..1. Everything random comes from a name, so that a picture never changes by itself.
"""
import bpy
import numpy as np

from lib.common import seed

# Tiles are repeated outward this far, or neighbours would bleed into each other in the small mipmaps.
GUTTER = 8


def noise(name, height, width, cells, octaves=4, wrap=True):
    """Soft fractal noise in 0..1. `cells` is (down, across) at the coarsest; with `wrap` it repeats without a seam."""
    gen = np.random.default_rng(seed(name))
    total = np.zeros((height, width))
    weight = 0.0
    for octave in range(octaves):
        down, across = (max(1, int(c)) << octave for c in cells)
        grid = gen.random((down + 1, across + 1))
        if wrap:
            grid[-1], grid[:, -1] = grid[0], grid[:, 0]
        y = np.arange(height) * down / height
        x = np.arange(width) * across / width
        yi, xi = y.astype(int), x.astype(int)
        ty, tx = y - yi, x - xi
        ty, tx = (ty * ty * (3 - 2 * ty))[:, None], (tx * tx * (3 - 2 * tx))[None, :]
        top = grid[np.ix_(yi, xi)] * (1 - tx) + grid[np.ix_(yi, xi + 1)] * tx
        low = grid[np.ix_(yi + 1, xi)] * (1 - tx) + grid[np.ix_(yi + 1, xi + 1)] * tx
        total += (top * (1 - ty) + low * ty) * 0.5**octave
        weight += 0.5**octave
    return total / weight


def grain(name, height, width):
    """A different number in 0..1 for every pixel."""
    return np.random.default_rng(seed(name)).random((height, width))


def smoothstep(low, high, x):
    t = np.clip((x - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def fill(height, width, colour):
    """A plain picture of one sRGB colour, such as 0x8a9094."""
    rgb = [(colour >> shift & 255) / 255 for shift in (16, 8, 0)]
    return np.tile(np.array(rgb), (height, width, 1))


def mix(picture, colour, mask):
    """`colour`, a number or a picture, over `picture` wherever `mask` is 1."""
    if isinstance(colour, int):
        colour = fill(*picture.shape[:2], colour)
    return picture + (colour - picture) * mask[..., None]


def grout(height, width, down, across, half):
    """1 on the joints of `down` x `across` tiles, `half` a joint wide at the picture's edges, so pieces join up."""
    y = np.minimum(np.arange(height) % (height / down), (height / down) - np.arange(height) % (height / down) - 1)
    x = np.minimum(np.arange(width) % (width / across), (width / across) - np.arange(width) % (width / across) - 1)
    return ((y[:, None] < half) | (x[None, :] < half)).astype(float)


STENCIL = {
    "L": ("#....", "#....", "#....", "#....", "#....", "#....", "#####"),
    "1": ("..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."),
}


def stencil(picture, text, top, left, dot, colour=0x2A3A40):
    """Letters painted through a stencil, for reading from the front."""
    mask = np.zeros(picture.shape[:2])
    for i, letter in enumerate(text):
        shape = np.array([[c == "#" for c in row] for row in STENCIL[letter]], dtype=float)
        shape = np.kron(shape, np.ones((dot, dot)))
        x = left + i * 6 * dot
        mask[top : top + shape.shape[0], x : x + shape.shape[1]] = shape
    worn = smoothstep(0.2, 0.35, noise("stencil/worn", *mask.shape, (30, 8), octaves=3))
    return mix(picture, colour, mask * worn * 0.85)


def crop(rect, left, top, right, bottom):
    """A part of an atlas rectangle, in shares of its width from the left and of its height from the top."""
    u0, v0, u1, v1 = rect
    return (u0 + (u1 - u0) * left, v1 - (v1 - v0) * bottom, u0 + (u1 - u0) * right, v1 - (v1 - v0) * top)


class Atlas:
    """Fills rows from the top, in the order tiles are added: add the tallest first to waste the least."""

    def __init__(self, name, size):
        self.name = name
        self.size = size
        self._colour = np.zeros((size, size, 3))
        self._orm = np.ones((size, size, 3)) * (1, 1, 0)
        self._alpha = np.ones((size, size))
        self._x = self._y = self._row = 0

    def add(self, name, colour, roughness=0.9, metalness=0.0, alpha=1.0):
        """Returns (u0, v0, u1, v1) with v upward, as mesh.py takes it. The last three may be pictures or numbers.
        `alpha` only shows in a `transparent` material."""
        height, width = colour.shape[:2]
        w, h = width + 2 * GUTTER, height + 2 * GUTTER
        if self._x + w > self.size:
            self._x, self._y, self._row = 0, self._y + self._row, 0
        if self._x + w > self.size or self._y + h > self.size:
            raise ValueError(f"no room for {name} ({width}x{height}) in the {self.size} px atlas {self.name}")
        x, y = self._x, self._y
        self._x += w
        self._row = max(self._row, h)

        orm = np.stack([np.broadcast_to(c, (height, width)) for c in (1.0, roughness, metalness)], axis=-1)
        pad = ((GUTTER, GUTTER), (GUTTER, GUTTER), (0, 0))
        self._colour[y : y + h, x : x + w] = np.pad(colour, pad, mode="edge")
        self._orm[y : y + h, x : x + w] = np.pad(orm, pad, mode="edge")
        self._alpha[y : y + h, x : x + w] = np.pad(np.broadcast_to(alpha, (height, width)), GUTTER, mode="edge")
        x, y, s = x + GUTTER, y + GUTTER, self.size
        return (x / s, 1 - (y + height) / s, (x + width) / s, 1 - y / s)

    def _image(self, suffix, rgb, colourspace, alpha=None):
        image = bpy.data.images.new(f"{self.name}_{suffix}", self.size, self.size, alpha=alpha is not None)
        image.colorspace_settings.name = colourspace
        rgba = np.ones((self.size, self.size, 4), dtype=np.float32)
        # Blender's first row is the bottom one.
        rgba[..., :3] = np.clip(rgb, 0, 1)[::-1]
        if alpha is not None:
            rgba[..., 3] = np.clip(alpha, 0, 1)[::-1]
        image.pixels.foreach_set(rgba.ravel())
        image.pack()
        return image

    def material(self, *, emission=0.0, transparent=False):
        """The one material that shows this atlas. Call it once all tiles are in.

        With `emission` the colours also shine by themselves, that many times as bright: black does not shine. With
        `transparent` what lies behind shows through wherever `alpha` was below 1."""
        material = bpy.data.materials.new(self.name)
        # The backs of faces are never seen, and drawing them would cost phones twice.
        material.use_backface_culling = True
        nodes, links = material.node_tree.nodes, material.node_tree.links
        surface = nodes["Principled BSDF"]
        colour = nodes.new("ShaderNodeTexImage")
        colour.image = self._image("colour", self._colour, "sRGB", self._alpha if transparent else None)
        links.new(colour.outputs["Color"], surface.inputs["Base Color"])
        if emission:
            links.new(colour.outputs["Color"], surface.inputs["Emission Color"])
            surface.inputs["Emission Strength"].default_value = emission
        if transparent:
            links.new(colour.outputs["Alpha"], surface.inputs["Alpha"])
            material.surface_render_method = "BLENDED"
        # glTF keeps roughness in green and metalness in blue; the exporter knows it by this arrangement.
        orm = nodes.new("ShaderNodeTexImage")
        orm.image = self._image("orm", self._orm, "Non-Color")
        split = nodes.new("ShaderNodeSeparateColor")
        links.new(orm.outputs["Color"], split.inputs["Color"])
        links.new(split.outputs["Green"], surface.inputs["Roughness"])
        links.new(split.outputs["Blue"], surface.inputs["Metallic"])
        return material
