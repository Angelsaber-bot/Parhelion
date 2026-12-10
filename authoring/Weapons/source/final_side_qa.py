"""Repair only inward decorative bolt islands found during back-side visual QA."""
import bpy,bmesh,sys,json
from pathlib import Path
HERE=Path(__file__).resolve().parent;OUT=HERE.parent;sys.path.insert(0,str(HERE))
from common import clean_mesh
from build_weapons import export_asset,audit
rows=[]
for name,plane in [('01_Dawn_AR',.184),('02_Firefly_SMG',.19),('03_Afterglow_Shotgun',.214),('04_Meridian_DMR',.20),('05_Longnight_Sniper',.18)]:
 p=OUT/'blender'/f'{name}.blend';bpy.ops.wm.open_mainfile(filepath=str(p));root=bpy.data.objects[name+'_ROOT']
 if root.get('bolt_outward_qa'):continue
 o=bpy.data.objects[name+'__bolt'];bpy.context.view_layer.update();bm=bmesh.new();bm.from_mesh(o.data);unseen=set(bm.verts);fixed=0
 while unseen:
  seed=unseen.pop();component={seed};stack=[seed]
  stack=[seed]
  while stack:
   v=stack.pop()
   for e in v.link_edges:
    w=e.other_vert(v)
    if w in unseen:unseen.remove(w);component.add(w);stack.append(w)
  avg=sum((o.matrix_world@v.co).y for v in component)/len(component)
  if avg<plane-.001:
   fixed+=1
   for v in component:
    pworld=o.matrix_world@v.co;pworld.y=2*plane-pworld.y;v.co=o.matrix_world.inverted()@pworld
   for f in {f for v in component for f in v.link_faces}:f.normal_flip()
 bmesh.ops.recalc_face_normals(bm,faces=list(bm.faces));bm.to_mesh(o.data);bm.free();o.data.update()
 bpy.ops.object.select_all(action='DESELECT');o.select_set(True);bpy.context.view_layer.objects.active=o;clean_mesh(o)
 assert fixed==2,(name,fixed)
 root['bolt_outward_qa']=True;bpy.context.view_layer.update();audit(root);export_asset(root);bpy.ops.wm.save_as_mainfile(filepath=str(OUT/'blender'/f'{name}.blend'))
 rows.append({'asset':name,'reoriented_cosmetic_mesh_islands':fixed,'body_unchanged':True,'pose_and_animation_pivot_unchanged':True})
(OUT/'checks'/'backside_part_qa.json').write_text(json.dumps(rows,indent=2));print('SIDE_QA_DONE')
