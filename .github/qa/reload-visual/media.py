from pathlib import Path
from PIL import Image,ImageDraw,ImageFont
import sys,json
folder=Path(sys.argv[1])
source=json.loads((folder/'measurements.json').read_text())
font=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',17)
for row in source['results']:
 seq=[]
 for sample in row['samples']:
  path=folder/(row['gun']+'-'+str(row['skin'])+'-'+sample['tag']+'.jpg')
  image=Image.open(path).crop((350,230,1120,700)).resize((600,366),Image.Resampling.LANCZOS)
  frame=Image.new('RGB',(600,402),'#111921');frame.paste(image,(0,36))
  ImageDraw.Draw(frame).text((12,7),row['gun'].capitalize()+'  /  '+row['name'].split(' · ')[-1],font=font,fill='#eadbb4')
  seq.append(frame)
 times=[450]+[50]*(len(seq)-2)+[550]
 seq[0].save(folder/(row['gun']+'.webp'),format='WEBP',append_images=seq[1:],save_all=True,duration=times,loop=0,quality=76,method=4)
