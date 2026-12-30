#!/bin/sh
# Makes every pack of models in client/public/assets/ from the Blender scripts beside this file.
#
#   tools/assets/build.sh
#
# Needs Node and Blender: $BLENDER, else `blender` on PATH, else the one in /Applications. Prints what each pack
# weighs, and fails if one is over budget or not what the client expects; the packs in the repository are then left as
# they were. The same Blender makes the same bytes every time, so a second run changes nothing.
set -eu

# One line a pack, made by <pack>.py. Triangles are allowed per piece, by the start of its name; `*` is any other piece.
#   pack  max-bytes  max-triangles...
BUDGETS='
    kit   2500000    breaker_=300 cover_=200 *=600
    characters   2000000    *=6000
'
# What the client asks each pack for. A piece that is not on this list, or is on it but not in the pack, fails the
# build; the client would only draw a grey box in its place. Words that end in a colon name the pack.
PIECES='
    kit:
        wall_panel_a wall_panel_b wall_panel_c wall_panel_d wall_panel_e wall_panel_half_a
        wall_outer_a wall_outer_half_a wall_corner pillar
        floor_tile_a floor_tile_b floor_tile_c floor_tile_d floor_tile_half_a floor_tarmac floor_tarmac_half
        ceiling_tile_a ceiling_tile_b ceiling_tile_missing ceiling_tile_hanging ceiling_tile_half_a
        breaker_box breaker_box_on cover_strips cover_sheet tube_fixture tube_fixture_dead
        shopfront_frame shopfront_frame_half shutter_closed shutter_half gate_shutter exit_door
        exit_sign exit_sign_dead railing
    characters:
        player hands entity
'
MAX_TOTAL_BYTES=10000000

here="$(cd "$(dirname "$0")" && pwd)"
out="$here/../../client/public/assets"

if [ -n "${BLENDER:-}" ]; then
    blender="$BLENDER"
elif command -v blender >/dev/null 2>&1; then
    blender=blender
else
    blender=/Applications/Blender.app/Contents/MacOS/Blender
fi
for tool in "$blender" node; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        echo "build.sh: cannot run $tool; install it, or point \$BLENDER at Blender" >&2
        exit 1
    fi
done

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
trap 'exit 1' INT TERM HUP
mkdir "$work/packs"

# Python orders sets of strings differently on every run unless the hash seed is fixed, and the exporter uses such
# sets. Blender only reads the seed together with the rest of Python's environment, so that is cleared.
unset PYTHONPATH PYTHONHOME PYTHONSTARTUP
export PYTHONHASHSEED=0 PYTHONDONTWRITEBYTECODE=1

for pack in $(echo "$BUDGETS" | awk 'NF { print $1 }'); do
    echo "building $pack"
    # Without --python-exit-code Blender would report success after a script fails.
    if ! "$blender" --background --factory-startup --python-use-system-env --python-exit-code 1 \
        --python "$here/$pack.py" -- "$work/packs/$pack.glb" >"$work/log" 2>&1 || [ ! -s "$work/packs/$pack.glb" ]; then
        cat "$work/log" >&2
        echo "build.sh: $pack.py failed, see above" >&2
        exit 1
    fi
done

echo "$BUDGETS" | node "$here/check.mjs" "$work/packs" "$MAX_TOTAL_BYTES" "$work/manifest.json" "$PIECES"

mkdir -p "$out"
# Files that did not change are not touched, so a dev server that is watching stays quiet.
for file in "$work"/packs/*.glb; do
    cmp -s "$file" "$out/${file##*/}" || cp "$file" "$out/"
done
cmp -s "$work/manifest.json" "$here/manifest.json" || cp "$work/manifest.json" "$here/"
