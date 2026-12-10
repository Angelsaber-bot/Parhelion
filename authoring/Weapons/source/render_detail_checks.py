"""Supplementary GLB rear three-quarter, first-person-detail review renders."""
import bpy,sys,json,math
from pathlib import Path
from mathutils import Vector
HERE=Path(__file__).resolve().parent;OUT=HERE.parent;sys.path.insert(0,str(HERE))
import common as C
from build_weapons import reset,config,area
(OUT/'previews'/'detail_views').mkdir(exist_ok=True)
for path in sorted((OUT/'glb').glob('*.glb')):
    if '--guns' in sys.argv and int(path.stem[:2])>5:continue
    reset();bpy.ops.import_scene.gltf(filepath=str(path));meshes=[o for o in bpy.context.scene.objects if o.type=='MESH']
    pts=[o.matrix_world@Vector(v) for o in meshes for v in o.bound_box]
    lo=Vector(tuple(min(p[i] for p in pts) for i in range(3)));hi=Vector(tuple(max(p[i] for p in pts) for i in range(3)));center=(lo+hi)/2;L=hi.x-lo.x
    if path.stem[:2] in ['01','02','03','04','05']:
        target=Vector((center.x+.16,0,center.z+.12));loc=Vector((lo.x-.48,L*.48,hi.z+.68));side=1
    else:
        target=center;loc=Vector((lo.x-L*.15,-L*.65,hi.z+L*.35));side=-1
    bpy.ops.object.camera_add(location=loc);cam=bpy.context.object;cam.rotation_euler=(target-loc).to_track_quat('-Z','Y').to_euler();cam.data.type='ORTHO';cam.data.ortho_scale=L*.98;bpy.context.scene.camera=cam
    bpy.context.view_layer.update()
    view_pts=[cam.matrix_world.inverted()@p for p in pts]
    xmin,xmax=min(p.x for p in view_pts),max(p.x for p in view_pts)
    ymin,ymax=min(p.y for p in view_pts),max(p.y for p in view_pts)
    cam.location+=cam.rotation_euler.to_matrix()@Vector(((xmin+xmax)/2,(ymin+ymax)/2,0))
    cam.data.ortho_scale=max((xmax-xmin)*1.14,(ymax-ymin)*1.4*1.14)
    C.begin_asset('DETAIL_STUDIO');C.material('detail_bg','182833',.1,.6);C.box('Far backdrop',(0,-2.5*side,0),(100,.1,100),'detail_bg',0)
    area('Softbox',(-1,4*side,5),center,700,4,(.86,.94,1));area('Rim',(3,-2*side,4),center,850,3,(1,.77,.5));area('Detail fill',(-3,3*side,1),center,200,3,(.65,.85,1))
    config(64,1400,1000);bpy.context.scene.render.filepath=str(OUT/'previews'/'detail_views'/f'{path.stem}_Rear_ThreeQuarter.png');bpy.ops.render.render(write_still=True)
    print('DETAIL_DONE '+path.stem,flush=True)
