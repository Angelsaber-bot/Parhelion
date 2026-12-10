"""Dependency-free structural/geometry audit for the exported glTF 2.0 files."""
import json, struct, math, hashlib
from pathlib import Path
ROOT=Path(__file__).resolve().parent.parent
COMP={5120:('b',1),5121:('B',1),5122:('h',2),5123:('H',2),5125:('I',4),5126:('f',4)}
SZ={'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4,'MAT4':16}
def parse(p):
    raw=p.read_bytes();magic,version,n=struct.unpack_from('<4sII',raw)
    assert magic==b'glTF' and version==2 and n==len(raw)
    off=12;doc=None;binary=None
    while off<len(raw):
        length,typ=struct.unpack_from('<II',raw,off);off+=8;part=raw[off:off+length];off+=length
        if typ==0x4e4f534a:doc=json.loads(part)
        elif typ==0x004e4942:binary=part
    return doc,binary,raw
def acc(d,b,i):
    a=d['accessors'][i];v=d['bufferViews'][a['bufferView']];ct,size=COMP[a['componentType']];n=SZ[a['type']]
    offset=v.get('byteOffset',0)+a.get('byteOffset',0);stride=v.get('byteStride',n*size)
    return [struct.unpack_from('<'+ct*n,b,offset+j*stride) for j in range(a['count'])]
def check(p):
    d,b,raw=parse(p);triangles=0;positions=0;primcount=0;uv_ok=True;normals_ok=True;bad=0;zero_normals=0
    for mesh in d['meshes']:
        for primitive in mesh['primitives']:
            assert primitive.get('mode',4)==4
            a=primitive['attributes'];ps=acc(d,b,a['POSITION']);positions+=len(ps);primcount+=1
            bad+=sum(not all(math.isfinite(x) for x in v) for v in ps)
            uv_ok &= 'TEXCOORD_0' in a;normals_ok &= 'NORMAL' in a
            if 'NORMAL' in a:
                ns=acc(d,b,a['NORMAL']);zero_normals+=sum(sum(x*x for x in v)<.8 for v in ns)
            ind=[x[0] for x in acc(d,b,primitive['indices'])];assert max(ind)<len(ps) and len(ind)%3==0
            triangles+=len(ind)//3
            assert primitive['material']<len(d['materials'])
    assert bad==0 and zero_normals==0 and uv_ok and normals_ok
    assert 'animations' not in d and 'skins' not in d and 'cameras' not in d
    assert not any('uri' in x for x in d.get('images',[]))
    report={'file':p.name,'sha256':hashlib.sha256(raw).hexdigest(),'bytes':len(raw),'triangles':triangles,'render_vertices_with_seams':positions,'nodes':len(d['nodes']),'mesh_nodes':len(d['meshes']),'material_primitives_unbatched':primcount,'materials':len(d['materials']),'uv0':uv_ok,'normals':normals_ok,'finite_positions':not bad,'external_dependencies':False,'animations':0,'rigs':0,'part_names':[x.get('name','') for x in d['nodes']],'status':'PASS'}
    source=json.loads((ROOT/'checks'/f'{p.stem}_mesh.json').read_text());assert triangles==source['triangles'],(triangles,source['triangles'])
    return report
if __name__=='__main__':
    results=[check(p) for p in sorted((ROOT/'glb').glob('*.glb'))]
    assert len(results)==8,f'Expected 8 final exports, found {len(results)}'
    (ROOT/'checks'/'glb_validation.json').write_text(json.dumps({'results':results,'all_passed':all(r['status']=='PASS' for r in results)},indent=2))
    print(json.dumps(results,indent=2))
