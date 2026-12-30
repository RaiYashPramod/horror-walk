"""Words as pictures, in the fonts that come with Blender, which cover Latin and Devanagari.

    mask = lettering("EXIT", 40)     # 1 inside the letters, top row first; 40 px high, as wide as it needs to be
"""
import bpy
import numpy as np

_SHORT_I = "\u093f"
_VIRAMA = "\u094d"
_NUKTA = "\u093c"
_OVERSAMPLE = 4


def _visual_order(text):
    """Blender draws letters in the order they are stored, but Devanagari's short i stands before its consonant.
    Conjuncts are not joined up: a virama stays visible."""
    out = []
    for letter in text:
        if letter != _SHORT_I:
            out.append(letter)
            continue
        at = len(out) - 1
        while at > 0 and (out[at] == _NUKTA or out[at - 1] == _VIRAMA):
            at -= 1 if out[at] == _NUKTA else 2
        out.insert(max(at, 0), letter)
    return "".join(out)


def lettering(text, height):
    """The letters of one line, cropped to their edges, with smooth outlines."""
    curve = bpy.data.curves.new("lettering", "FONT")
    curve.body = _visual_order(text)
    obj = bpy.data.objects.new("lettering", curve)
    bpy.context.scene.collection.objects.link(obj)
    drawn = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    mesh = drawn.to_mesh()
    mesh.calc_loop_triangles()
    points = np.array([v.co[:2] for v in mesh.vertices])
    triangles = [list(t.vertices) for t in mesh.loop_triangles]
    drawn.to_mesh_clear()
    bpy.data.objects.remove(obj)
    bpy.data.curves.remove(curve)

    low, high = points.min(axis=0), points.max(axis=0)
    step = (high[1] - low[1]) / (height * _OVERSAMPLE)
    width = max(1, round((high[0] - low[0]) / step / _OVERSAMPLE))
    points = np.stack([(points[:, 0] - low[0]) / step, (high[1] - points[:, 1]) / step], axis=1)
    mask = np.zeros((height * _OVERSAMPLE, width * _OVERSAMPLE), dtype=bool)
    for corners in points[triangles]:
        x0, y0 = np.maximum(np.floor(corners.min(axis=0)).astype(int), 0)
        x1, y1 = np.ceil(corners.max(axis=0)).astype(int) + 1
        part = mask[y0:y1, x0:x1]
        y, x = np.mgrid[y0 : y0 + part.shape[0], x0 : x0 + part.shape[1]] + 0.5
        sides = [(b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) for a, b in zip(corners, np.roll(corners, -1, axis=0))]
        part |= np.all([s >= 0 for s in sides], axis=0) | np.all([s <= 0 for s in sides], axis=0)
    return mask.reshape(height, _OVERSAMPLE, width, _OVERSAMPLE).mean(axis=(1, 3))
