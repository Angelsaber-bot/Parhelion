"""Finalize existing native meshes: remove zero-area bevel slivers, re-audit/export."""
import bpy,bmesh,sys,json
from pathlib import Path
HERE=Path(__file__).resolve().parent;OUT=HERE.parent;sys.path.insert(0,str(HERE))
from build_weapons import export_asset,audit
from common import clean_mesh
report=[]
for p in sorted((OUT/'blender').glob('*.blend')):
    if p.stem.startswith('00_'):continue
    bpy.ops.wm.open_mainfile(filepath=str(p));root=next(o for o in bpy.context.scene.objects if o.name==p.stem+'_ROOT');removed=0
    for o in root.children:
        if o.type!='MESH':continue
        bpy.ops.object.select_all(action='DESELECT');o.select_set(True);bpy.context.view_layer.objects.active=o
        removed+=clean_mesh(o)
    bpy.context.view_layer.update();r=audit(root);assert r['zero_area_faces']==0
    for screen in bpy.data.screens:
        for a in screen.areas:
            if a.type=='VIEW_3D':a.spaces.active.region_3d.view_perspective='CAMERA';a.spaces.active.shading.type='MATERIAL'
    export_asset(root);bpy.ops.wm.save_as_mainfile(filepath=str(p));report.append({'asset':p.stem,'removed_zero_area_faces':removed,'remaining_zero_area_faces':0})
(OUT/'checks'/'mesh_cleanup.json').write_text(json.dumps(report,indent=2));print('CLEANUP_DONE')
