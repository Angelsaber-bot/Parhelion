"""Run: blender -b --python source/build_weapons.py -- --asset all --render
No third-party models or textures. Original exterior-only fictional game art.
"""
import bpy, os, sys, json, math, argparse
from mathutils import Vector
from pathlib import Path
HERE=Path(__file__).resolve().parent; OUT=HERE.parent
sys.path.insert(0,str(HERE))
import common as C
import gun_models as G

def reset():
    bpy.ops.object.select_all(action='SELECT');bpy.ops.object.delete(use_global=False)
    for c in list(bpy.data.collections):
        if c.name!='Collection':bpy.data.collections.remove(c)
    C.init_materials();sc=bpy.context.scene;sc.unit_settings.system='METRIC';sc.unit_settings.scale_length=1

def bounds(root):
    pts=[o.matrix_world@Vector(v) for o in root.children if o.type=='MESH' for v in o.bound_box]
    lo=Vector(tuple(min(p[i] for p in pts) for i in range(3)));hi=Vector(tuple(max(p[i] for p in pts) for i in range(3)))
    return lo,hi

def camera(loc,target,ortho):
    bpy.ops.object.camera_add(location=loc);o=bpy.context.object;o.name='Studio_Camera'
    o.rotation_euler=(Vector(target)-o.location).to_track_quat('-Z','Y').to_euler();o.data.type='ORTHO';o.data.ortho_scale=ortho;bpy.context.scene.camera=o;return o

def area(name,loc,target,power,size,color):
    bpy.ops.object.light_add(type='AREA',location=loc);l=bpy.context.object;l.name=name;l.data.energy=power;l.data.shape='DISK';l.data.size=size;l.data.color=color
    l.rotation_euler=(Vector(target)-l.location).to_track_quat('-Z','Y').to_euler();return l

def config(samples=48,w=1800,h=1150):
    sc=bpy.context.scene;sc.render.engine='CYCLES';sc.cycles.samples=samples;sc.cycles.use_denoising=False;sc.cycles.max_bounces=6
    sc.render.resolution_x=w;sc.render.resolution_y=h;sc.render.resolution_percentage=100
    sc.render.image_settings.file_format='PNG';sc.render.film_transparent=False
    sc.world.use_nodes=True;sc.world.node_tree.nodes['Background'].inputs[0].default_value=(.025,.041,.052,1);sc.world.node_tree.nodes['Background'].inputs[1].default_value=.35
    sc.view_settings.view_transform='AgX';sc.view_settings.look='AgX - Medium High Contrast'

def stage(root):
    lo,hi=bounds(root);mid=(lo+hi)/2;length=hi.x-lo.x
    C.begin_asset('PRESENTATION')
    C.material('stage','101C25',.25,.45)
    C.box('Studio ground',(0,0,lo.z-.23),(200,200,.15),'stage',.02)
    # Product plinth, restrained bronze detail on the leading edge.
    C.box('Floating display',(mid.x,0,lo.z-.10),(length*1.1,1.30,.10),'stage',.035)
    C.box('Plinth signature',(mid.x-length*.35,-.651,lo.z-.10),(.22,.006,.026),'copper',.004)
    for i in range(3):C.box('Plinth index',(mid.x+length*.4+i*.028,-.652,lo.z-.10),(.012,.006,.025),'steel',.001)
    camera((mid.x+length*.72,-length*2.0,mid.z+length*.82),mid,length*1.28)
    area('Large ivory key',(mid.x-length*.5,-3.3,6),mid,700,4.5,(.86,.94,1))
    area('Soft front fill',(mid.x+3,-1.5,2.3),mid,260,3,(.55,.83,1))
    area('Warm separation',(mid.x+1,3,4),mid,900,3,(1,.77,.48))
    area('Top strip',(mid.x-1,1,6),mid,450,2,(.7,1,1))
    return lo,hi

def export_asset(root):
    bpy.ops.object.select_all(action='DESELECT');root.select_set(True)
    for o in root.children:o.select_set(True)
    bpy.context.view_layer.objects.active=root
    path=OUT/'glb'/f'{root.name[:-5]}.glb'
    bpy.ops.export_scene.gltf(filepath=str(path),export_format='GLB',use_selection=True,export_apply=True,export_yup=True,export_texcoords=True,export_normals=True,export_materials='EXPORT',export_extras=True,export_animations=False)
    return path

def audit(root):
    lo,hi=bounds(root);data={'asset':root.name[:-5],'blender_version':bpy.app.version_string,'coordinate_system':'Blender +X forward +Z up; glTF +X forward +Y up','parts':[],'triangles':0,'vertices':0,'material_slots':0,'finite_vertices':True,'uv0':True,'zero_area_faces':0}
    for o in root.children:
        if o.type!='MESH':continue
        m=o.data;m.calc_loop_triangles();tris=len(m.loop_triangles)
        data['parts'].append({'name':o.name,'triangles':tris,'vertices':len(m.vertices),'pivot':[round(x,5) for x in o.location],'materials':len(m.materials)})
        data['triangles']+=tris;data['vertices']+=len(m.vertices);data['material_slots']+=len(m.materials)
        data['finite_vertices'] &= all(math.isfinite(c) for v in m.vertices for c in v.co)
        data['uv0'] &= bool(m.uv_layers)
        data['zero_area_faces']+=sum(1 for p in m.polygons if p.area<1e-12)
    data['game_art_bounds_units']=[round(x,4) for x in hi-lo]
    (OUT/'checks'/f'{data["asset"]}_mesh.json').write_text(json.dumps(data,ensure_ascii=False,indent=2));print('AUDIT',json.dumps(data),flush=True)
    return data

def render_one(name,fn,do_render=True,quick=False):
    reset();root=fn();bpy.context.view_layer.update();audit(root);export_asset(root);stage(root);config(48 if quick else 128,1280 if quick else 2000,820 if quick else 1280)
    for s in bpy.data.screens:
        for a in s.areas:
            if a.type=='VIEW_3D':
                a.spaces.active.region_3d.view_perspective='CAMERA';a.spaces.active.shading.type='MATERIAL'
    bpy.ops.wm.save_as_mainfile(filepath=str(OUT/'blender'/f'{name}.blend'))
    if do_render:
        bpy.context.scene.render.filepath=str(OUT/'previews'/f'{name}.png');bpy.ops.render.render(write_still=True)
    print('DONE_ASSET '+name,flush=True)

def main():
    p=argparse.ArgumentParser();p.add_argument('--asset',default='all');p.add_argument('--render',action='store_true');p.add_argument('--quick',action='store_true');args=p.parse_args(sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else [])
    fns={'01_Dawn_AR':G.build_ar,'02_Firefly_SMG':G.build_smg,'03_Afterglow_Shotgun':G.build_shotgun,'04_Meridian_DMR':G.build_dmr,'05_Longnight_Sniper':G.build_sniper}
    try:
        import melee_models as M
        fns.update({'06_Refract_Blade':M.build_blade,'07_Meteor_Polearm':M.build_polearm,'08_Faultline_Hammer':M.build_hammer})
    except ImportError:pass
    for name,fn in fns.items():
        if args.asset in ['all',name]:render_one(name,fn,args.render,args.quick)
if __name__=='__main__':main()
