"""Assemble the verified native handoff. No network or external dependencies."""
from pathlib import Path
import json,hashlib,zipfile,struct
HERE=Path(__file__).resolve().parent;ROOT=HERE.parent;PROJECT=ROOT.parents[1]
assets=['01_Dawn_AR','02_Firefly_SMG','03_Afterglow_Shotgun','04_Meridian_DMR','05_Longnight_Sniper','06_Refract_Blade','07_Meteor_Polearm','08_Faultline_Hammer']
r=json.loads((ROOT/'checks/glb_validation.json').read_text());rt=json.loads((ROOT/'checks/glb_roundtrip.json').read_text())
assert r['all_passed'] and rt['all_passed'] and len(r['results'])==len(rt['results'])==8
assert (ROOT/'checks/visual_review.md').exists(),'Visual review must be completed before packaging'
for item in r['results']:
 assert hashlib.sha256((ROOT/'glb'/item['file']).read_bytes()).hexdigest()==item['sha256']
for name in assets:
 assert (ROOT/'blender'/f'{name}.blend').exists()
 for path,expected in [(ROOT/'previews'/f'{name}.png',(2000,1280)),(ROOT/'previews/detail_views'/f'{name}_Rear_ThreeQuarter.png',(1400,1000))]:
  data=path.read_bytes();assert data[:8]==b'\x89PNG\r\n\x1a\n' and struct.unpack('>II',data[16:24])==expected
assert (ROOT/'blender/00_Parhelion_Armory_Master.blend').exists()
assert (ROOT/'previews/00_Parhelion_Armory_Collection.png').exists()
manifest={'package':'Parhelion Wayfarer Armory','version':'1.0','assets':assets,'authoring_tool':'Blender 4.3.2','models':8,'native_blend_files':9,'glb_files':8,'preview_images':17,'triangles_total':sum(x['triangles'] for x in r['results']),'validation':'All eight GLBs passed structural and Blender round-trip checks. Native zero-area faces: 0.','originality':'Original generated exterior game-art geometry; no third-party model or texture files.','not_included':['rigs','animation clips','hands or character','collision meshes','LODs','baked normal maps','texture atlas','gameplay integration'],'coordinate_system':'Blender +X forward/+Z up; glTF +X forward/+Y up','units':'abstract game-art proportions, not manufacture-ready dimensions'}
(ROOT/'ASSET_MANIFEST.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2))
files=[]
for folder in ['blender','glb','previews','source']:
 files += [p for p in (ROOT/folder).rglob('*') if p.is_file() and p.suffix not in ['.blend1','.pyc'] and '__pycache__' not in p.parts]
files += list((ROOT/'checks').glob('*_mesh.json'))
files += [ROOT/'checks'/name for name in ['glb_validation.json','glb_roundtrip.json','mesh_cleanup.json','backside_part_qa.json','visual_review.md','polish_changes.md']]
files += [ROOT/'README_中文.md',ROOT/'ASSET_MANIFEST.json']
files=sorted(set(files));assert len([p for p in files if p.suffix=='.glb'])==8
sha='\n'.join(hashlib.sha256(p.read_bytes()).hexdigest()+'  '+str(p.relative_to(ROOT)) for p in files)+'\n'
(ROOT/'MANIFEST.sha256').write_text(sha);files.append(ROOT/'MANIFEST.sha256')
out=PROJECT/'deliverables';out.mkdir(exist_ok=True);zip_path=out/'Parhelion-Weapons-1.0-Native-and-GLB.zip'
with zipfile.ZipFile(zip_path,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as z:
 for p in files:z.write(p,Path('Parhelion/assets/weapons')/p.relative_to(ROOT))
with zipfile.ZipFile(zip_path) as z:
 assert z.testzip() is None;assert len(z.namelist())==len(files)
result={'zip':str(zip_path),'bytes':zip_path.stat().st_size,'sha256':hashlib.sha256(zip_path.read_bytes()).hexdigest(),'files':len(files),'blends':9,'glbs':8,'pngs':17,'zip_crc':'PASS'}
(ROOT/'checks/package_verification.json').write_text(json.dumps(result,indent=2));print(json.dumps(result,indent=2))
