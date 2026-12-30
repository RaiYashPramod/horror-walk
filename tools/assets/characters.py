"""The people and what hunts them: `player`, first-person `hands` and `entity`, rigged and animated.

Shapes are distance fields, blended where limbs meet, turned into triangles and thinned out. Weights come from how near
a vertex is to each bone it may follow: Blender's automatic ones need a solver that gives up without a message on
meshes like these. Movement is computed in armature space, with the feet and the torch hand placed by inverse
kinematics, and written as one key per bone and frame.

x is to a figure's right, y the way it faces, z up. The origin of `hands` is the eye that sees them, not the floor.
"""
import sys
from math import cos, pi, radians, sin, tau
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector

from lib.common import export_pack, out_path, piece, reset_scene, rng
from lib.materials import Atlas, fill, grain, mix, noise, smoothstep

FPS = 30
SIDES = (("l", -1), ("r", 1))
MAX_INFLUENCES = 4


# ---- shapes: each function returns the distance of points `p` (n, 3) from a surface, negative inside

def segment(p, a, b, ra, rb=None):
    """A round bar that may taper."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    way = b - a
    t = np.clip((p - a) @ way / (way @ way), 0, 1)
    return np.linalg.norm(p - a - t[:, None] * way, axis=1) - (ra + ((ra if rb is None else rb) - ra) * t)


def chain(p, points, radii, k=0.02):
    d = segment(p, points[0], points[1], radii[0], radii[1])
    for i in range(1, len(points) - 1):
        d = join(d, segment(p, points[i], points[i + 1], radii[i], radii[i + 1]), k)
    return d


def ellipsoid(p, centre, radii):
    q = (p - centre) / radii
    outer = np.linalg.norm(q, axis=1)
    return outer * (outer - 1) / np.maximum(np.linalg.norm(q / radii, axis=1), 1e-6)


def stack(p, z, rx, ry, cy, ripple=0.0):
    """Oval slices, given at heights `z`, with their middles at y = `cy`. `ripple` swells them where it is positive."""
    at = p[:, 2]
    w, d = np.interp(at, z, rx), np.interp(at, z, ry)
    out = np.hypot(p[:, 0] / w, (p[:, 1] - np.interp(at, z, cy)) / d) - 1 - ripple
    return np.maximum(out * np.minimum(w, d), np.maximum(z[0] - at, at - z[-1]))


def join(a, b, k):
    """Either, with the crease between them filled over about `k` metres."""
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0, 1)
    return b + (a - b) * h - k * h * (1 - h)


def carve(a, b, k):
    return -join(-a, b, k)


def mirrored(p):
    """Both halves at once, for shapes given on the right."""
    return np.column_stack((np.abs(p[:, 0]), p[:, 1:]))


# ---- from shapes to triangles

def surface(shape, low, high, step):
    """The skin of a shape as vertices and quads (`naive surface nets`)."""
    low = np.asarray(low, float)
    n = np.ceil((np.asarray(high, float) - low) / step).astype(int) + 1
    grid = np.stack(np.meshgrid(*(np.arange(k) for k in n), indexing="ij"), axis=-1)
    d = shape(low + grid.reshape(-1, 3) * step).reshape(n)
    cells = n - 1
    total, count = np.zeros((*cells, 3)), np.zeros(cells)
    for axis in range(3):
        u, v = (axis + 1) % 3, (axis + 2) % 3
        for du in (0, 1):
            for dv in (0, 1):
                start = [slice(0, k) for k in cells]
                start[u] = slice(du, du + cells[u])
                start[v] = slice(dv, dv + cells[v])
                end = list(start)
                end[axis] = slice(1, n[axis])
                a, b = d[tuple(start)], d[tuple(end)]
                cut = (a < 0) != (b < 0)
                t = np.where(cut, a / np.where(cut, a - b, 1), 0)
                total[..., axis] += t
                total[..., u] += cut * du
                total[..., v] += cut * dv
                count += cut
    used = count > 0
    index = np.full(cells, -1)
    index[used] = np.arange(used.sum())
    verts = low + (np.argwhere(used) + total[used] / count[used][:, None]) * step

    quads = []
    for axis in range(3):
        u, v = (axis + 1) % 3, (axis + 2) % 3
        inner = [slice(1, k - 1) for k in n]
        inner[axis] = slice(0, n[axis] - 1)
        end = list(inner)
        end[axis] = slice(1, n[axis])
        a, b = d[tuple(inner)] < 0, d[tuple(end)] < 0
        for flip, where in ((False, a & ~b), (True, b & ~a)):
            at = np.argwhere(where)
            at[:, u] += 1
            at[:, v] += 1
            corners = []
            for du, dv in ((1, 1), (0, 1), (0, 0), (1, 0)):
                c = at.copy()
                c[:, u] -= du
                c[:, v] -= dv
                corners.append(index[tuple(c.T)])
            quads.append(np.column_stack(corners[::-1] if flip else corners))
    return verts, np.concatenate(quads)


def thin_out(verts, faces, tris):
    """The same shape in about `tris` triangles."""
    mesh = bpy.data.meshes.new("raw")
    mesh.from_pydata(verts.tolist(), [], faces.tolist())
    obj = bpy.data.objects.new("raw", mesh)
    bpy.context.scene.collection.objects.link(obj)
    modifier = obj.modifiers.new("thin", "DECIMATE")
    modifier.ratio = min(1, tris / sum(len(f) - 2 for f in faces))
    modifier.use_collapse_triangulate = True
    done = obj.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    out = np.array([v.co for v in done.vertices]), [tuple(f.vertices) for f in done.polygons]
    bpy.data.objects.remove(obj)
    bpy.data.meshes.remove(mesh)
    return out


class Body:
    """Gathers the parts of one figure into one skinned mesh."""

    def __init__(self, rig):
        self.rig = rig
        self.verts, self.faces, self.uvs, self.weights = [], [], [], []
        self.tones = []

    def add(self, verts, faces, weights, picture, tone=None):
        """`weights(points)` gives bone → array. `picture(centre, normal)` gives a function from point to UV. `tone`
        is for the entity: see `TONES`."""
        first = len(self.verts)
        verts = np.round(np.asarray(verts, float), 5)
        if tone:
            self.tones.append((first, np.round(np.column_stack(np.broadcast_arrays(*tone(verts), np.zeros(len(verts)))), 3)))
        self.verts += verts.tolist()
        by_bone = weights(verts)
        names = list(by_bone)
        table = np.stack([np.broadcast_to(by_bone[b], len(verts)) for b in names], axis=1).astype(float)
        weakest = np.argsort(-table, axis=1, kind="stable")[:, MAX_INFLUENCES:]
        np.put_along_axis(table, weakest, 0, axis=1)
        table /= table.sum(axis=1, keepdims=True)
        table[table < 0.02] = 0
        table = np.round(table / table.sum(axis=1, keepdims=True), 4)
        for row in table:
            self.weights.append([(b, float(w)) for b, w in zip(names, row) if w > 0])
        for face in faces:
            corners = verts[list(face)]
            normal = np.cross(corners[1] - corners[0], corners[2] - corners[0])
            to_uv = picture(corners.mean(axis=0), normal)
            self.faces.append([first + i for i in face])
            self.uvs += [to_uv(c) for c in corners]

    def shape(self, shape, low, high, step, tris, weights, picture, tone=None):
        self.add(*thin_out(*surface(shape, low, high, step), tris), weights, picture, tone)

    def strand(self, points, sizes, weights, picture, *, sides=5, tone=None):
        """A tapering strip along `points`; `sizes` gives its half width and half thickness at each."""
        points = [Vector(p) for p in points]
        verts, faces = [], []
        for i, (at, (wide, thick)) in enumerate(zip(points, sizes)):
            way = (points[min(i + 1, len(points) - 1)] - points[max(i - 1, 0)]).normalized()
            across = Vector((0, 1, 0)).cross(way).normalized()
            out = way.cross(across)
            verts += [at + across * wide * cos(tau * s / sides) + out * thick * sin(tau * s / sides) for s in range(sides)]
        for i in range(len(points) - 1):
            for s in range(sides):
                a, b = i * sides + s, i * sides + (s + 1) % sides
                faces += [(a, b, b + sides), (a, b + sides, a + sides)]
        for end, turn in ((0, -1), (len(points) - 1, 1)):
            ring = [end * sides + s for s in range(sides)][::turn]
            faces += [(ring[0], ring[s], ring[s + 1]) for s in range(1, sides - 1)]
        self.add([tuple(v) for v in verts], faces, weights, picture, tone)

    def build(self, material):
        name = f"{self.rig.name}_body"
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(self.verts, [], self.faces)
        mesh.shade_smooth()
        mesh.materials.append(material)
        mesh.uv_layers.new(name="UVMap").uv.foreach_set("vector", np.array(self.uvs, dtype=np.float32).ravel())
        if self.tones:
            tones = np.tile(np.array((*PLAIN, 0, 1), dtype=np.float32), (len(self.verts), 1))
            for first, tone in self.tones:
                tones[first : first + len(tone), :3] = tone
            mesh.color_attributes.new(name="tone", type="FLOAT_COLOR", domain="POINT").data.foreach_set("color", tones.ravel())
        # Thinning can fold two faces onto each other, which the exporter minds.
        mesh.validate()
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.scene.collection.objects.link(obj)
        for bone in self.rig.order:
            obj.vertex_groups.new(name=bone)
        for i, row in enumerate(self.weights):
            for bone, weight in row:
                obj.vertex_groups[bone].add([i], weight, "REPLACE")
        obj.parent = self.rig.obj
        obj.modifiers.new("rig", "ARMATURE").object = self.rig.obj


def beside(weights, half_width, blend):
    """Keeps what lies within `half_width(z)` of the middle from following an arm, and what is outside from following
    anything else, or arms would drag the trunk along where they hang close to it."""
    def split(p):
        table = weights(p)
        out = smoothstep(-blend, blend, np.abs(p[:, 0]) - half_width(p[:, 2]))
        for b, w in table.items():
            if b in ARMS:
                table[b] = w * out * (p[:, 0] * dict(SIDES)[b[-1]] > 0)
        arms = sum(w for b, w in table.items() if b in ARMS)
        rest = sum(w for b, w in table.items() if b not in ARMS)
        return {b: w * out / np.maximum(arms, 1e-9) if b in ARMS else w * (1 - out) / rest for b, w in table.items()}
    return split


def flat(rect, low, high):
    """The picture as if projected through the figure: from the front, or from the side where it faces sideways.
    `low` and `high` are the corners (across, up) of what it covers, in metres."""
    def picture(_, normal):
        axis = 1 if abs(normal[0]) > max(abs(normal[1]), abs(normal[2])) else 0

        def to_uv(c):
            u = min(max((c[axis] - low[0]) / (high[0] - low[0]), 0), 1)
            v = min(max((c[2] - low[1]) / (high[1] - low[1]), 0), 1)
            return rect[0] + (rect[2] - rect[0]) * u, rect[1] + (rect[3] - rect[1]) * v
        return to_uv
    return picture


def faces_front(normal):
    """Where a picture made for the front belongs: around the sides it would show again."""
    return normal[1] > abs(normal[0])


# ---- bones and movement

def turn(a, b, c, up):
    """The far end of a bone swings `a` degrees forward and `b` to the right, then all turns `c` to the right."""
    s = 1 if up else -1
    return (Matrix.Rotation(-radians(c), 3, "Z") @ Matrix.Rotation(s * radians(b), 3, "Y") @ Matrix.Rotation(-s * radians(a), 3, "X"))


class Rig:
    """An armature, and poses for it: rotations in the figure's own axes, each on top of the parent bone's."""

    def __init__(self, name, bones):
        """`bones`: name → (parent, head, tail), parents first."""
        self.name = name
        self.bones = {b: (parent, Vector(head), Vector(tail)) for b, (parent, head, tail) in bones.items()}
        self.order = list(bones)
        data = bpy.data.armatures.new(name)
        self.obj = bpy.data.objects.new(name, data)
        bpy.context.scene.collection.objects.link(self.obj)
        bpy.context.view_layer.objects.active = self.obj
        bpy.ops.object.mode_set(mode="EDIT")
        for b, (parent, head, tail) in self.bones.items():
            bone = data.edit_bones.new(b)
            bone.head, bone.tail = head, tail
            bone.parent = data.edit_bones[parent] if parent else None
        bpy.ops.object.mode_set(mode="OBJECT")
        self.rest = {b: data.bones[b].matrix_local.to_3x3() for b in self.order}
        self.obj.animation_data_create()

    def near(self, *names, power=5):
        """Weights that favour the nearest of some bones."""
        def weights(p):
            return {b: (np.maximum(segment(p, *self.bones[b][1:], 0), 0) + 0.008) ** -float(power) for b in names}
        return weights

    def solve(self, angles, lift=(0, 0, 0), limbs=()):
        """Local rotations for a pose, and the root's shift.

        `angles`: bone → (a, b, c) as in `turn`. `limbs`: (upper, lower, end, where the end's joint goes, which way the
        middle joint points, the end's own rotation), laid out by inverse kinematics.
        """
        local, world, at = {}, {}, {}
        limbs = {limb[0]: limb for limb in limbs}
        placed = {}
        for b in self.order:
            parent, head, tail = self.bones[b]
            base = world[parent] if parent else Matrix.Identity(3)
            at[b] = at[parent] + base @ (head - self.bones[parent][1]) if parent else head + Vector(lift)
            if b in limbs:
                _, lower, end, goal, knee, facing = limbs[b]
                placed.update(self._limb(b, lower, end, at[b], Vector(goal), Vector(knee), facing))
            if b in placed:
                world[b] = placed[b]
                local[b] = base.inverted() @ world[b]
            else:
                local[b] = turn(*angles.get(b, (0, 0, 0)), (tail - head).z > -1e-6)
                world[b] = base @ local[b]
        self.at, self.world = at, world
        turns = {b: (self.rest[b].inverted() @ local[b] @ self.rest[b]).to_quaternion() for b in self.order}
        return turns, self.rest[self.order[0]].inverted() @ Vector(lift)

    def _limb(self, upper, lower, end, start, goal, knee, facing):
        first = self.bones[lower][1] - self.bones[upper][1]
        second = self.bones[end][1] - self.bones[lower][1]
        way = goal - start
        far = min(way.length, (first.length + second.length) * 0.999)
        way.normalize()
        side = (knee - way * knee.dot(way)).normalized()
        along = (first.length**2 - second.length**2 + far**2) / (2 * far)
        middle = way * along + side * max(first.length**2 - along**2, 0) ** 0.5
        hinge = way.cross(side)

        def frame(way, hinge):
            way = way.normalized()
            hinge = (hinge - way * hinge.dot(way)).normalized()
            return Matrix((way, hinge, way.cross(hinge))).transposed()
        # In the rest pose too, a joint bends about the axis that its forward direction gives.
        def rest_hinge(way):
            return way.cross(Vector((0, 1, 0)) if knee.y > 0 else Vector((0, -1, 0)))
        return {
            upper: frame(middle, hinge) @ frame(first, rest_hinge(first)).inverted(),
            lower: frame(way * far - middle, hinge) @ frame(second, rest_hinge(second)).inverted(),
            end: facing,
        }

    def clip(self, name, frames, pose):
        """`pose(t)` with t from 0 to 1 gives arguments for `solve`; a loop has the same pose at both."""
        action = bpy.data.actions.new(f"{self.name}:{name}")
        self.obj.animation_data.action = action
        before = {}
        root = self.order[0]
        for frame in range(frames + 1):
            turns, shift = self.solve(**pose(frame / frames))
            for b, q in turns.items():
                q = Quaternion([round(v, 5) for v in q])
                if b in before and q.dot(before[b]) < 0:
                    q.negate()
                before[b] = q
                bone = self.obj.pose.bones[b]
                bone.rotation_quaternion = q
                bone.keyframe_insert("rotation_quaternion", frame=frame)
            self.obj.pose.bones[root].location = [round(v, 5) for v in shift]
            self.obj.pose.bones[root].keyframe_insert("location", frame=frame)
        # The exporter takes, for each armature, the actions on its own tracks; loose actions belong to nobody.
        self.obj.animation_data.action = None
        track = self.obj.animation_data.nla_tracks.new()
        track.name = action.name
        track.strips.new(action.name, 0, action)
        track.mute = True
        for bone in self.obj.pose.bones:
            bone.matrix_basis.identity()


def between(keys, t, loop):
    """A pose at time t from a table [(time, {bone: angles, ...}), ...], curving smoothly through every key. What a
    key leaves out is 0. `lift` is the root's shift. A loop's last key is its first again and is not written."""
    names = dict.fromkeys(name for _, pose in keys for name in pose)
    times = np.array([at for at, _ in keys])
    out = {}
    for name in names:
        values = np.array([pose.get(name, (0, 0, 0)) for _, pose in keys], dtype=float)
        if loop:
            x = np.concatenate((times - 1, times, times + 1))
            y = np.concatenate((values, values, values))
        else:
            # Repeated ends make it start and stop at rest.
            x = np.concatenate(([times[0] - 1], times, [times[-1] + 1]))
            y = np.concatenate((values[:1], values, values[-1:]))
        i = min(int(np.searchsorted(x, t, side="right")) - 1, len(x) - 2)
        i = max(i, 1)
        if i + 2 >= len(x):
            out[name] = tuple(y[i])
            continue
        h = x[i + 1] - x[i]
        s = (t - x[i]) / h
        m0 = (y[i + 1] - y[i - 1]) / (x[i + 1] - x[i - 1]) * h
        m1 = (y[i + 2] - y[i]) / (x[i + 2] - x[i]) * h
        out[name] = tuple(
            (2 * s**3 - 3 * s**2 + 1) * y[i] + (s**3 - 2 * s**2 + s) * m0 + (3 * s**2 - 2 * s**3) * y[i + 1] + (s**3 - s**2) * m1)
    lift = out.pop("lift", (0, 0, 0))
    return {"angles": out, "lift": lift}


# ---- a hand, used by all three

FIST = ((62, 92, 60), ((0.018, 0.036, 0.008), (0.046, 0.058, 0.03), (0.074, 0.044, 0.055)))
LOOSE = ((18, 26, 18), ((0.018, 0.036, 0.006), (0.05, 0.056, 0.016), (0.078, 0.058, 0.026)))


def hand(p, wrist, fingers, thumb, palm, hold, *, reach=1.0, slim=1.0, splay=0.0, gaunt=0.0):
    """`fingers`, `thumb` and `palm` are the directions these point or face. `reach` lengthens the fingers, `splay`
    is the degrees between two of them, and `gaunt` how far the flesh between their joints has gone, 0..1."""
    frame = np.array([fingers, thumb, palm], float)
    q = (p - np.asarray(wrist, float)) @ frame.T
    curls, thumb_points = hold
    core = np.abs(q - (0.042, 0, 0)) - np.array([0.044, 0.034 * slim, 0.008])
    d = np.linalg.norm(np.maximum(core, 0), axis=1) + np.minimum(core.max(axis=1), 0) - 0.007
    for i, (across, length) in enumerate(((0.031, 0.95), (0.0105, 1.05), (-0.0105, 1.0), (-0.031, 0.8))):
        at, angle, points = np.array([0.084, across * slim, 0.0]), 0.0, []
        points.append(at)
        fan = radians(splay) * (1.5 - i)
        for curl, bone in zip(curls, (0.042, 0.027, 0.022)):
            angle += radians(curl * (1 + 0.06 * i))
            at = at + np.array([cos(angle) * cos(fan), cos(angle) * sin(fan), sin(angle)]) * bone * length * reach
            points.append(at)
        radii = [r * slim for r in (0.0098, 0.0092, 0.0084, 0.0062)]
        if gaunt:
            thin = [0.5 * (a + b) * (1 - 0.38 * gaunt) for a, b in zip(radii, radii[1:])]
            middles = [0.5 * (a + b) for a, b in zip(points, points[1:])]
            points = [x for pair in zip(points, middles) for x in pair] + points[-1:]
            radii = [x for pair in zip(radii, thin) for x in pair] + [0.4 * radii[-1]]
        d = join(d, chain(q, points, radii, 0.004), 0.006)
    return join(d, chain(q, thumb_points, [r * slim for r in (0.013, 0.011, 0.008)], 0.006), 0.012)


def unit(v):
    v = np.asarray(v, float)
    return v / np.linalg.norm(v)


def torch(p, lens, way):
    """A metal torch whose glass is at `lens`, pointing along `way`."""
    lens, way = np.asarray(lens, float), unit(way)
    q = (p - lens) @ way
    out = np.linalg.norm(p - lens - q[:, None] * way, axis=1)
    radius = np.interp(q, (-0.2, -0.065, -0.045, 0), (0.0155, 0.0155, 0.026, 0.027))
    return np.maximum(out - radius, np.maximum(q, -0.2 - q))


# ---- players

ARMS = tuple(f"{b}_{n}" for b in ("upper_arm", "forearm", "hand") for n, _ in SIDES)
# The face is laid out around eyes at 1.65 m, `EYE_STAND` in coords.ts, where a spectator's camera is put; the crouched
# clips bring them down to 1 m, `EYE_CROUCH` in offline.ts. The client's tests hold both to that.
WALK, RUN, CROUCH = 2.2, 4.5, 1.1  # Metres a second, as in types.ts.
ANKLE = 0.09
HEEL, BALL = -0.05, 0.12  # How far behind and ahead of the ankle a foot can stand on.

ELBOW, WRIST, KNUCKLES = (0.262, -0.02, 1.155), (0.318, 0.02, 0.91), (0.336, 0.035, 0.827)
TORCH_LENS = (0.294, 0.155, 0.838)


def side_of(point, s):
    return (point[0] * s, *point[1:])


def player_rig():
    bones = {
        "hips": (None, (0, 0, 0.93), (0, 0, 1.05)),
        "spine": ("hips", (0, 0, 1.05), (0, 0, 1.22)),
        "chest": ("spine", (0, 0, 1.22), (0, -0.01, 1.46)),
        "neck": ("chest", (0, -0.01, 1.46), (0, 0, 1.55)),
        "head": ("neck", (0, 0, 1.55), (0, 0, 1.76)),
    }
    for n, s in SIDES:
        bones |= {
            f"upper_arm_{n}": ("chest", side_of((0.18, -0.005, 1.425), s), side_of(ELBOW, s)),
            f"forearm_{n}": (f"upper_arm_{n}", side_of(ELBOW, s), side_of(WRIST, s)),
            f"hand_{n}": (f"forearm_{n}", side_of(WRIST, s), side_of(KNUCKLES, s)),
        }
    bones["flashlight"] = ("hand_r", TORCH_LENS, (TORCH_LENS[0], TORCH_LENS[1] + 0.1, TORCH_LENS[2]))
    for n, s in SIDES:
        bones |= {
            f"thigh_{n}": ("hips", (0.093 * s, 0, 0.91), (0.098 * s, 0.012, 0.5)),
            f"shin_{n}": (f"thigh_{n}", (0.098 * s, 0.012, 0.5), (0.1 * s, -0.02, ANKLE)),
            f"foot_{n}": (f"shin_{n}", (0.1 * s, -0.02, ANKLE), (0.11 * s, 0.13, 0.03)),
        }
    return Rig("player", bones)


def skull(p, grow=0.0):
    return ellipsoid(p, (0, -0.008, 1.662), (0.074 + grow, 0.094 + grow, 0.09 + grow))


def head(p):
    m = mirrored(p)
    d = join(skull(p), ellipsoid(p, (0, 0.026, 1.586), (0.051, 0.06, 0.056)), 0.035)
    d = join(d, ellipsoid(m, (0.036, 0.055, 1.622), (0.026, 0.026, 0.02)), 0.02)
    d = join(d, segment(m, (0, 0.083, 1.674), (0.036, 0.074, 1.672), 0.012, 0.009), 0.014)
    d = carve(d, ellipsoid(m, (0.031, 0.098, 1.649), (0.017, 0.016, 0.011)), 0.012)
    d = join(d, segment(p, (0, 0.082, 1.658), (0, 0.097, 1.626), 0.007, 0.0105), 0.01)
    d = join(d, segment(m, (0, 0.09, 1.62), (0.012, 0.084, 1.62), 0.008, 0.007), 0.008)
    d = join(d, segment(m, (0, 0.086, 1.585), (0.017, 0.079, 1.585), 0.0085, 0.006), 0.008)
    d = join(d, ellipsoid(m, (0.077, -0.008, 1.64), (0.009, 0.02, 0.031)), 0.008)
    return join(d, segment(p, (0, -0.022, 1.42), (0, -0.01, 1.57), 0.06, 0.053), 0.03)


def hair(p):
    # Lower at the temples and the nape than over the brow, and thinning out toward the edge.
    line = 1.712 + 0.78 * (p[:, 1] - 0.08) - 0.25 * np.abs(p[:, 0]) * (p[:, 1] > -0.02)
    above = p[:, 2] - line
    wave = 0.003 * np.sin(p[:, 0] * 90) * np.sin(p[:, 1] * 70 + 1)
    return np.maximum(skull(p, 0.012) + 0.012 * (1 - smoothstep(0, 0.045, above)) + wave, -above * 0.8)


def shirt(p):
    m = mirrored(p)
    angle = np.arctan2(p[:, 1], p[:, 0])
    folds = 0.022 * np.sin(5 * angle + 9 * p[:, 2]) * np.interp(p[:, 2], (0.85, 1.1, 1.3), (1, 0.8, 0))
    d = stack(p, (0.83, 0.95, 1.06, 1.2, 1.32, 1.4, 1.45, 1.49), (0.175, 0.167, 0.157, 0.168, 0.18, 0.165, 0.11, 0.07),
              (0.128, 0.122, 0.108, 0.115, 0.124, 0.112, 0.088, 0.07), (0, -0.004, -0.004, 0, 0.004, -0.002, -0.012, -0.012), folds)
    low = np.asarray(ELBOW) + 0.3 * (np.asarray(WRIST) - ELBOW)
    sleeve = chain(m, ((0.163, -0.005, 1.385), ELBOW, low), (0.056, 0.048, 0.049), 0.02)
    slope = segment(m, (0.05, -0.02, 1.445), (0.15, -0.01, 1.405), 0.045, 0.045)
    return join(join(d, slope, 0.04), sleeve + 0.003 * np.sin(p[:, 2] * 75 + 6 * p[:, 1]), 0.03)


def trousers(p):
    m = mirrored(p)
    d = ellipsoid(p, (0, -0.012, 0.92), (0.153, 0.11, 0.13))
    leg = chain(m, ((0.09, -0.005, 0.87), (0.098, 0.008, 0.5), (0.1, -0.018, 0.075)), (0.088, 0.064, 0.056), 0.02)
    # They crumple behind the knees and over the shoes.
    crease = np.interp(p[:, 2], (0.08, 0.2, 0.42, 0.52, 0.65), (0.007, 0.001, 0.004, 0.005, 0))
    return join(d, leg + crease * np.sin(p[:, 2] * 105 + 4 * p[:, 1] / 0.05), 0.03)


def shoe(p):
    m = mirrored(p)
    d = chain(m, ((0.1, -0.05, 0.045), (0.103, 0.04, 0.045), (0.11, 0.125, 0.028)), (0.045, 0.045, 0.038), 0.02)
    d = join(d, segment(m, (0.1, -0.025, 0.05), (0.1, -0.02, 0.11), 0.042, 0.04), 0.02)
    return np.maximum(d, 0.002 - p[:, 2])


def bare_arm(p, s, hold):
    """From inside the sleeve to the fingertips."""
    m = p * (s, 1, 1)
    elbow, wrist = np.asarray(ELBOW), np.asarray(WRIST)
    arm = chain(m, (elbow, elbow + 0.4 * (wrist - elbow), wrist), (0.038, 0.037, 0.0255), 0.01)
    down = unit(np.asarray(KNUCKLES) - wrist)
    forward = unit(np.array([0, 1, 0]) - down * down[1])
    return join(arm, hand(m, wrist, down, forward, np.cross(forward, down), hold), 0.014)


def player_body(rig, tiles):
    body = Body(rig)
    around_head = flat(tiles["face"], (-0.11, 1.5), (0.11, 1.78))
    back_of_head = flat(tiles["skin"], (-0.11, 1.5), (0.11, 1.78))
    body.shape(head, (-0.1, -0.12, 1.41), (0.1, 0.13, 1.77), 0.0065, 1150, rig.near("head", "neck", "chest"),
               lambda c, n: (around_head if faces_front(n) and c[1] > 0.02 else back_of_head)(c, n))
    body.shape(hair, (-0.1, -0.13, 1.54), (0.1, 0.12, 1.79), 0.008, 330, lambda p: {"head": 1.0},
               flat(tiles["hair"], (-0.1, 1.54), (0.1, 1.78)))

    front, back = (flat(tiles[t], (-0.3, 0.82), (0.3, 1.5)) for t in ("shirt_front", "shirt_back"))
    trunk = beside(rig.near("hips", "spine", "chest", *ARMS), lambda z: np.interp(z, (0.99, 1.03, 1.25, 1.36, 1.42), (1, 0.19, 0.176, 0.155, 0.12)), 0.035)
    body.shape(shirt, (-0.37, -0.17, 0.8), (0.37, 0.17, 1.52), 0.0125, 1250, trunk, lambda c, n: (front if faces_front(n) else back)(c, n))
    legs = rig.near("hips", *(f"{b}_{n}" for b in ("thigh", "shin") for n, _ in SIDES))
    body.shape(trousers, (-0.2, -0.16, 0.0), (0.2, 0.14, 1.07), 0.0125, 1000, legs, flat(tiles["trousers"], (-0.2, 0), (0.2, 1.05)))
    body.shape(shoe, (-0.18, -0.12, -0.02), (0.18, 0.19, 0.18), 0.0095, 440, rig.near("foot_l", "foot_r"),
               flat(tiles["shoe"], (-0.18, 0), (0.18, 0.16)))
    skin = flat(tiles["skin"], (-0.4, 0.68), (0.4, 1.2))
    for n, s in SIDES:
        low, high = sorted((0.2 * s, 0.42 * s))
        body.shape(lambda p: bare_arm(p, s, FIST if s > 0 else LOOSE), (low, -0.08, 0.68), (high, 0.12, 1.2), 0.0055, 480,
                   rig.near(f"forearm_{n}", f"hand_{n}"), skin)
    body.shape(lambda p: torch(p, TORCH_LENS, (0, 1, 0)), (0.24, -0.07, 0.78), (0.34, 0.17, 0.9), 0.0055, 130,
               lambda p: {"flashlight": 1.0}, flat(tiles["steel"], (-0.1, 0.78), (0.3, 0.9)))
    return body


def step(t, speed, seconds, stance, lift, width, roll):
    """Where an ankle is at time t of a gait (0: the heel lands), relative to the hips, and the foot's pitch (heel up
    is positive). While it stands, the foot moves back exactly as fast as the body moves on.

    `stance` is the share of the cycle a foot stands, `lift` how high the ankle swings and `roll` the pitch as it
    lands and as it leaves.
    """
    travel = speed * seconds * stance
    middle = 0.03

    def standing(s):
        pitch = roll[0] * (1 - smoothstep(0, 0.22, s)) + roll[1] * smoothstep(0.5, 1, s)
        pivot = BALL if pitch > 0 else HEEL
        way = Matrix.Rotation(-radians(float(pitch)), 3, "X") @ Vector((0, -pivot, ANKLE))
        return np.array([middle + travel * (0.5 - s) + pivot + way.y, way.z]), float(pitch)

    if t < stance:
        at, pitch = standing(t / stance)
    else:
        s = (t - stance) / (1 - stance)
        (a, pa), (b, pb) = standing(1.0), standing(0.0)
        back = np.array([-travel / stance * (1 - stance), 0])
        at = ((2 * s**3 - 3 * s**2 + 1) * a + (s**3 - 2 * s**2 + s) * back + (3 * s**2 - 2 * s**3) * b + (s**3 - s**2) * back)
        at = at + np.array([0, lift * sin(pi * s) ** 1.3 * (1 - 0.35 * s)])
        pitch = pa + (pb - pa) * float(smoothstep(0.05, 0.95, s)) + 14 * sin(pi * s) * (roll[1] > 30)
    return Vector((width, float(at[0]), float(at[1]))), pitch


def player_pose(feet, *, height, sway, lean, twist, arms, nod, torch_at, bob=0.0, back=0.0):
    """`feet`: (ankle, pitch) of the left and the right. `lean` is shared by the trunk's three bones."""
    limbs = []
    for (n, s), (ankle, pitch) in zip(SIDES, feet):
        limbs.append((f"thigh_{n}", f"shin_{n}", f"foot_{n}", (ankle.x * s, ankle.y, ankle.z), (0.12 * s, 1, 0.05),
                      Matrix.Rotation(-radians(pitch), 3, "X") @ Matrix.Rotation(-radians(4 * s), 3, "Z")))
    # The torch stays level and ahead whatever the body does; the hand hides most of the walking.
    limbs.append(("upper_arm_r", "forearm_r", "hand_r", (torch_at[0], torch_at[1], torch_at[2] + bob), (0.35, -1, -0.35),
                  Matrix.Rotation(radians(3), 3, "Z") @ Matrix.Rotation(radians(12), 3, "Y")))
    swing, elbow = arms
    return {
        "lift": (sway, -back, height - 0.93),
        "angles": {
            "hips": (lean * 0.3, 0, twist), "spine": (lean * 0.35, 0, -twist), "chest": (lean * 0.35, 0, -twist),
            "neck": (nod * 0.5, 0, twist * 0.5), "head": (nod * 0.5, 0, twist * 0.5),
            "upper_arm_l": (swing, -5, 0), "forearm_l": (elbow, 0, 0), "hand_l": (6, 0, 0),
        },
        "limbs": limbs,
    }


def player_clips(rig):
    def standing(t):
        breath = sin(tau * t)
        shift = 0.012 * sin(tau * t + 0.6)
        feet = [(Vector((0.115, 0.05, ANKLE)), 0), (Vector((0.12, -0.05, ANKLE)), 0)]
        return player_pose(feet, height=0.925 + 0.002 * breath, sway=shift, lean=0.8 * breath, twist=1.5 * sin(tau * t + 1),
                           arms=(4 + breath, 12 + breath), nod=1 - breath, torch_at=(0.25, 0.25, 1.04 + 0.004 * breath))

    def crouched(feet, t, *, waves):
        breath = sin(tau * t * waves)
        return player_pose(feet, height=0.41 + 0.008 * breath, sway=0.0, back=0.14, lean=47 + breath, twist=0, arms=(-10 + 2 * breath, 78),
                           nod=-44 - breath, torch_at=(0.25, 0.42, 0.56 + 0.006 * breath))

    def gait(speed, frames, stance, lift, width, roll, body):
        def pose(t):
            feet = [step((t + off) % 1, speed, frames / FPS, stance, lift, width, roll) for off in (0, 0.5)]
            return body(feet, t)
        return pose

    def walking(feet, t):
        return player_pose(feet, height=0.872 - 0.016 * cos(2 * tau * (t - 0.04)), sway=-0.016 * sin(tau * t), lean=5, twist=6 * cos(tau * t),
                           arms=(-24 * cos(tau * t), 24 - 10 * cos(tau * t)), nod=-3, torch_at=(0.25, 0.29, 1.04),
                           bob=0.008 * cos(2 * tau * t))

    def running(feet, t):
        return player_pose(feet, height=0.865 - 0.035 * cos(2 * tau * (t - 0.14)), sway=-0.01 * sin(tau * t), lean=15, twist=10 * cos(tau * t),
                           arms=(-8 - 42 * cos(tau * t), 88), nod=-9, torch_at=(0.27, 0.38, 1.08), bob=0.03 * cos(2 * tau * t))

    rig.clip("idle", 90, standing)
    rig.clip("walk", WALK_FRAMES, gait(WALK, WALK_FRAMES, 0.56, 0.075, 0.085, (-20, 46), walking))
    rig.clip("run", RUN_FRAMES, gait(RUN, RUN_FRAMES, 0.33, 0.24, 0.07, (-8, 52), running))
    kneeling = [(Vector((0.13, 0.17, ANKLE)), 0), (Vector((0.13, -0.17, 0.165)), 42)]
    rig.clip("crouch_idle", 90, lambda t: crouched(kneeling, t, waves=1))
    rig.clip("crouch_walk", CROUCH_FRAMES, gait(CROUCH, CROUCH_FRAMES, 0.6, 0.07, 0.12, (-6, 34),
                                                lambda feet, t: crouched(feet, t, waves=2)))


# Two steps each. The stride is speed × time: 1.61 m walking, 2.70 m running, 0.88 m crouched.
WALK_FRAMES, RUN_FRAMES, CROUCH_FRAMES = 22, 18, 24


# ---- one's own hands: only the right, since an empty left one drifting into the picture looked like somebody else's

def hands_rig():
    return Rig("hands", {
        "arms": (None, (0, 0, -0.45), (0, 0, -0.35)),
        "arm_r": ("arms", FP_ELBOW, FP_WRIST_R),
        "hand_r": ("arm_r", FP_WRIST_R, FP_LENS),
        "flashlight": ("hand_r", FP_LENS, (FP_LENS[0], FP_LENS[1] + 0.1, FP_LENS[2])),
    })


FP_ELBOW = (0.3, -0.05, -0.42)
FP_WRIST_R = (0.235, 0.3, -0.265)
FP_LENS = (0.165, 0.5, -0.2)


def hands_body(rig, tiles):
    body = Body(rig)
    skin, cloth = (flat(tiles[t], (-0.4, -0.5), (0.4, -0.1)) for t in ("skin", "shirt_back"))
    grip = unit((-0.06, 1, 0.05))
    palm = unit(np.array([-0.35, 0, 0.94]) - grip * (np.array([-0.35, 0, 0.94]) @ grip))
    across = np.cross(palm, grip)
    # The torch lies aslant in the hand, or the wrist would have to bend further than one can.
    lean = radians(28)
    fingers, thumb = across * cos(lean) + grip * sin(lean), grip * cos(lean) - across * sin(lean)
    wrist = np.asarray(FP_LENS) - grip * 0.125 - palm * 0.032 - fingers * 0.066

    elbow = np.asarray(FP_ELBOW)

    def arm(p):
        fore = chain(p, (elbow, 0.4 * elbow + 0.6 * wrist, wrist), (0.044, 0.04, 0.027), 0.01)
        return join(fore, hand(p, wrist, fingers, thumb, palm, FIST), 0.02)

    cuff = elbow + 0.62 * (wrist - elbow)

    def sleeve(p):
        return np.maximum(segment(p, elbow, cuff, 0.06, 0.05), (p - cuff) @ unit(wrist - elbow)) + 0.0025 * np.sin(p[:, 1] * 120 + 40 * p[:, 0])

    near = rig.near("arm_r", "hand_r")
    body.shape(arm, (0.08, -0.12, -0.5), (0.38, 0.52, -0.12), 0.0055, 1700, near, skin)
    body.shape(sleeve, (0.08, -0.12, -0.5), (0.38, 0.52, -0.12), 0.009, 420, near, cloth)
    body.shape(lambda p: torch(p, FP_LENS, grip), (0.1, 0.27, -0.26), (0.24, 0.52, -0.15), 0.0045, 420,
               lambda p: {"flashlight": 1.0}, flat(tiles["steel"], (0.1, -0.26), (0.24, -0.15)))
    return body


HANDS_IDLE = [
    (0.0, {"arm_r": (0, 0, 0), "hand_r": (0, 0, 0)}),
    (0.3, {"arm_r": (0.8, -0.4, 0.5), "hand_r": (-0.6, 0, 0.4)}),
    (0.55, {"arm_r": (1.2, 0.2, 0.1), "hand_r": (0.4, 0, -0.5)}),
    (0.8, {"arm_r": (0.3, 0.5, -0.5), "hand_r": (0.5, 0, 0.2)}),
]
AWAY = {"lift": (0.05, -0.12, -0.34), "arm_r": (-24, 8, 10)}
HANDS_RAISE = [(0, AWAY), (0.75, {"arm_r": (2.5, 0, 0)}), (1, {})]
HANDS_LOWER = [(0, {}), (1, AWAY)]


# ---- the entity

FACE = (0.012, 0.243, 2.383)  # Between its eyes. The scene in which it catches someone looks at 2.38 m.
# It is modelled screaming, since that is the one time anyone sees its face up close: the jaw hangs JAW_WIDE degrees
# below shut. It turns about a point far behind the ears, which opens the mouth downward instead of into the throat.
JAW = (FACE[0], 0.1, 2.3)
JAW_WIDE = 60

# TONES: the entity is drawn without light, so its vertex colours are not colours but what the scene that shows it up
# close needs to know (`closeUp` in entityFigure.ts). Red: how far a spot is from being hidden in a hollow; those stay
# black. Green: 1 for its black skin, less for what is paler; only teeth are. White is what a mesh without colours counts as.
PLAIN = (1.0, 1.0)


def exposed(shape, most=1.0, skin=1.0):
    """The tone of a shape's skin: `most` in the open, down to 0 deep in a hollow. `skin` is the green of it."""
    def tone(p):
        e = 1e-3
        slope = np.stack([shape(p + np.eye(3)[i] * e) - shape(p - np.eye(3)[i] * e) for i in range(3)], axis=1)
        out = slope / np.maximum(np.linalg.norm(slope, axis=1, keepdims=True), 1e-9)
        room = sum(np.clip(shape(p + out * h) / h, 0, 1) for h in (0.008, 0.02, 0.04)) / 3
        return most * smoothstep(0.3, 0.95, room), skin
    return tone


def pale_from_wrist(tone):
    """A hand's tone: that of the arm at the wrist, and paler and more open toward the fingers."""
    def hand_tone(p):
        out = 1 - smoothstep(0.8, 0.95, p[:, 2])
        return tone(p)[0] * (0.2 + 0.4 * out), 1 - 0.2 * out
    return hand_tone


def entity_rig():
    bones = {
        "hips": (None, (0, -0.02, 1.12), (0, -0.05, 1.35)),
        "spine": ("hips", (0, -0.05, 1.35), (0, -0.09, 1.68)),
        "chest": ("spine", (0, -0.09, 1.68), (0, -0.05, 2.0)),
        "neck": ("chest", (0, -0.05, 2.0), (0, 0.03, 2.13)),
        "nape": ("neck", (0, 0.03, 2.13), (0, 0.13, 2.27)),
        # Never animated: the game turns it toward whomever it looks at.
        "look": ("nape", (0, 0.13, 2.27), (0, 0.23, 2.27)),
        "head": ("look", (0, 0.13, 2.27), (0, 0.15, 2.55)),
        "eyes": ("head", FACE, (FACE[0], FACE[1] + 0.1, FACE[2])),
        "jaw": ("head", JAW, (FACE[0], 0.14, 2.14)),
        "mouth": ("head", (FACE[0], 0.225, 2.25), (FACE[0], 0.325, 2.25)),
    }
    for n, s in SIDES:
        drop = E_DROP * (s < 0)
        shoulder, elbow, wrist, knuckles, tips = (side_of((x, y, z - drop), s) for x, y, z in E_ARM)
        bones |= {
            f"upper_arm_{n}": ("chest", shoulder, elbow), f"forearm_{n}": (f"upper_arm_{n}", elbow, wrist),
            f"hand_{n}": (f"forearm_{n}", wrist, knuckles), f"fingers_{n}": (f"hand_{n}", knuckles, tips),
        }
    return Rig("entity", bones | {
        "robe": ("hips", (0, -0.02, 1.12), (0, -0.03, 0.6)),
        "hem": ("robe", (0, -0.03, 0.6), (0, -0.06, 0.02)),
        "trail": ("hem", (0, -0.14, 0.3), (0, -0.62, 0.02)),
    })


# Shoulder, elbow, wrist, knuckles, fingertips on the right; the left ones hang a little lower.
E_ARM = ((0.15, -0.04, 1.885), (0.258, -0.09, 1.38), (0.25, 0.045, 0.92), (0.25, 0.075, 0.79), (0.24, 0.125, 0.53))
E_DROP = 0.045


def entity_trunk(p):
    x, y, z = p.T
    angle = np.arctan2(x, y + 0.04)
    folds = (0.55 * np.sin(7 * angle + 1.2 * np.sin(z * 3)) + 0.45 * np.sin(12 * angle + 2 + z * 2.2)) * np.interp(z, (0, 0.8, 1.25), (0.2, 0.11, 0.02))
    robe = stack(p, (0, 0.12, 0.45, 0.85, 1.1, 1.3), (0.262, 0.215, 0.165, 0.13, 0.112, 0.098), (0.235, 0.195, 0.15, 0.118, 0.1, 0.082),
                 (-0.06, -0.05, -0.035, -0.03, -0.03, -0.045), folds)
    # Rags: the hem is torn, and what is left of it lies behind.
    tear = 0.012 + 0.045 * np.clip(np.sin(5 * angle + 0.7) + 0.6 * np.sin(11 * angle), 0, 2)
    robe = np.maximum(robe, tear - z)
    train = ellipsoid(p, (0.03, -0.33, 0.0), (0.17, 0.33, 0.1)) + 0.012 * np.sin(x * 55 + 3 * y)
    d = join(robe, np.maximum(train, 0.004 - z), 0.07)
    # A long back, bent at the top, with ribs one could count.
    d = join(d, stack(p, (1.2, 1.4, 1.58, 1.75, 1.88, 1.97), (0.092, 0.088, 0.116, 0.13, 0.118, 0.075),
                      (0.07, 0.066, 0.086, 0.092, 0.08, 0.06), (-0.04, -0.06, -0.085, -0.095, -0.085, -0.06),
                      0.03 * np.sin(z * 95) * np.interp(z, (1.45, 1.55, 1.8, 1.88), (0, 1, 1, 0))), 0.05)
    d = join(d, chain(p, ((0, -0.07, 1.93), (0, 0.0, 2.1), (0, 0.09, 2.22), (0, 0.115, 2.3)), (0.05, 0.034, 0.03, 0.03), 0.03), 0.045)
    for _, s in SIDES:
        q = (p + (0, 0, E_DROP * (s < 0))) * (s, 1, 1)
        shoulder, elbow, wrist = (np.asarray(v) for v in E_ARM[:3])
        d = join(d, segment(q, (0, -0.06, 2.0), shoulder, 0.044, 0.037), 0.05)
        arm = chain(q, (shoulder, 0.5 * (shoulder + elbow), elbow, 0.6 * elbow + 0.4 * wrist, wrist), (0.036, 0.026, 0.0265, 0.025, 0.016), 0.012)
        d = join(d, arm, 0.02)
    return d


def crooked(p):
    """Points of the face, moved so that shapes made straight come out with the jaw skewed and one eye socket low."""
    x, y, z = (p - (FACE[0], 0, 0)).T
    low = 1 - smoothstep(2.15, 2.3, z)
    left = smoothstep(0, 0.03, -x) * smoothstep(2.32, 2.36, z) * (1 - smoothstep(2.44, 2.5, z))
    return np.column_stack((x + 0.012 * low, y, z + 0.007 * left - 0.006 * low * np.sign(x) * smoothstep(0, 0.03, np.abs(x))))


def entity_head(p):
    """Skin on bone, and little of it. z 2.303 is where the upper teeth start; the lower ones are at 2.165."""
    q = crooked(p)
    m = mirrored(q)
    d = ellipsoid(m, (0, 0.16, 2.435), (0.071, 0.1, 0.1))
    d = join(d, ellipsoid(m, (0, 0.192, 2.345), (0.043, 0.057, 0.066)), 0.03)
    d = carve(d, ellipsoid(m, (0.084, 0.215, 2.425), (0.024, 0.05, 0.036)), 0.012)
    # Jaw bone, then the skin of the cheeks stretched between it and the skull.
    d = join(d, ellipsoid(m, (0, 0.165, 2.245), (0.05, 0.066, 0.098)), 0.02)
    d = join(d, chain(m, ((0.05, 0.135, 2.31), (0.045, 0.138, 2.235), (0.03, 0.152, 2.165), (0, 0.168, 2.148)), (0.009, 0.01, 0.012, 0.016), 0.01), 0.008)
    d = carve(d, ellipsoid(m, (0.069, 0.195, 2.285), (0.025, 0.045, 0.042)), 0.01)
    # Cheekbones and brow: hard ridges with nothing under them.
    d = join(d, chain(m, ((0.06, 0.15, 2.372), (0.057, 0.205, 2.36), (0.034, 0.244, 2.342)), (0.009, 0.013, 0.01), 0.01), 0.008)
    d = join(d, chain(m, ((0.014, 0.254, 2.424), (0.036, 0.258, 2.415), (0.057, 0.22, 2.394)), (0.007, 0.012, 0.008), 0.01), 0.007)
    d = carve(d, ellipsoid(m, (0.034, 0.258, 2.381), (0.026, 0.046, 0.025)), 0.004)
    # What is left of a nose: a long bridge that ends in two slits.
    d = join(d, chain(q, ((0, 0.25, 2.412), (0, 0.264, 2.375), (0.001, 0.268, 2.352)), (0.0055, 0.0055, 0.005), 0.006), 0.005)
    d = carve(d, segment(m, (0.0035, 0.268, 2.352), (0.0075, 0.255, 2.334), 0.0045, 0.0065), 0.003)
    # The skin is pulled into folds from the nose round the mouth.
    d = join(d, chain(m, ((0.012, 0.264, 2.342), (0.036, 0.238, 2.322), (0.05, 0.2, 2.27), (0.045, 0.176, 2.2)), (0.004, 0.0045, 0.005, 0.004), 0.004), 0.005)
    # Lips drawn back off the gums, then the hole.
    d = join(d, chain(m, ((0, 0.247, 2.314), (0.029, 0.235, 2.306), (0.043, 0.202, 2.262), (0.034, 0.184, 2.195), (0, 0.186, 2.165)),
                      (0.005, 0.0055, 0.005, 0.0055, 0.007), 0.008), 0.004)
    gape = ellipsoid(m, (0, 0.215, 2.237), (0.038, 0.063, 0.069))
    return carve(d, gape, 0.004)


def jaw_share(p):
    """How far the jaw takes a point of the head along, by where it is on the way round the hinge from the upper teeth
    to the lower, so that the cheeks fold up. The corners of the
    mouth stay down with the skull, or it would smile when shut. Under the chin it fades out again, toward the neck."""
    round_hinge = np.degrees(np.arctan2(p[:, 2] - JAW[2], p[:, 1] - JAW[1]))
    round_hinge = np.where(round_hinge > 90, round_hinge - 360, round_hinge)
    return smoothstep(-10, -JAW_WIDE + 4, round_hinge) * (1 - smoothstep(95, 135, -round_hinge))


def face_tone(p):
    """Its brow is the last that comes out of the dark; above that, the skull sinks back into it."""
    open_, skin_ = exposed(entity_head)(p)
    return open_ * (1 - 0.8 * smoothstep(2.415, 2.465, p[:, 2])), skin_


def with_jaw(p):
    share = jaw_share(p)
    return {"head": 1 - share, "jaw": share}


# Few, long and uneven: (degrees round the gum from the middle, length, lean to the side).
UPPER_TEETH = ((-62, 0.024, 0.1), (-41, 0.044, -0.15), (-24, 0.028, 0.1), (-9, 0.037, -0.05), (7, 0.031, 0.12), (22, 0.052, 0.05), (45, 0.03, -0.2), (64, 0.022, 0))
LOWER_TEETH = ((-55, 0.022, 0.2), (-34, 0.038, 0), (-13, 0.024, -0.25), (4, 0.031, 0.1), (27, 0.043, -0.1), (52, 0.026, 0.1))


def tooth(body, base, tip, thick, blunt, bone, picture):
    base, tip = np.asarray(base, float), np.asarray(tip, float)
    bend = np.array([0, 0.004, 0])
    points = [base, base * 0.5 + tip * 0.5 + bend, tip]
    body.strand(points, ((thick, thick * 0.8), (thick * 0.72, thick * 0.6), (thick * blunt, thick * blunt * 0.6)), lambda p: {bone: 1.0}, picture, sides=3,
                tone=lambda p: (1.0, 0.65 - 0.65 * smoothstep(0, 0.6, np.linalg.norm(p - base, axis=1) / np.linalg.norm(tip - base))))


def matted(p):
    """Hair, caked to the skull and bound up in a knot that has slipped."""
    lumps = 0.006 * np.sin(p[:, 0] * 75 + 2) * np.sin(p[:, 2] * 60) + 0.004 * np.sin(p[:, 1] * 110)
    cap = ellipsoid(p, (FACE[0], 0.156, 2.435), (0.079, 0.109, 0.1)) + lumps
    ragged = 0.012 * np.sin(p[:, 0] * 130 + 1) + 0.008 * np.sin(p[:, 0] * 290)
    above = p[:, 2] - (2.425 + 0.2 * (p[:, 1] - 0.19) + ragged)
    # Thinner toward its edge, or it would look like a cap.
    cap = np.maximum(cap + 0.013 * (1 - smoothstep(0, 0.05, above)), -above)
    knot = chain(p, ((0.0, 0.1, 2.51), (-0.03, 0.075, 2.555), (-0.052, 0.045, 2.575)), (0.036, 0.034, 0.02), 0.012) + lumps
    return join(cap, knot, 0.02)


# Where each clump of hair leaves the head (x, y), how far down it hangs and how wide it is. The first two hang in its face.
CLUMPS = ((-0.066, 0.23, 2.2, 0.0045), (0.07, 0.226, 2.08, 0.005),
          (-0.068, 0.2, 1.72, 0.012), (-0.082, 0.16, 1.55, 0.016), (-0.075, 0.1, 1.86, 0.016), (0.09, 0.19, 1.93, 0.011),
          (0.1, 0.14, 1.66, 0.016), (0.09, 0.09, 1.8, 0.015), (0.0, 0.05, 1.6, 0.016))


def entity_hair(body, picture):
    """Clumps that fell out of the knot, each of two strands stuck together at the top that part further down."""
    dice = rng("entity/locks")

    def hanging(p):
        held = smoothstep(1.8, 2.36, p[:, 2])
        return {"head": held, "chest": 1 - held}
    count = 9
    for x, y, low, width in CLUMPS:
        for strand in range(2):
            end = low + strand * dice.uniform(0.05, 0.16)
            phase, wave, part = dice.uniform(0, tau), dice.uniform(0.003, 0.007), (strand - 0.5) * dice.uniform(0.012, 0.034)
            points, sizes = [], []
            for i in range(count):
                t = i / (count - 1)
                # Out of the matted hair first, then straight down: clear of the chest in front, along the back behind.
                z = 2.505 + (end - 2.505) * t
                out = float(smoothstep(0, 0.17, 2.505 - z))
                sideways = x * (0.5 + 0.5 * out) * (1 + 0.2 * sin(pi * min(t * 1.5, 1)) - 0.45 * t * t) + part * t + wave * out * sin(phase + 7 * t)
                depth = 0.15 + (y - 0.15) * (0.4 + 0.6 * out) + (0.0 if y > 0.12 else -0.19 * float(smoothstep(0, 0.8, t))) + wave * out * cos(phase + 6 * t)
                points.append((FACE[0] + sideways, depth, z))
                sizes.append((width * (1.1 - 0.95 * t * t), width * (0.5 - 0.4 * t)))
            body.strand(points, sizes, hanging, picture, sides=3, tone=lambda p: (0.25, 1.0))


def entity_body(rig, tiles):
    body = Body(rig)
    plain = flat(tiles["shroud"], (-0.4, 0), (0.4, 2.7))
    upper = beside(rig.near("hips", "spine", "chest", "neck", "nape", *ARMS),
                   lambda z: np.interp(z, (0.77, 0.81, 1.25, 1.5, 1.75, 1.88, 1.95), (1, 0.2, 0.165, 0.165, 0.15, 0.125, 0.11)), 0.02)

    def trunk(p):
        z = p[:, 2]
        weights = upper(p)
        # The robe goes by height alone.
        cloth = (1 - smoothstep(1.12, 1.4, z)) * (1 - sum(weights[b] for b in ARMS))
        weights = {b: w if b in ARMS else w * smoothstep(1.12, 1.4, z) for b, w in weights.items()}
        low, floor = 1 - smoothstep(0.65, 1.15, z), 1 - smoothstep(0.1, 0.65, z)
        behind = smoothstep(0.12, 0.4, -p[:, 1]) * floor
        weights["hips"] = weights["hips"] + cloth * (1 - low)
        weights["robe"] = cloth * low * (1 - floor)
        weights["hem"] = cloth * floor * (1 - behind)
        weights["trail"] = cloth * floor * behind
        return weights

    body.shape(entity_trunk, (-0.34, -0.72, -0.02), (0.34, 0.26, 2.34), 0.0125, 1660, trunk, plain, lambda p: (0.2, 1.0))
    body.shape(entity_head, (-0.08, 0.04, 2.1), (0.1, 0.31, 2.55), 0.004, 1290, with_jaw, plain, face_tone)
    body.shape(matted, (-0.12, -0.02, 2.36), (0.12, 0.28, 2.63), 0.007, 310, lambda p: {"head": 1.0}, plain, exposed(matted, 0.15))
    for degrees, length, lean in UPPER_TEETH:
        a = radians(degrees)
        base = np.array([FACE[0] + 0.03 * sin(a), 0.196 + 0.05 * cos(a), 2.312])
        tooth(body, base, base + unit((lean, -0.12, -1)) * length, 0.0048, 0.25 + 0.004 / length, "head", plain)
    for degrees, length, lean in LOWER_TEETH:
        a = radians(degrees)
        base = np.array([FACE[0] - 0.011 + 0.027 * sin(a), 0.14 + 0.043 * cos(a), 2.163])
        tooth(body, base, base + unit((lean, 0.35, 1)) * length, 0.0046, 0.25 + 0.004 / length, "jaw", plain)
    for n, s in SIDES:
        drop = E_DROP * (s < 0)
        wrist = np.asarray(E_ARM[2]) - (0, 0, drop)
        down, forward = hand_axes()
        low, high = sorted((0.1 * s, 0.42 * s))
        clawed = lambda p: hand(p * (s, 1, 1), wrist, down, forward, np.cross(forward, down), CLAWS, reach=2.2, slim=0.95, splay=9, gaunt=0.8)
        # Paler than its robe, or its palms would be nothing but black before one's eyes.
        body.shape(clawed, (low, -0.12, 0.4), (high, 0.26, 0.98), 0.005, 700, rig.near(f"hand_{n}", f"fingers_{n}"), plain, pale_from_wrist(exposed(clawed)))
    entity_hair(body, plain)

    # A shawl, torn in two: one end down its front from the left shoulder, one down its back from the right.
    def draped(p):
        held = smoothstep(1.55, 1.95, p[:, 2])
        return {"chest": 0.15 + 0.85 * held, "spine": 0.5 * (1 - held), "hips": 0.6 * (1 - held) * (p[:, 2] < 1.6)}
    for points in (((-0.07, -0.07, 1.985), (-0.115, 0.0, 1.925), (-0.105, 0.045, 1.8), (-0.085, 0.06, 1.5), (-0.09, 0.085, 1.2), (-0.075, 0.12, 0.92), (-0.1, 0.13, 0.74)),
                   ((0.06, -0.03, 1.985), (0.11, -0.1, 1.92), (0.095, -0.18, 1.78), (0.08, -0.2, 1.45), (0.065, -0.19, 1.15), (0.09, -0.21, 0.86), (0.07, -0.22, 0.66))):
        body.strand(points, ((0.01, 0.008), (0.034, 0.018), (0.05, 0.014), (0.05, 0.012), (0.046, 0.011), (0.034, 0.009), (0.006, 0.004)), draped, plain, sides=6, tone=lambda p: (0.2, 1.0))
    return body


def hand_axes():
    """Which way the fingers and the thumb of a hanging hand point, as if it were the right one."""
    down = unit(np.asarray(E_ARM[3]) - E_ARM[2])
    forward = np.array([-0.45, 1, 0])
    return down, unit(forward - down * (forward @ down))


CLAWS = ((10, 14, 16), ((0.018, 0.03, 0.004), (0.075, 0.05, 0.014), (0.135, 0.05, 0.034)))

# How it stands when nothing moves it: bowed, its head to one side. Every clip starts from this.
IDLE = [
    (0.0, {"spine": (1, 0.6, 0), "chest": (2, 0.4, 0), "neck": (2, -2, 0), "head": (7, 8, 0), "forearm_l": (3, 0, 0), "robe": (0, -0.5, 0), "fingers_r": (4, 0, 0)}),
    (0.25, {"spine": (1.8, -0.3, 0), "chest": (3.4, -0.6, 0), "neck": (3, -1, 0), "head": (8, 10, 0), "upper_arm_r": (1.5, 0, 0), "forearm_l": (4, 0, 0), "fingers_r": (10, 0, 0)}),
    (0.5, {"spine": (1.1, -0.8, 0), "chest": (2, -0.5, 0), "neck": (2, 1, 0), "head": (6, 13, 0), "forearm_r": (3, 0, 0), "robe": (0, 0.6, 0), "fingers_l": (8, 0, 0)}),
    (0.75, {"spine": (1.9, 0.1, 0), "chest": (3.2, 0.3, 0), "neck": (3, 0, 0), "head": (9, 11, 0), "upper_arm_l": (1.5, 0, 0), "fingers_l": (3, 0, 0)}),
]
GLIDE = [
    (0.0, {"lift": (0, 0, 0), "hips": (3, 1, 0), "spine": (5, 0, 0), "chest": (6, -1, 2), "neck": (4, 0, 0), "head": (-4, 7, 0),
           "upper_arm_l": (-11, 0, 0), "upper_arm_r": (-10, 0, 0), "forearm_l": (-2, 0, 0), "hand_l": (-8, 0, 0), "hand_r": (-6, 0, 0),
           "robe": (-6, -1, 0), "hem": (-12, -2, 0), "trail": (20, 0, -5)}),
    (0.5, {"lift": (0, 0, 0.012), "hips": (3, -1, 0), "spine": (6, 0, 0), "chest": (7, 1, -2), "neck": (4, 0, 0), "head": (-5, 10, 0),
           "upper_arm_l": (-13, 0, 0), "upper_arm_r": (-14, 0, 0), "forearm_r": (-2, 0, 0), "hand_l": (-6, 0, 0), "hand_r": (-9, 0, 0),
           "robe": (-8, 1, 0), "hem": (-9, 2, 0), "trail": (19, 0, 5)}),
]
# The head stays where it is while everything under it moves. The body hangs back, or its face would be in front of where
# it is and inside whoever it is about to catch.
STALK = [
    (0.0, {"lift": (0, -0.28, -0.14), "hips": (9, 0, 0), "spine": (14, 1, 0), "chest": (15, -2, 6), "neck": (6, 0, 0), "head": (-38, 5, -6),
           "upper_arm_r": (26, -6, 0), "forearm_r": (48, 0, 0), "hand_r": (-34, 0, 0), "fingers_r": (16, 0, 0),
           "upper_arm_l": (-42, 6, 0), "forearm_l": (8, 0, 0), "hand_l": (-6, 0, 0), "fingers_l": (14, 0, 0),
           "robe": (-15, -1, 0), "hem": (-17, -2, 0), "trail": (38, 0, -7)}),
    (0.5, {"lift": (0, -0.3, -0.17), "hips": (10, 0, 0), "spine": (15, -1, 0), "chest": (17, 2, 2), "neck": (6, 0, 0), "head": (-42, 5, -2),
           "upper_arm_r": (34, -6, 0), "forearm_r": (56, 0, 0), "hand_r": (-26, 0, 0), "fingers_r": (30, 0, 0),
           "upper_arm_l": (-48, 6, 0), "forearm_l": (12, 0, 0), "hand_l": (-9, 0, 0), "fingers_l": (4, 0, 0),
           "robe": (-18, 1, 0), "hem": (-13, 2, 0), "trail": (38, 0, 7)}),
]
GRASP = {"lift": (0, 0.03, 0.03), "hips": (1, 0, 0), "spine": (4, 0, 0), "chest": (7, 0, 0), "neck": (4, 0, 0), "head": (-6, 9, 0),
         "upper_arm_r": (128, 0, 34), "forearm_r": (-26, 0, -26), "hand_r": (-4, -6, 0), "fingers_r": (34, 0, 0),
         "upper_arm_l": (133, 0, -34), "forearm_l": (-30, 0, 26), "hand_l": (-4, 6, 0), "fingers_l": (34, 0, 0), "robe": (-4, 0, 0), "hem": (-6, 0, 0)}
REACH = [
    (0.0, STALK[0][1]),
    # Drawn back first, hands open, so that the arms seem to come all at once.
    (0.22, {**GRASP, "lift": (0, -0.05, -0.02), "chest": (3, 0, 0), "head": (-2, 13, 0), "upper_arm_r": (42, 14, 0), "forearm_r": (62, 0, 0),
            "upper_arm_l": (40, -14, 0), "forearm_l": (66, 0, 0), "fingers_r": (-8, 0, 0), "fingers_l": (-8, 0, 0)}),
    (0.6, {**GRASP, "fingers_r": (2, 0, 0), "fingers_l": (2, 0, 0), "chest": (9, 0, 0)}),
    (1.0, GRASP),
]


# Degrees from the wide open jaw it is modelled with to its mouth hanging a little open, as it always does.
JAW_AJAR = JAW_WIDE - 13


def still(keys):
    """The same clip with the mouth as it is when it does not scream."""
    return [(at, {"jaw": (JAW_AJAR, 0, 0), **pose}) for at, pose in keys]


# Everything is there on the second frame. A scene may well begin with that one.
SCREAM_FRAMES = 24
COILED = {"lift": (0, -0.08, -0.02), "spine": (-3, 0, 0), "chest": (-4, 0, 0), "neck": (-8, 0, 0), "nape": (-4, 0, 0), "head": (22, 6, 0), "jaw": (30, 0, 0),
          "upper_arm_r": (8, 4, 0), "upper_arm_l": (8, -4, 0), "forearm_r": (24, 0, 0), "forearm_l": (24, 0, 0)}
SCREAMING = {"lift": (0, 0.1, 0.03), "hips": (4, 0, 0), "spine": (8, 0, 0), "chest": (10, 0, 0), "neck": (16, 2, 0), "nape": (12, 3, 0), "head": (-44, 6, 0), "jaw": (-10, 0, 0),
             "upper_arm_r": (38, 46, 0), "forearm_r": (62, 0, 0), "hand_r": (-52, 0, 0), "fingers_r": (-14, 0, 0),
             "upper_arm_l": (30, -52, 0), "forearm_l": (70, 0, 0), "hand_l": (-46, 0, 0), "fingers_l": (-14, 0, 0), "robe": (-10, 0, 0), "hem": (-6, 0, 0)}
SCREAM = [(0.0, COILED), (2 / SCREAM_FRAMES, SCREAMING), (4 / SCREAM_FRAMES, SCREAMING), (0.6, {**SCREAMING, "head": (-47, 9, 0), "chest": (12, 0, 0)}),
          (1.0, {**SCREAMING, "head": (-42, 3, 0)})]


def scream(t):
    pose = between(SCREAM, t, False)
    # It shakes with it, harder at first.
    frame = t * SCREAM_FRAMES
    if frame > 2:
        force = 1.5 - 0.8 * t
        for bone, a, b in (("head", 1.1, 1.6), ("jaw", 2.4, 1.2), ("nape", 0.7, 0.5)):
            x, y, z = pose["angles"].get(bone, (0, 0, 0))
            pose["angles"][bone] = (x + a * force * sin(frame * 2.3 + a), y + b * force * sin(frame * 1.9 + 2 * b), z)
    return pose


# The hands close over the face of whoever sees this, wrench the head round and let go. It begins where the scream is, so
# that one runs into the other. `GRIP` is where that head is: (how far ahead, how high, how far apart the wrists are from
# its middle, degrees it is turned, how far the palms have turned from facing each other to facing it).
KILL_FRAMES = 27
HOLDING = {"lift": (0, 0.02, 0.04), "hips": (3, 0, 0), "spine": (8, 0, 0), "chest": (11, 0, 0), "neck": (14, 0, 0), "nape": (10, 0, 0), "head": (-34, 8, 0),
           "jaw": (-6, 0, 0), "fingers_r": (6, 0, 0), "fingers_l": (6, 0, 0)}
CLUTCHED = {**HOLDING, "fingers_r": (34, 0, 0), "fingers_l": (34, 0, 0)}
WRENCHED = {**CLUTCHED, "chest": (2, 0, 14), "head": (-20, -14, -8), "jaw": (4, 0, 0)}
LUNGED = {k: v for k, v in SCREAMING.items() if "arm" not in k and "hand" not in k}
KILL = [
    (0.0, LUNGED), (4 / KILL_FRAMES, {**LUNGED, "fingers_r": (-4, 0, 0), "fingers_l": (-4, 0, 0)}), (9 / KILL_FRAMES, HOLDING),
    (13 / KILL_FRAMES, CLUTCHED), (15 / KILL_FRAMES, CLUTCHED), (17 / KILL_FRAMES, WRENCHED), (21 / KILL_FRAMES, WRENCHED),
    (1.0, {**HOLDING, "head": (-14, -4, 0), "fingers_r": (-10, 0, 0), "fingers_l": (-10, 0, 0), "jaw": (30, 0, 0)}),
]
GRIP = [
    (0.0, (0.97, 1.6, 0.39, 0, 0)), (3 / KILL_FRAMES, (0.99, 1.9, 0.38, 0, 0.6)), (5 / KILL_FRAMES, (0.99, 2.03, 0.29, 0, 1)),
    (8 / KILL_FRAMES, (1.0, 2.05, 0.215, 0, 1)), (14 / KILL_FRAMES, (1.01, 2.06, 0.13, -4, 1)), (15 / KILL_FRAMES, (1.01, 2.06, 0.12, -8, 1)),
    (17 / KILL_FRAMES, (0.93, 2.15, 0.14, 55, 0.3)), (21 / KILL_FRAMES, (0.8, 2.13, 0.15, 52, 0)), (1.0, (0.72, 2.08, 0.3, 20, 0)),
]


def kill(rig, t):
    pose = between(KILL, t, False)
    ahead, height, apart, turned, press = between([(at, {"grip": grip}) for at, grip in GRIP], t, False)["angles"]["grip"]
    down, forward = hand_axes()
    hanging = np.column_stack((down, forward, np.cross(forward, down)))
    limbs = []
    for n, s in SIDES:
        # Of the right hand: from held out on either side of the head to laid across the face, fingers up and inward.
        fingers = unit((1 - press) * np.array([-0.32, 1, 0.12]) + press * np.array([-0.66, 0.08, 0.75]))
        palm = (1 - press) * np.array([-1, -0.32, 0]) + press * np.array([-0.1, 1, 0])
        palm = unit(palm - fingers * (palm @ fingers))
        held = np.column_stack((fingers, np.cross(fingers, palm), palm)) @ hanging.T
        mirror = np.diag((s, 1, 1))
        # Turned to its left: the right hand goes forward and the left comes back.
        wrench = np.array(Matrix.Rotation(radians(turned), 3, "Z") @ Matrix.Rotation(radians(-0.35 * turned), 3, "Y"))
        # One hand lies a little lower, and over the other.
        over = np.array([0, -0.022, -0.045]) * press * (s < 0)
        wrist = np.array([0, ahead, height]) + wrench @ (np.array([s * apart, -0.17, -0.05]) + over)
        limbs.append((f"upper_arm_{n}", f"forearm_{n}", f"hand_{n}", tuple(wrist), (0.7 * s, -0.4, -0.6), Matrix((wrench @ mirror @ held @ mirror).tolist())))
    return {**pose, "limbs": limbs}


def crouching_over(sink, hunch, head_down, pull, tilt):
    return {"lift": (0, -0.1, sink), "hips": (10, 0, 0), "spine": (hunch * 0.45, 0, 0), "chest": (hunch * 0.55, tilt * 0.4, 0), "neck": (22, 0, 0),
            "head": (head_down + 12, tilt, 0), "upper_arm_r": (hunch + 14 - pull, 10, 0), "forearm_r": (24 + pull * 1.6, -22, 0), "hand_r": (12, 0, 0), "fingers_r": (30 + pull, 0, 0),
            "upper_arm_l": (hunch + 18 + pull, -10, 0), "forearm_l": (28 - pull * 1.4, 22, 0), "hand_l": (12, 0, 0), "fingers_l": (36 - pull, 0, 0),
            "robe": (10, 0, 0)}


FEED = [
    (0.0, crouching_over(-0.78, 56, 14, 0, 6)), (0.16, crouching_over(-0.81, 63, 24, 6, 2)), (0.3, crouching_over(-0.77, 52, 6, -5, -8)),
    (0.5, crouching_over(-0.80, 61, 22, 3, -4)), (0.66, crouching_over(-0.81, 64, 26, 7, 3)), (0.84, crouching_over(-0.76, 48, 0, -7, 11)),
]


# ---- pictures

def cloth(name, height, width, colour, wear):
    picture = fill(height, width, colour)
    folds = noise(f"{name}/folds", height, width, (3, 5), octaves=4)
    picture *= (0.55 + 0.9 * folds)[..., None]
    dirt = noise(f"{name}/dirt", height, width, (4, 4), octaves=5)
    picture = mix(picture, wear, smoothstep(0.5, 0.8, dirt) * 0.6)
    return picture + (grain(f"{name}/weave", height, width)[..., None] - 0.5) * 0.05


def spot(height, width, x, y, rx, ry, soft=0.5):
    """1 inside an oval at (x, y), all as shares of the picture, y down."""
    across = (np.arange(width) + 0.5)[None, :] / width
    down = (np.arange(height) + 0.5)[:, None] / height
    return 1 - smoothstep(1 - soft, 1 + soft, np.hypot((across - x) / rx, (down - y) / ry))


def skin(name, height, width):
    picture = fill(height, width, 0x674738)
    picture *= (0.8 + 0.4 * noise(f"{name}/tone", height, width, (3, 3), octaves=5))[..., None]
    return picture


def face(size):
    """What `flat` puts on the front of the head: 22 cm across, 28 cm from the collar up."""
    picture = skin("face", size, size)
    v = lambda z: 1 - (z - 1.5) / 0.28
    u = lambda x: 0.5 + x / 0.22
    picture = mix(picture, 0x33241C, spot(size, size, 0.5, v(1.57), 0.25, 0.19, 0.6) * 0.45 * (0.6 + 0.4 * grain("face/stubble", size, size)))
    for s in (-1, 1):
        picture = mix(picture, 0x2A1B16, spot(size, size, u(0.031 * s), v(1.65), 0.1, 0.055, 0.7) * 0.75)
        picture = mix(picture, 0xA59A8C, spot(size, size, u(0.031 * s), v(1.65), 0.052, 0.018, 0.25) * 0.9)
        picture = mix(picture, 0x0D0908, spot(size, size, u(0.031 * s), v(1.651), 0.024, 0.024, 0.25))
        picture = mix(picture, 0x15100D, spot(size, size, u(0.034 * s), v(1.673), 0.09, 0.016, 0.5) * 0.85)
    picture = mix(picture, 0x532E28, spot(size, size, 0.5, v(1.585), 0.1, 0.022, 0.5) * 0.8)
    return mix(picture, 0x1E0F0D, spot(size, size, 0.5, v(1.585), 0.09, 0.005, 0.5) * 0.8)


def shirt_front(size):
    picture = cloth("shirt_front", size, size, 0x3E484F, 0x2A2824)
    across = np.abs((np.arange(size) + 0.5) / size - 0.5)[None, :] * np.ones((size, 1))
    picture = mix(picture, 0x2C3337, (smoothstep(0.026, 0.03, across) - smoothstep(0.032, 0.038, across)) * 0.7)
    for i in range(6):
        picture = mix(picture, 0xA9ACA6, spot(size, size, 0.5, 0.14 + 0.155 * i, 0.011, 0.011, 0.3) * 0.9)
    pocket = spot(size, size, 0.32, 0.34, 0.075, 0.09, 0.02) - spot(size, size, 0.32, 0.34, 0.066, 0.08, 0.02)
    return mix(picture, 0x2C3337, np.clip(pocket, 0, 1) * 0.6)


def paint():
    atlas = Atlas("characters", 512)
    tiles = {
        "shirt_front": atlas.add("shirt_front", shirt_front(176), 0.95),
        "shirt_back": atlas.add("shirt_back", cloth("shirt_back", 176, 128, 0x3E484F, 0x2A2824), 0.95),
        "trousers": atlas.add("trousers", cloth("trousers", 176, 128, 0x2C2D2B, 0x1D1B19), 0.95),
        "face": atlas.add("face", face(160), 0.7),
        "skin": atlas.add("skin", skin("skin", 128, 128), 0.7),
        "shroud": atlas.add("shroud", cloth("shroud", 128, 64, 0x121313, 0x0A0A0A), 1.0),
        "hair": atlas.add("hair", cloth("hair", 64, 64, 0x17130F, 0x0C0A08), 0.8),
        "shoe": atlas.add("shoe", cloth("shoe", 64, 64, 0x2A2522, 0x4A4740), 0.75),
        "steel": atlas.add("steel", cloth("steel", 64, 64, 0x34383B, 0x1B1C1D), 0.45, 0.6),
    }
    return atlas.material(), tiles


def main():
    reset_scene()
    bpy.context.scene.render.fps = FPS
    material, tiles = paint()

    player = player_rig()
    player_body(player, tiles).build(material)
    player_clips(player)
    piece("player", player.obj, (1, 1), 1.76)

    hands = hands_rig()
    hands_body(hands, tiles).build(material)
    hands.clip("idle", 120, lambda t: between(HANDS_IDLE, t, True))
    hands.clip("raise", 12, lambda t: between(HANDS_RAISE, t, False))
    hands.clip("lower", 8, lambda t: between(HANDS_LOWER, t, False))
    piece("hands", hands.obj, (1, 1), 0)

    entity = entity_rig()
    entity_body(entity, tiles).build(material)
    entity.clip("idle", 210, lambda t: between(still(IDLE), t, True))
    entity.clip("glide", 90, lambda t: between(still(GLIDE), t, True))
    entity.clip("stalk", 54, lambda t: between(still(STALK), t, True))
    entity.clip("reach", 24, lambda t: between(still(REACH), t, False))
    entity.clip("feed", 120, lambda t: between(still(FEED), t, True))
    entity.clip("scream", 24, scream)
    entity.clip("kill", 27, lambda t: kill(entity, t))
    piece("entity", entity.obj, (1, 1), 2.6)

    print("exported", export_pack(out_path()))


main()
