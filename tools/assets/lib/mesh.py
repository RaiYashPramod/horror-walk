"""Boxes, panels and pipes, gathered into one mesh whose faces show rectangles of an atlas.

    mesh = MeshBuilder()
    mesh.box((-0.5, -0.25, 0), (0.5, 0.25, 3.6), {"front": plaster, "back": plaster}, bevel=0.01)
    obj = mesh.build("wall_panel_a", material)

A rectangle is what `Atlas.add` returned. On every side its picture stands upright and reads from left to right for
someone who looks at that side from outside.
"""
from math import cos, pi, sin

import bmesh
import bpy
from mathutils import Vector

# side: (which way it faces, what its onlooker has to the right, what they have above)
SIDES = {
    "front": ((0, 1, 0), (-1, 0, 0), (0, 0, 1)),
    "back": ((0, -1, 0), (1, 0, 0), (0, 0, 1)),
    "east": ((1, 0, 0), (0, 1, 0), (0, 0, 1)),
    "west": ((-1, 0, 0), (0, -1, 0), (0, 0, 1)),
    "top": ((0, 0, 1), (1, 0, 0), (0, 1, 0)),
    "bottom": ((0, 0, -1), (-1, 0, 0), (0, 1, 0)),
}
SIDES = {side: tuple(Vector(v) for v in axes) for side, axes in SIDES.items()}


def _across(rect, u, v):
    u0, v0, u1, v1 = rect
    return (u0 + (u1 - u0) * u, v0 + (v1 - v0) * v)


class MeshBuilder:
    def __init__(self):
        self._bm = bmesh.new()
        self._uv = self._bm.loops.layers.uv.new("UVMap")

    def box(self, low, high, rects, *, bevel=0.0):
        """A box between two corners. `rects` is one rectangle for all sides, or side → rectangle: a side that is
        left out is not made, which is how to save the faces nobody sees. `bevel` cuts the edges off that far in."""
        if not isinstance(rects, dict):
            rects = dict.fromkeys(SIDES, rects)
        low, high = Vector(low), Vector(high)
        size = high - low
        verts = {}

        def vert(corner):
            key = tuple(corner)
            if key not in verts:
                verts[key] = self._bm.verts.new(corner)
            return verts[key]

        faces = []
        for side, (out, right, up) in SIDES.items():
            if side not in rects:
                continue
            corners = [Vector([high[i] if d[i] > 0 else low[i] for i in range(3)]) for d in (
                out - right - up, out + right - up, out + right + up, out - right + up)]
            faces.append(self._bm.faces.new([vert(c) for c in corners]))
        if bevel:
            edges = [e for e in dict.fromkeys(e for f in faces for e in f.edges) if len(e.link_faces) == 2]
            made = bmesh.ops.bevel(
                self._bm, geom=edges, offset=bevel, offset_type="OFFSET", segments=1, profile=0.5, affect="EDGES")
            # The faces that were there lose their edges but live on; the strips come on top.
            faces = [f for f in dict.fromkeys([*faces, *made["faces"]]) if f.is_valid]
        for face in faces:
            face.normal_update()
            # A cut edge belongs to two sides alike; the first of them in `SIDES` gets it on every run.
            side = max((s for s in SIDES if s in rects), key=lambda s: round(face.normal.dot(SIDES[s][0]), 3))
            _, right, up = SIDES[side]
            for loop in face.loops:
                at = loop.vert.co - (low + high) / 2
                u = at.dot(right) / abs(size.dot(right)) + 0.5
                v = at.dot(up) / abs(size.dot(up)) + 0.5
                loop[self._uv].uv = _across(rects[side], u, v)

    def panel(self, side, low, high, rect):
        """Just one side of a box: two triangles."""
        self.box(low, high, {side: rect})

    def quad(self, corners, rect):
        """A slanted face. Its corners go around from the onlooker's bottom left: bottom right, top right, top left."""
        face = self._bm.faces.new([self._bm.verts.new(c) for c in corners])
        for loop, (u, v) in zip(face.loops, ((0, 0), (1, 0), (1, 1), (0, 1))):
            loop[self._uv].uv = _across(rect, u, v)

    def cloth(self, rows, rect):
        """Something thin through a grid of points, seen from both sides and shaded as one smooth surface. `rows` go
        from the top down, each from left to right for someone on the side that has the picture the right way round."""
        down, across = len(rows) - 1, len(rows[0]) - 1
        for back in (False, True):
            verts = [[self._bm.verts.new(p) for p in row] for row in rows]
            for j in range(down):
                for i in range(across):
                    corners = ((j + 1, i), (j + 1, i + 1), (j, i + 1), (j, i))
                    corners = corners[::-1] if back else corners
                    face = self._bm.faces.new([verts[r][c] for r, c in corners])
                    face.smooth = True
                    for loop, (r, c) in zip(face.loops, corners):
                        loop[self._uv].uv = _across(rect, c / across, 1 - r / down)

    def pipe(self, points, radius, rect, *, sides=8):
        """A round pipe along `points`, mitred at the bends and closed at both ends. The rectangle goes around it
        once, and along it from the first point to the last."""
        points = [Vector(p) for p in points]
        ways = [(b - a).normalized() for a, b in zip(points, points[1:])]
        first = ways[0].orthogonal().normalized()
        second = ways[0].cross(first)
        ring = [points[0] + (first * cos(2 * pi * i / sides) + second * sin(2 * pi * i / sides)) * radius
                for i in range(sides)]
        rings = [ring]
        for i, way in enumerate(ways):
            # Slide the ring along to the plane that halves the bend, or that ends the pipe.
            plane = way + ways[i + 1] if i + 1 < len(ways) else way
            ring = [p + way * ((points[i + 1] - p).dot(plane) / way.dot(plane)) for p in ring]
            rings.append(ring)

        lengths = [0.0]
        for a, b in zip(points, points[1:]):
            lengths.append(lengths[-1] + (b - a).length)
        verts = [[self._bm.verts.new(p) for p in ring] for ring in rings]
        for r in range(len(ways)):
            for i in range(sides):
                j = (i + 1) % sides
                face = self._bm.faces.new((verts[r][i], verts[r][j], verts[r + 1][j], verts[r + 1][i]))
                face.smooth = True
                v0, v1 = (lengths[k] / lengths[-1] for k in (r, r + 1))
                for loop, (u, v) in zip(face.loops, ((i, v0), (i + 1, v0), (i + 1, v1), (i, v1))):
                    loop[self._uv].uv = _across(rect, u / sides, v)
        for face in (self._bm.faces.new(verts[0][::-1]), self._bm.faces.new(verts[-1])):
            for loop in face.loops:
                loop[self._uv].uv = _across(rect, 0.5, 0.5)

    def build(self, name, material):
        """The finished object, in the scene, with its origin where the coordinates had theirs."""
        mesh = bpy.data.meshes.new(name)
        self._bm.to_mesh(mesh)
        self._bm.free()
        mesh.materials.append(material)
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.scene.collection.objects.link(obj)
        return obj
