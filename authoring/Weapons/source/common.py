"""Parhelion exterior-only fictional game art. Shared Blender geometry helpers."""
import bpy, math, bmesh
from mathutils import Vector, Matrix
from collections import defaultdict
from math import pi
MATS={}; ACTIVE=None; GROUPS=defaultdict(list); ASSETS=[]
def srgb(v): return v/12.92 if v<.04045 else ((v+.055)/1.055)**2.4
def material(name,h,metal,rough,emit=0):
    m=bpy.data.materials.new('PH_'+name); m.use_nodes=True
    rgb=tuple(srgb(int(h[i:i+2],16)/255) for i in (0,2,4))
    m.diffuse_color=(*rgb,1); p=m.node_tree.nodes.get('Principled BSDF')
    p.inputs['Base Color'].default_value=(*rgb,1);p.inputs['Metallic'].default_value=metal;p.inputs['Roughness'].default_value=rough
    if emit:p.inputs['Emission Color'].default_value=(*rgb,1);p.inputs['Emission Strength'].default_value=emit
    MATS[name]=m;return m
def init_materials():
    for a in [('ivory','DFE5D9',.38,.29),('dark','223841',.72,.31),('rubber','141E25',.05,.59),('steel','8298A3',.85,.24),('copper','BA743D',.68,.3),('glow','67ECE4',.25,.2,2),('amber','FFB442',.1,.26,1.3),('glass','267B8B',.65,.14),('black','080F15',.1,.42),('white','D9F2F0',.35,.3),('red','DF624E',.2,.36)]: material(*a)
def begin_asset(name):
    global ACTIVE,GROUPS
    GROUPS=defaultdict(list)
    ACTIVE=bpy.data.collections.new(name);bpy.context.scene.collection.children.link(ACTIVE)
    return ACTIVE
def reg(o,name,mat,group,bevel=0):
    o.name=name
    for c in list(o.users_collection):c.objects.unlink(o)
    ACTIVE.objects.link(o)
    o.data.materials.append(MATS[mat]);GROUPS[group].append(o)
    if o.type=='MESH' and bevel>0:
        m=o.modifiers.new('Highlight chamfer','BEVEL');m.width=bevel;m.segments=3;m.limit_method='ANGLE'
        m=o.modifiers.new('Weighted vertex normals','WEIGHTED_NORMAL');m.keep_sharp=True;m.weight=40
    return o
def box(name,loc,dims,mat='dark',bevel=.02,group='body',rot=None):
    bpy.ops.mesh.primitive_cube_add(size=1,location=loc);o=bpy.context.object;o.dimensions=dims
    bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
    if rot:o.rotation_euler=rot
    return reg(o,name,mat,group,bevel)
def profile(name,points_xz,width,mat='ivory',y=0,bevel=.02,group='body'):
    n=len(points_xz);vs=[(x,y-width/2,z) for x,z in points_xz]+[(x,y+width/2,z) for x,z in points_xz]
    faces=[tuple(range(n-1,-1,-1)),tuple(range(n,2*n))]+[(i,(i+1)%n,(i+1)%n+n,i+n) for i in range(n)]
    mesh=bpy.data.meshes.new(name);mesh.from_pydata(vs,[],faces);mesh.update();o=bpy.data.objects.new(name,mesh);ACTIVE.objects.link(o)
    bm=bmesh.new();bm.from_mesh(mesh);bmesh.ops.recalc_face_normals(bm,faces=bm.faces);bm.to_mesh(mesh);bm.free()
    return reg(o,name,mat,group,bevel)
def ring_profile(name,outer_xz,inner_xz,width,mat='dark',y=0,bevel=.008,group='body'):
    n=len(outer_xz);assert n==len(inner_xz)
    vs=[(x,y+s*width/2,z) for s in [-1,1] for loop in [outer_xz,inner_xz] for x,z in loop]
    fs=[]
    for i in range(n):
        j=(i+1)%n
        fs += [(i,j,n+j,n+i),(2*n+i,3*n+i,3*n+j,2*n+j),(i,2*n+i,2*n+j,j),(n+i,n+j,3*n+j,3*n+i)]
    mesh=bpy.data.meshes.new(name);mesh.from_pydata(vs,[],fs);mesh.update();o=bpy.data.objects.new(name,mesh);ACTIVE.objects.link(o)
    bm=bmesh.new();bm.from_mesh(mesh);bmesh.ops.recalc_face_normals(bm,faces=bm.faces);bm.to_mesh(mesh);bm.free()
    return reg(o,name,mat,group,bevel)
def cyl(name,loc,radius,depth,mat='steel',axis='X',verts=32,group='body',bevel=.01):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts,radius=radius,depth=depth,location=loc);o=bpy.context.object
    if axis=='X':o.rotation_euler[1]=pi/2
    elif axis=='Y':o.rotation_euler[0]=pi/2
    bpy.ops.object.transform_apply(location=False,rotation=True,scale=True)
    for p in o.data.polygons:p.use_smooth=(len(p.vertices)==4)
    return reg(o,name,mat,group,bevel)
def torus(name,loc,major,minor,mat='steel',axis='X',group='body'):
    bpy.ops.mesh.primitive_torus_add(major_radius=major,minor_radius=minor,major_segments=32,minor_segments=8,location=loc);o=bpy.context.object
    if axis=='X':o.rotation_euler[1]=pi/2
    elif axis=='Y':o.rotation_euler[0]=pi/2
    bpy.ops.object.transform_apply(location=False,rotation=True,scale=True)
    for p in o.data.polygons:p.use_smooth=True
    return reg(o,name,mat,group)
def beam(name,p1,p2,width,depth,mat='dark',group='body',bevel=.01):
    a,b=Vector(p1),Vector(p2);o=box(name,(a+b)/2,(width,depth,(b-a).length),mat,bevel,group)
    o.rotation_euler=(b-a).to_track_quat('Z','Y').to_euler();return o
def line(name,points,radius,mat,group='body'):
    cr=bpy.data.curves.new(name,'CURVE');cr.dimensions='3D';cr.resolution_u=1;cr.bevel_depth=radius;cr.bevel_resolution=2
    spl=cr.splines.new('POLY');spl.points.add(len(points)-1)
    for p,c in zip(spl.points,points):p.co=(*c,1)
    o=bpy.data.objects.new(name,cr);ACTIVE.objects.link(o);return reg(o,name,mat,group)
def text_obj(name,body,loc,size,mat='dark',group='body',side=-1):
    cr=bpy.data.curves.new(name,'FONT');cr.body=body;cr.size=size;cr.extrude=.0004;cr.resolution_u=3;cr.align_y='CENTER';cr.space_character=1.15
    o=bpy.data.objects.new(name,cr);ACTIVE.objects.link(o);o.location=loc
    o.rotation_euler=(pi/2 if side<0 else pi/2,0,0 if side<0 else pi)
    return reg(o,name,mat,group)
def bolt(x,y,z,r=.025,group='body'):
    cyl('Recess washer',(x,y,z),r*1.33,.007,'black','Y',20,group,.001)
    cyl('Hex panel fastener',(x,y+(-.007 if y<0 else .007),z),r,.009,'steel','Y',6,group,.001)
    box('Fastener slot',(x,y+(-.013 if y<0 else .013),z),(r*1.1,.002,r*.18),'dark',.0005,group)
def clean_mesh(o):
    before=len(o.data.polygons)
    bm=bmesh.new();bm.from_mesh(o.data)
    bmesh.ops.dissolve_degenerate(bm,dist=1e-7,edges=list(bm.edges))
    bad=[f for f in bm.faces if f.calc_area()<1e-10]
    if bad:bmesh.ops.delete(bm,geom=bad,context='FACES_ONLY')
    loose=[v for v in bm.verts if not v.link_faces]
    if loose:bmesh.ops.delete(bm,geom=loose,context='VERTS')
    bmesh.ops.recalc_face_normals(bm,faces=list(bm.faces));bm.to_mesh(o.data);bm.free();o.data.update()
    # Blender's final polygon area calculation can differ at microscopic glyph corners.
    # Remove those exact polygons; each pass strictly reduces the finite face set.
    while True:
        ids={p.index for p in o.data.polygons if p.area<1e-12}
        if not ids:break
        bm=bmesh.new();bm.from_mesh(o.data);bm.faces.ensure_lookup_table()
        bmesh.ops.delete(bm,geom=[bm.faces[i] for i in ids],context='FACES_ONLY')
        loose=[v for v in bm.verts if not v.link_faces]
        if loose:bmesh.ops.delete(bm,geom=loose,context='VERTS')
        bm.to_mesh(o.data);bm.free();o.data.update()
    wn=o.modifiers.new('Final weighted normals','WEIGHTED_NORMAL');wn.keep_sharp=True
    bpy.context.view_layer.objects.active=o;bpy.ops.object.modifier_apply(modifier=wn.name)
    return before-len(o.data.polygons)

def finish_asset(pivots=None):
    """Bake visual modifiers; consolidate one editable mesh per animation part."""
    pivots=pivots or {};root=bpy.data.objects.new(ACTIVE.name+'_ROOT',None);ACTIVE.objects.link(root);root.empty_display_type='ARROWS';root.empty_display_size=.24
    root['asset_kind']='fictional_game_art';root['authoring_axis']='X forward / Z up';root['rig_status']='unrigged; cosmetic pivot nodes only'
    for group,obs in list(GROUPS.items()):
        if not obs:continue
        bpy.ops.object.select_all(action='DESELECT')
        for o in obs:o.select_set(True)
        bpy.context.view_layer.objects.active=obs[0]
        bpy.ops.object.convert(target='MESH')
        bpy.ops.object.join();o=bpy.context.object;o.name=ACTIVE.name+'__'+group
        clean_mesh(o)
        # Normals and UV0 are explicitly materialized. Parts remain disconnected shells by design.
        bpy.ops.object.transform_apply(location=False,rotation=True,scale=True)
        bpy.ops.object.mode_set(mode='EDIT');bpy.ops.mesh.select_all(action='SELECT');bpy.ops.mesh.normals_make_consistent(inside=False)
        bpy.ops.uv.smart_project(angle_limit=1.15192,island_margin=.015);bpy.ops.object.mode_set(mode='OBJECT')
        pos=Vector(pivots.get(group,(0,0,0)));bpy.context.scene.cursor.location=pos;bpy.ops.object.origin_set(type='ORIGIN_CURSOR')
        o.parent=root;o['cosmetic_part']=group;o['pivot_note']='art animation pivot; no physical mechanism';o['uv_note']='UV0 smart projected, nonunique across separate objects'
    bpy.context.scene.cursor.location=(0,0,0);ASSETS.append(root);return root
