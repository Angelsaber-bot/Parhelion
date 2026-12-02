from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import json,sys
folder=Path(sys.argv[1])
data=json.loads((folder/'measurements.json').read_text())
def font(n):
 return ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',n)
def sheet(rows,phases,out,cellw):
 cellh=round(cellw*400/770);gap=6; margin=18; top=78; title=40
 width=margin*2+len(phases)*(cellw+gap)-gap
 height=top+len(rows)*(cellh+title+gap)+margin
 image=Image.new('RGB',(width,height),'#101820');d=ImageDraw.Draw(image)
 d.text((margin,12),'PARHELION  /  ARENA TRAINING RANGE',font=font(22),fill='white')
 for j,(tag,label) in enumerate(phases):
  d.text((margin+j*(cellw+gap),50),label,font=font(16),fill='#f6d994')
 for i,row in enumerate(rows):
  y=top+i*(cellh+title+gap)
  skin=str(row['name']).split(' · ')[-1].strip()
  if not skin.isascii():skin='Skin '+str(row['skin'])
  d.text((margin,y+7),row['gun'].capitalize()+'  /  '+skin,font=font(17),fill='#e8edf2')
  for j,(tag,label) in enumerate(phases):
   frame=Image.open(folder/(row['gun']+'-'+str(row['skin'])+'-'+tag+'.jpg'))
   frame=frame.crop((350,300,1120,700)).resize((cellw,cellh),Image.Resampling.LANCZOS)
   image.paste(frame,(margin+j*(cellw+gap),y+title))
 image.save(folder/(out+'.jpg'),quality=88,optimize=True)
allphases=[('ready','Ready'),('reach','14%'),('extract','34%'),('exchange','Exchange'),('carry','52%'),('seat','72%'),('return','89%'),('recovered','Recovered')]
for gun in dict.fromkeys(r['gun'] for r in data['results']):
 rs=[r for r in data['results'] if r['gun']==gun]
 sheet(rs,allphases,gun+'-phases',276)
 sheet(rs,[('ready','Ready'),('carry','During reload'),('interrupted','Switched away'),('returned','Switched back')],gun+'-interrupt',320)
sheet(data['results'][::2],[('ready','Ready'),('extract','34%'),('carry','52%'),('seat','72%'),('recovered','Recovered')],'overview',260)

for row in data['results'][::2]:
 if any(sample['tag']=='empty-action' for sample in row['samples']):
  sheet([row],[('exchange','Exchange'),('empty-action','Empty action'),('empty-recovered','Recovered')],row['gun']+'-empty',385)
