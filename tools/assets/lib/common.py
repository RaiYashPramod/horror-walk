"""What every pack script needs: an empty scene, seeded randomness, the list of pieces and the export.

Blender's x is the map's columns, its y the map's rows and its z up; all in metres. A piece's front faces +y. The
client draws it that way round, unmirrored, with its front turned to any yaw it likes (`placePiece` in assets.ts).
"""
import os
import random
import sys
import zlib

import bpy

CELL = 0.5
# How far decoration may stick out of a footprint before it would look like something to bump into.
OVERHANG = 0.1

_pieces = {}


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    _pieces.clear()


def seed(name):
    """The same number on every run, unlike `hash`."""
    return zlib.crc32(name.encode())


def rng(name):
    return random.Random(seed(name))


def out_path():
    """Where build.sh wants the pack: `blender ... --python kit.py -- <path>`."""
    return sys.argv[sys.argv.index("--") + 1]


def _tris(obj):
    return sum(len(p.vertices) - 2 for p in obj.data.polygons) if obj.type == "MESH" else 0


def _family(obj):
    return [obj, *obj.children_recursive]


def piece(name, obj, footprint, height, gap=None, overhang=OVERHANG, passable=False):
    """Puts `obj`, a mesh or an armature with its meshes, into the pack as the piece `name`.

    `footprint` is in cells along x and y; `height` in metres. The object's origin has to be on the floor, at the
    centre of the footprint. A piece without bones has exactly one material, since the client draws it in one call.
    Name a rig's actions `<name>:<clip>`. `gap` is for what hangs in front of a solid wall: how far its foot is off the
    floor, in metres. check.mjs refuses one that somebody might try to crawl through. `overhang` is for the few things
    that really do stick out of a wall further than decoration may. `passable` is for what hangs where people walk: they
    can push through it, and it has to look like that.
    """
    if name in _pieces:
        raise ValueError(f"two pieces are called {name}")
    bpy.context.view_layer.update()
    if any(abs(a - (r == c)) > 1e-6 for r, row in enumerate(obj.matrix_world) for c, a in enumerate(row)):
        raise ValueError(f"{name}: move, turn and scale the mesh, not the object")
    if obj.type == "MESH":
        if len(obj.data.materials) != 1:
            raise ValueError(f"{name}: has {len(obj.data.materials)} materials, not 1")
        for axis in (0, 1):
            reach = max(abs(v.co[axis]) for v in obj.data.vertices)
            if reach > footprint[axis] * CELL / 2 + overhang + 1e-6:
                raise ValueError(f"{name}: reaches {reach:.2f} m along {'xy'[axis]}, too far out of its footprint")
    obj.name = name
    if obj.name != name:
        raise ValueError(f"{name}: another object has that name")
    obj.data.name = name
    obj["footprint"] = [int(cells) for cells in footprint]
    obj["height"] = float(height)
    if gap is not None:
        obj["gap"] = float(gap)
    if passable:
        obj["passable"] = 1
    _pieces[name] = obj


def export_pack(path, *, draco=True):
    """Writes every piece to a .glb. Returns its size, its triangles and the names of its pieces."""
    names = sorted(_pieces)
    keep = {o for name in names for o in _family(_pieces[name])}
    for obj in bpy.context.scene.objects:
        obj.select_set(obj in keep)
    result = bpy.ops.export_scene.gltf(
        filepath=path,
        check_existing=False,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_extras=True,
        export_apply=False,  # It would drop shape keys; apply modifiers in the script instead.
        export_image_format="WEBP",
        export_image_quality=85,
        export_vertex_color="ACTIVE",  # Only the entity has any: what `TONES` in characters.py says.
        export_all_vertex_colors=False,
        export_cameras=False,
        export_lights=False,
        export_draco_mesh_compression_enable=draco,
        export_draco_mesh_compression_level=6,
        export_draco_position_quantization=14,
        export_draco_normal_quantization=10,
        export_draco_texcoord_quantization=12,
        export_animations=bool(bpy.data.actions),
        export_animation_mode="ACTIONS",
    )
    if result != {"FINISHED"}:
        raise RuntimeError(f"the glTF exporter gave up on {path}")
    return {"bytes": os.path.getsize(path), "tris": sum(_tris(o) for o in keep), "pieces": names}
