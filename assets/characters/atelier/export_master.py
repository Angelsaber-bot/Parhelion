"""Export a World GLB from one open Parhelion master in a disposable Blender process.

blender -b Jeanne_Master.blend --python-exit-code 1 -P export_master.py -- /path/jeanne.glb
The GLB is the only file written. The editable scene is never saved by this script.
"""

import sys
from pathlib import Path

import bpy
import numpy as np


def select(objects, active):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = active


def runtime_color(obj):
    """Resolve per-material authored colours to the single glTF COLOR_0 channel."""
    mesh = obj.data
    count = len(mesh.loops)
    colors = np.ones((count, 4), dtype=np.float32)
    indices = np.empty(len(mesh.polygons), dtype=np.int32)
    lengths = np.empty_like(indices)
    mesh.polygons.foreach_get("material_index", indices)
    mesh.polygons.foreach_get("loop_total", lengths)
    per_corner = np.repeat(indices, lengths)
    for index, material in enumerate(mesh.materials):
        nodes = material.node_tree.nodes if material and material.node_tree else ()
        node = next((n for n in nodes if n.type == "VERTEX_COLOR" and any(s.is_linked for s in n.outputs)), None)
        if not node or not mesh.color_attributes:
            continue
        attr = (mesh.color_attributes.get(node.layer_name) if node.layer_name else
                mesh.color_attributes[mesh.color_attributes.render_color_index])
        if attr is None:
            continue
        data = np.empty((len(attr.data), 4), dtype=np.float32)
        attr.data.foreach_get("color", data.ravel())
        if attr.domain == "POINT":
            vertices = np.empty(count, dtype=np.int32)
            mesh.loops.foreach_get("vertex_index", vertices)
            data = data[vertices]
        mask = per_corner == index
        colors[mask] = data[mask]
    target = mesh.color_attributes.new(name="Runtime tint", type="FLOAT_COLOR", domain="CORNER")
    target.data.foreach_set("color", colors.ravel())


def export(destination):
    scene = bpy.context.scene
    rig = next(obj for obj in scene.objects if obj.type == "ARMATURE")
    meshes = [obj for obj in scene.objects if obj.get("export_family") in ("Body", "Face")]
    if not meshes or not bpy.app.background:
        raise RuntimeError("Open an authoring master with Blender in background mode.")
    if any(not image.packed_file for image in bpy.data.images if image.type == "IMAGE"):
        raise ValueError("A production texture is unpacked.")

    for action in list(bpy.data.actions):
        if action.name.startswith("Archive •"):
            bpy.data.actions.remove(action)
    scene.frame_set(1)
    export_objects = [rig, *(obj for obj in rig.children if obj.type == "EMPTY")]
    groups = {family: sorted((obj for obj in meshes if obj["export_family"] == family), key=lambda obj: obj.name)
              for family in ("Body", "Face")}
    for family, group in groups.items():
        # Choose the original multi-UV costume mesh first, and the shared expression control for the face.
        primary = (max(group, key=lambda obj: (len(obj.data.uv_layers), len(obj.data.vertices)))
                   if family == "Body" else next(obj for obj in group if obj.name == "Face"))
        for obj in group:
            if obj.data.shape_keys and obj != primary:
                obj.data.shape_keys.animation_data_clear()
            select([obj], obj)
            construction = [mod for mod in obj.modifiers if mod.type != "ARMATURE"]
            for modifier in construction:
                bpy.ops.object.modifier_apply(modifier=modifier.name)
            # Bevel interpolation can differ by one float ULP between Blender processes.
            # Snap only evaluated construction UVs, well below one texture pixel.
            if construction:
                for uv in obj.data.uv_layers:
                    coords = np.empty(len(uv.data) * 2, dtype=np.float32)
                    uv.data.foreach_get("uv", coords)
                    coords = np.floor(coords.astype(np.float64) * 16384 + .417) / 16384
                    uv.data.foreach_set("uv", coords.astype(np.float32))
            runtime_color(obj)
        select(group, primary)
        bpy.ops.object.join()
        primary.name = scene["runtime_" + family.lower() + "_name"]
        export_objects.append(primary)
    select(export_objects, rig)
    destination.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(destination), export_format="GLB", use_selection=True,
        export_animations=True, export_animation_mode="ACTIONS", export_force_sampling=False,
        export_anim_slide_to_zero=True, export_anim_single_armature=False, export_morph_animation=False,
        export_morph_normal=False, export_extras=False, export_cameras=False, export_lights=False,
        export_vertex_color="NAME", export_vertex_color_name="Runtime tint", export_all_vertex_colors=False, export_yup=True,
    )


if __name__ == "__main__":
    export(Path(sys.argv[sys.argv.index("--") + 1]).resolve())
