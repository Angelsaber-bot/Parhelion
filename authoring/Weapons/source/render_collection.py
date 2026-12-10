"""Round-trip GLBs through Blender, render all eight, save review master."""
import bpy,sys,json,math
from pathlib import Path
from mathutils import Vector
HERE=Path(__file__).resolve().parent;OUT=HERE.parent;sys.path.insert(0,str(HERE))
import common as C
from build_weapons import reset,config,camera,area,bounds
NAMES=[('01_Dawn_AR','DAWN','ASSAULT RIFLE'),('02_Firefly_SMG','FIREFLY','SUBMACHINE GUN'),('03_Afterglow_Shotgun','AFTERGLOW','SHOTGUN'),('04_Meridian_DMR','MERIDIAN','MARKSMAN RIFLE'),('05_Longnight_Sniper','LONGNIGHT','SNIPER RIFLE'),('06_Refract_Blade','REFRACT','SINGLE-HANDED BLADE'),('07_Meteor_Polearm','METEOR','POLEARM'),('08_Faultline_Hammer','FAULTLINE','SCI-FI WARHAMMER')]
reset();reports=[];roots=[]
for index,(name,title,role) in enumerate(NAMES):
    before=set(bpy.data.objects);bpy.ops.import_scene.gltf(filepath=str(OUT/'glb'/f'{name}.glb'))
    new=list(set(bpy.data.objects)-before);root=next(o for o in new if o.parent is None);bpy.context.view_layer.update()
    mesh=[o for o in new if o.type=='MESH'];pts=[o.matrix_world@Vector(v) for o in mesh for v in o.bound_box]
    lo=Vector(tuple(min(p[i] for p in pts) for i in range(3)));hi=Vector(tuple(max(p[i] for p in pts) for i in range(3)))
    tris=0
    for o in mesh:o.data.calc_loop_triangles();tris+=len(o.data.loop_triangles)
    src=json.loads((OUT/'checks'/f'{name}_mesh.json').read_text());assert src['triangles']==tris
    assert all(o.data.uv_layers for o in mesh)
    reports.append({'asset':name,'import_triangles':tris,'original_triangles':src['triangles'],'uv0_retained':True,'mesh_parts':len(mesh),'materials':len({m.name for o in mesh for m in o.data.materials}),'status':'PASS'})
    # Display-only layout transform. Export files remain at their original grip origins.
    col=index%2;row=index//2;cx=-2.78 if col==0 else 2.78;cz=3.65-row*2.3
    scale= min(1.0,4.45/(hi.x-lo.x))
    if index==5:scale=1.47
    if index==7:scale=1.22
    root.scale*=scale;root.location=Vector((cx,0,cz))-(lo+hi)/2*scale
    root.rotation_euler[0]=math.radians(8);root.rotation_euler[2]=math.radians(-5)
    root['display_layout_only']=True;roots.append(root)
C.begin_asset('EDITORIAL_PRESENTATION')
C.material('board','14222B',.10,.58);C.material('panel','1A2C34',.12,.48);C.material('caption','D5E4DD',.0,.65,.25);C.material('muted','7F969D',.0,.65,.20)
C.box('Infinite background',(0,1,-.2),(300,.1,300),'board',0)
for i,(name,title,role) in enumerate(NAMES):
    col=i%2;row=i//2;cx=-2.78 if col==0 else 2.78;cz=3.65-row*2.3
    C.box('Editorial display cell',(cx,.65,cz+.04),(5.20,.10,2.10),'panel',.025)
    C.box('Label underline',(cx-1.83,-.48,cz+.87),(.70,.008,.012),'copper',.001)
    C.text_obj('Model title',f'{i+1:02d}  {title}',(cx-2.37,-.51,cz+.72),.145,'caption')
    C.text_obj('Role label',role,(cx-2.36,-.51,cz+.51),.068,'muted')
    C.text_obj('Model series','PH / WAYFARER',(cx+1.22,-.51,cz-.87),.059,'muted')
C.text_obj('Project title','P A R H E L I O N',(-5.15,-.55,5.40),.35,'caption')
C.text_obj('Collection subtitle','WAYFARER ARMORY     /     FIRST COLLECTION',(-5.12,-.55,4.98),.095,'muted')
C.text_obj('Edition','GAME ART  /  2026.10', (3.25,-.55,5.34),.09,'caption')
C.box('Header rule',(0,-.52,4.70),(10.3,.012,.016),'copper',.001)
C.text_obj('Footer','8 ORIGINAL SILHOUETTES     /     EDITABLE MESHES     /     GLTF 2.0 PBR',(-5.12,-.55,-4.72),.082,'caption')
C.text_obj('Disclaimer','DISPLAY SCALE VARIES   -   EXTERIOR-ONLY FICTIONAL GAME ASSETS',(-5.12,-.55,-4.94),.060,'muted')
camera((0,-30,.20),(0,0,.20),11.35)
area('Collection key',(-4,-8,8),(0,0,0),1650,9,(.85,.94,1))
area('Collection fill',(6,-6,1),(0,0,0),1150,7,(.65,.85,1))
area('Collection lower softbox',(-3,-4,-6),(0,0,0),850,5,(1,.82,.60))
config(128,2400,2300);bpy.context.scene.world.node_tree.nodes['Background'].inputs[1].default_value=.5
bpy.context.scene.render.filepath=str(OUT/'previews'/'00_Parhelion_Armory_Collection.png')
(OUT/'checks'/'glb_roundtrip.json').write_text(json.dumps({'results':reports,'all_passed':True,'preview_is_glb_roundtrip':True},indent=2))
for screen in bpy.data.screens:
    for a in screen.areas:
        if a.type=='VIEW_3D':a.spaces.active.region_3d.view_perspective='CAMERA';a.spaces.active.shading.type='MATERIAL'
bpy.ops.wm.save_as_mainfile(filepath=str(OUT/'blender'/'00_Parhelion_Armory_Master.blend'))
bpy.ops.render.render(write_still=True)
print('ROUNDTRIP_COLLECTION_DONE',flush=True)
