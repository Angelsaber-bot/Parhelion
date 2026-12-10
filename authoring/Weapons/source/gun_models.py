"""Original fictional silhouettes. Exterior surfaces only, no working mechanisms."""
from common import *
from math import pi,sin,cos

def rail(x1,x2,z,width=.18,group='body'):
    box('Rail spine',((x1+x2)/2,0,z),(x2-x1,width,.055),'dark',.009,group)
    n=int((x2-x1)/.085)
    for i in range(n):box('Rail tooth',(x1+.04+i*.085,0,z+.032),(.043,width+.025,.026),'steel',.004,group)
def receiver_mark(x,z,y,code,small='PARHELION / TRAVELER DIVISION',size=.072):
    text_obj('Model engraving',code,(x,y,z),size,'dark')
    text_obj('Division engraving',small,(x,y,z-.07),.023,'dark')
    for i in range(6):box('Registration bars',(x+i*.017,y-.001,z-.115),(.006,.002,.026+i%2*.009),'dark',.0002)
def vents(x,z,y,n=7,step=.105,slant=.22):
    for i in range(n):
        profile('Inset cooling scallop',[(x+i*step,z),(x+.042+i*step,z),(x+.065+i*step,z+.12),(x+.023+i*step,z+.12)],.008,'black',y,.006)
        box('Vent edge highlight',(x+i*step+.037,y-.006 if y<0 else y+.006,z+.035),(.012,.006,.054),'steel',.002)
def sight(x,z):
    box('Optic low riser',(x,0,z+.055),(.24,.22,.11),'dark',.016,'optic')
    # Thin chamfered open reflex hood. No opaque side-box silhouette.
    out=[(-.145,.13),(-.145,.29),(-.105,.34),(.105,.34),(.145,.29),(.145,.13)]
    inn=[(-.108,.155),(-.108,.274),(-.083,.302),(.083,.302),(.108,.274),(.108,.155)]
    o=ring_profile('Open reflex hood',out,inn,.095,'ivory',0,.010,'optic');o.rotation_euler[2]=pi/2;o.location=(x,0,z)
    box('Reflex lens artwork',(x+.027,0,z+.223),(.007,.207,.147),'glass',.006,'optic')
    torus('Graphic reticle ring',(x-.006,0,z+.223),.020,.002,'glow','X','optic')
    for s in [-1,1]:
        cyl('Optic dial',(x,s*.14,z+.115),.032,.04,'dark','Y',20,'optic',.005)
        box('Optic mount feet',(x,s*.088,z+.01),(.30,.045,.045),'steel',.006,'optic')
    box('Optic amber witness',(x-.13,-.10,z+.055),(.012,.046,.014),'amber',.003,'optic')
def muzzle(x,z,scale=1,group='body'):
    cyl('Muzzle collar',(x-.10,0,z),.11*scale,.14,'steel','X',32,group,.008)
    cyl('Outer muzzle crown',(x,0,z),.14*scale,.18,'dark','X',12,group,.014)
    cyl('Recess dark cap',(x+.095,0,z),.093*scale,.012,'black','X',32,group,.002)
    torus('Muzzle rim',(x+.103,0,z),.102*scale,.013*scale,'steel','X',group)
    cyl('Nonfunctional recessed center',(x+.10,0,z),.045*scale,.015,'black','X',24,group,.002)
    for s in [-1,1]:box('Muzzle side inset',(x,s*.135*scale,z),(.083,.008,.052*scale),'black',.008,group)
def grip(x,z,group='body',width=.22):
    profile('Grip core',[(x-.08,z+.06),(x+.18,z+.04),(x+.05,z-.49),(x-.23,z-.47)],width,'rubber',0,.035,group)
    for s in [-1,1]:
        profile('Grip scale',[(x-.07,z-.015),(x+.12,z-.02),(x+.01,z-.40),(x-.16,z-.39)],.017,'dark',s*(width/2+.006),.025,group)
        for i in range(6):
            xx=x-.04-i*.014;zz=z-.08-i*.05
            box('Grip tread',(xx,s*(width/2+.019),zz),(.13,.012,.012),'rubber',.004,group,rot=(0,-.20,0))
    box('Grip heel',(x-.09,0,z-.46),(.29,width+.025,.065),'dark',.018,group)
def guard(x,z,group='body'):
    ring_profile('Trigger guard',[(x-.09,z+.02),(x+.40,z+.02),(x+.47,z-.05),(x+.45,z-.23),(x+.38,z-.29),(x+.02,z-.29)],[(x-.02,z-.04),(x+.35,z-.04),(x+.39,z-.08),(x+.37,z-.19),(x+.33,z-.22),(x+.07,z-.22)],.12,'dark',0,.014,group)
    profile('Decorative trigger',[(x+.13,z),(x+.19,z),(x+.12,z-.15),(x+.18,z-.20),(x+.1,z-.19),(x+.07,z-.13)],.06,'steel',0,.01,'trigger')
def mag(x,z,wide=.28,length=.50,slant=.10):
    profile('Magazine shell',[(x-wide/2,z),(x+wide/2,z),(x+wide/2+slant,z-length),(x-wide/2+slant,z-length-.03)],.20,'dark',0,.025,'magazine')
    for s in [-1,1]:
        profile('Magazine inset',[(x-wide/2+.04,z-.08),(x+wide/2-.04,z-.08),(x+wide/2+slant-.04,z-length+.06),(x-wide/2+slant+.04,z-length+.04)],.009,'rubber',s*.106,.01,'magazine')
        for i in range(3):
            xx=x-.07+i*.07
            line('Magazine rib',[(xx,s*.117,z-.11),(xx+slant*.85,s*.117,z-length+.08)],.009,'steel','magazine')
    box('Magazine base shoe',(x+slant,0,z-length), (wide+.075,.245,.07),'copper',.02,'magazine')
def plate_bolts(xs,z,y):
    for x in xs:bolt(x,y,z,.018)
def rear_stock(x_back,x_front,z):
    # Tapered stock frame and isolated adjustable cheek assembly.
    profile('Stock external frame',[(x_back,z+.12),(x_front,z+.17),(x_front,z-.02),(x_back+.16,z-.34),(x_back,z-.31)],.25,'dark',0,.025,'stock')
    for s in [-1,1]:
        profile('Stock side enamel',[(x_back+.08,z+.08),(x_front-.05,z+.11),(x_front-.13,z-.02),(x_back+.13,z-.23)],.025,'ivory',s*.135,.022,'stock')
        profile('Stock side inset',[(x_back+.18,z-.01),(x_front-.18,z+.025),(x_back+.25,z-.15)],.008,'dark',s*.151,.01,'stock')
        bolt(x_back+.15,s*.153,z+.025,.022,'stock')
    box('Soft cheek rest',((x_back+x_front)/2,0,z+.17),(x_front-x_back-.10,.31,.10),'rubber',.035,'stock')
    box('Shoulder pad',(x_back-.035,0,z-.08),(.09,.33,.49),'rubber',.035,'stock',rot=(0,-.12,0))
    for i in range(6):box('Buttpad grooves',(x_back-.086,0,z-.24+i*.064),(.011,.29,.019),'dark',.004,'stock')
def bolt_cover(x,z,y=-.168):
    out=-1 if y<0 else 1
    box('Bolt channel shadow',(x,y,z),(.39,.018,.09),'black',.018)
    box('Cosmetic bolt slide',(x-.06,y+out*.012,z),(.22,.018,.065),'steel',.014,'bolt')
    cyl('Cosmetic charging knob',(x-.08,y+out*.075,z),.035,.13,'dark','Y',12,'bolt',.007)
    box('Bolt catch amber',(x+.24,y,z-.08),(.07,.025,.03),'amber',.006)
def symbol(x,y,z,size=.12):
    # Interrupted sunrise disk: family mark, original geometry.
    cyl('Sun insignia field',(x,y,z),size*.5,.004,'copper','Y',32,'body',0)
    box('Insignia horizon',(x,y-.005,z-.01),(size*1.2,.004,size*.14),'ivory',.001)
    box('Insignia slit',(x+.018,y-.006,z+.02),(size*.13,.004,size*.7),'ivory',.001)

def build_ar():
    begin_asset('01_Dawn_AR')
    profile('Receiver monocoque',[(-.70,.12),(-.78,.31),(-.61,.50),(.44,.50),(.64,.32),(.61,.03),(.25,-.04),(-.37,-.04)],.32,'dark',bevel=.035)
    for s in [-1,1]:
        profile('Receiver enamel cheek',[(-.64,.32),(-.53,.455),(-.16,.455),(-.08,.42),(.24,.42),(.29,.455),(.39,.455),(.55,.31),(.50,.17),(.12,.17),(.06,.205),(-.30,.205),(-.36,.18),(-.62,.18)],.025,'ivory',s*.174,.024)
        profile('Receiver lower scallop',[(-.53,.10),(.35,.09),(.33,.005),(-.31,-.04),(-.50,.015)],.018,'steel',s*.171,.016)
        plate_bolts([-.51,.43],.36,s*.195)
    receiver_mark(-.42,.34,-.19,'DAWN / A-01');symbol(.40,-.19,.24,.085)
    for side in [-1,1]:
        box('Dawn recessed shoulder step',(.075,side*.175,.446),(.37,.018,.04),'rubber',.007)
        box('Dawn inset shoulder bar',(.075,side*.188,.446),(.17,.006,.012),'copper',.003)
        profile('Dawn forward signal recess',[(.47,.26),(.49,.30),(.51,.28),(.49,.24)],.006,'glow',side*.191,.002)
    box('Receiver amber index',(-.70,-.18,.28),(.028,.018,.17),'copper',.005)
    profile('Handguard main',[(.49,.13),(.54,.46),(1.38,.42),(1.47,.28),(1.42,.07),(.63,.07)],.29,'dark',bevel=.025)
    for s in [-1,1]:
        profile('Floating handguard armor',[(.59,.16),(.65,.40),(1.31,.37),(1.39,.27),(1.35,.15)],.025,'ivory',s*.161,.02)
        vents(.70,.20,s*.178,6,.095)
        box('Copper handguard end',(1.38,s*.158,.26),(.075,.04,.23),'copper',.012)
        plate_bolts([.62,1.32],.17,s*.182)
    cyl('Visible barrel exterior',(1.52,0,.29),.078,.48,'dark','X',32,bevel=.01);muzzle(1.77,.29)
    rail(-.64,1.35,.51);rail(.60,1.28,.05,.13)
    sight(-.14,.56)
    box('Front sight pedestal',(1.27,0,.48),(.12,.15,.10),'dark',.014)
    box('Front sight fin',(1.28,0,.62),(.05,.06,.19),'dark',.008)
    box('Front sight tip',(1.28,0,.73),(.035,.025,.028),'glow',.004)
    rear_stock(-1.37,-.68,.30)
    grip(-.46,.025);guard(-.33,.00);mag(.30,.02,.27,.57,.12)
    profile('Magazine well',[(.10,.12),(.49,.12),(.49,-.12),(.16,-.12)],.27,'dark',bevel=.02)
    box('Magwell edge',(.30,0,-.10),(.38,.30,.075),'ivory',.014)
    profile('Angled forestop',[(.97,.04),(1.07,.04),(1.02,-.17),(.91,-.22),(.89,-.14)],.18,'dark',bevel=.025)
    bolt_cover(-.36,.23,.184)
    cyl('Selector medallion',(-.50,-.193,.09),.043,.035,'copper','Y',24,bevel=.004)
    box('Selector paddle',(-.46,-.218,.085),(.13,.022,.028),'dark',.008,rot=(0,.25,0))
    return finish_asset({'magazine':(.30,0,-.02),'bolt':(-.36,0,.23),'stock':(-.68,0,.30),'optic':(-.14,0,.56),'trigger':(-.2,0,0)})

def build_smg():
    begin_asset('02_Firefly_SMG')
    profile('Compact dorsal frame',[(-.67,.26),(-.50,.54),(.63,.54),(.89,.32),(.88,.12),(.13,.08),(-.1,-.02),(-.55,.08)],.32,'dark',bevel=.04)
    for s in [-1,1]:
        profile('SMG split shell rear',[(-.59,.27),(-.45,.48),(-.02,.48),(-.10,.20),(-.51,.16)],.03,'ivory',s*.178,.027)
        profile('SMG split shell front',[(.04,.48),(.58,.48),(.80,.30),(.76,.18),(-.01,.18)],.03,'ivory',s*.178,.025)
        box('SMG diagonal seam',(.02,s*.20,.34),(.045,.014,.25),'copper',.008,rot=(0,.24,0))
        vents(.26,.23,s*.20,4,.10)
        plate_bolts([-.47,.69],.29,s*.202)
    receiver_mark(-.42,.36,-.198,'FIRE / F-02','LIGHT TRAVEL / PARHELION')
    # Skeleton telescopic stock is unmistakably different from rifle stock.
    for y in [-.105,.105]:box('Stock extension rod',(-.89,y,.31),(.67,.045,.06),'steel',.009,'stock')
    profile('Stock shoulder frame',[(-1.20,.39),(-.99,.35),(-1.02,-.13),(-1.24,-.17)],.22,'dark',bevel=.025,group='stock')
    box('SMG shoulder rubber',(-1.25,0,.10),(.085,.27,.56),'rubber',.03,'stock')
    box('SMG stock enamel',(-1.15,-.125,.23),(.10,.018,.22),'ivory',.015,'stock')
    grip(-.37,.10);guard(-.23,.08)
    mag(.20,.09,.20,.62,.015)
    box('Compact magwell',(.20,0,.03),(.30,.28,.19),'dark',.022)
    box('Mag release band',(.20,0,-.06),(.32,.30,.06),'copper',.012)
    # Short integrated shroud with deep contrasting ribs.
    cyl('Short shroud exterior',(.93,0,.31),.13,.34,'dark','X',12,bevel=.016)
    for xx in [.84,.91,.98,1.05]:torus('Shroud collars',(xx,0,.31),.133,.013,'steel','X')
    muzzle(1.15,.31,.85)
    rail(-.45,.66,.56);sight(.10,.61)
    profile('Foregrip',[(.64,.14),(.78,.13),(.80,-.21),(.70,-.26),(.62,-.21)],.20,'rubber',bevel=.026)
    for i in range(4):box('Foregrip tread',(.70,-.106,-.05-i*.04),(.14,.016,.014),'dark',.004)
    box('SMG signal recess',(-.58,-.184,.34),(.07,.015,.08),'black',.008)
    box('SMG cyan indicator',(-.58,-.197,.34),(.018,.008,.06),'glow',.003)
    bolt_cover(-.24,.27,.19)
    return finish_asset({'magazine':(.20,0,.09),'bolt':(-.24,0,.27),'stock':(-.60,0,.31),'optic':(.10,0,.61),'trigger':(-.1,0,.08)})

def scope(x,z,length=.86,r=.10):
    for xx in [x-length*.27,x+length*.27]:
        box('Scope mounting foot',(xx,0,z-.20),(.13,.23,.07),'dark',.012,'optic')
        box('Scope mount upright',(xx,0,z-.12),(.085,.14,.16),'dark',.015,'optic')
        torus('Scope saddle',(xx,0,z),r+.013,.018,'copper','X','optic')
    cyl('Scope main optical shell',(x,0,z),r,length,'dark','X',40,'optic',.014)
    for xx,rr,dd in [(x-length*.48,r*1.35,.18),(x+length*.48,r*1.58,.23)]:
        cyl('Scope bell',(xx,0,z),rr,dd,'dark','X',40,'optic',.02)
        torus('Scope rim',(xx+(.125 if xx>x else -.10),0,z),rr*.92,.018,'steel','X','optic')
        cyl('Opaque optic artwork',(xx+(.128 if xx>x else -.102),0,z),rr*.84,.009,'glass','X',40,'optic',.002)
    cyl('Elevation drum',(x,0,z+r+.045),.075,.12,'dark','Z',24,'optic',.008)
    cyl('Elevation cap',(x,0,z+r+.11),.08,.025,'steel','Z',24,'optic',.004)
    cyl('Windage drum',(x,-r-.04,z),.068,.12,'dark','Y',24,'optic',.008)
    cyl('Windage orange cap',(x,-r-.105,z),.06,.022,'copper','Y',24,'optic',.004)
    for i in range(12):
        a=i*pi/6
        box('Elevation dial knurl',(x+.076*cos(a),.076*sin(a),z+r+.06),(.016,.016,.062),'steel',.003,'optic')
    for i in range(8):
        xx=x-length*.32+i*.028
        torus('Focus collar ridges',(xx,0,z),r+.006,.006,'rubber','X','optic')

def build_sniper():
    begin_asset('05_Longnight_Sniper')
    profile('Longnight central chassis',[(-.76,.18),(-.64,.43),(.62,.43),(.80,.28),(.71,.02),(-.45,-.01)],.29,'dark',bevel=.03)
    for s in [-1,1]:
        profile('Longnight upper panel',[(-.66,.25),(-.58,.39),(.47,.39),(.59,.27),(.55,.16),(-.6,.16)],.025,'ivory',s*.16,.018)
        profile('Longnight lower angular panel',[(-.43,.10),(.43,.10),(.51,-.08),(.21,-.17),(-.12,-.08)],.025,'steel',s*.15,.014)
        plate_bolts([-.55,.48],.30,s*.18)
    receiver_mark(-.46,.29,-.178,'LONGNIGHT / L-05','ANOMALY SURVEY / PARHELION')
    cyl('Long barrel exterior',(1.38,0,.29),.066,1.74,'dark','X',40,bevel=.008)
    # Split skeletal long handguard exposes the central artistic barrel.
    for s in [-1,1]:
        profile('Longnight floating rail',[(.59,.04),(.68,.16),(1.58,.16),(1.70,.07),(1.59,-.01),(.67,-.01)],.065,'ivory',s*.14,.018)
        box('Longnight copper rail stripe',(1.12,s*.179,.075),(.78,.009,.024),'copper',.004)
        box('Longnight upper floating spar',(1.14,s*.14,.415),(1.13,.06,.04),'dark',.009)
        for xx in [.76,1.02,1.28,1.54]:box('Exposed bridge',(xx,s*.125,.28),(.055,.075,.27),'dark',.01)
        plate_bolts([.73,1.55],.07,s*.179)
    for xx in [.66,1.03,1.40,1.69]:cyl('Barrel external collars',(xx,0,.29),.083,.045,'steel','X',24,bevel=.006)
    cyl('Longnight muzzle shroud',(2.05,0,.29),.115,.47,'dark','X',12,bevel=.02)
    for xx in [1.88,2.00,2.12]:
        for s in [-1,1]:box('Muzzle shroud panel cut',(xx,s*.112,.29),(.064,.009,.07),'black',.01)
    muzzle(2.30,.29,.87)
    rail(-.57,.57,.47);scope(-.04,.73,1.07,.105)
    rear_stock(-1.55,-.74,.28)
    box('Raised cheek rest',(-1.12,0,.53),(.57,.30,.12),'ivory',.04,'stock')
    for xx in [-1.34,-.93]:cyl('Cheek riser',(xx,0,.44),.035,.15,'steel','Z',20,'stock',.005)
    grip(-.48,.025);guard(-.33,.00);mag(.30,.01,.30,.34,.025)
    box('Sniper magazine throat',(.28,0,-.02),(.40,.28,.15),'dark',.018)
    bolt_cover(-.28,.25,.18)
    line('Bolt handle cosmetic arm',[(-.35,.18,.25),(-.35,.31,.24),(-.31,.36,.10)],.025,'steel','bolt')
    cyl('Bolt grip knob',(-.31,.36,.10),.055,.12,'rubber','X',16,'bolt',.012)
    # Folded bipod-like legs only as external art; independent prop node.
    for s in [-1,1]:
        cyl('Folding support hinge',(1.23,s*.22,.02),.068,.07,'copper','Y',24,'support',.008)
        beam('Folded support leg',(1.20,s*.22,-.02),(.69,s*.25,-.13),.06,.065,'dark','support',.01)
        box('Support foot',(.68,s*.25,-.13),(.10,.10,.045),'rubber',.012,'support')
    return finish_asset({'magazine':(.30,0,0),'bolt':(-.35,.18,.25),'stock':(-.74,0,.28),'optic':(-.04,0,.55),'trigger':(-.20,0,0),'support':(1.23,0,.02)})

def build_shotgun():
    begin_asset('03_Afterglow_Shotgun')
    # Heavier low body, high arched cheek, twin visual tubes and broad ribbed fore-end.
    profile('Afterglow receiver',[(-.72,.04),(-.75,.30),(-.56,.48),(.30,.48),(.48,.30),(.43,.03),(-.32,-.08)],.36,'dark',bevel=.04)
    for s in [-1,1]:
        profile('Afterglow body enamel',[(-.65,.27),(-.50,.42),(.23,.42),(.37,.29),(.31,.16),(-.62,.15)],.033,'ivory',s*.196,.026)
        plate_bolts([-.49,.24],.32,s*.22)
    receiver_mark(-.43,.33,-.218,'AFTERGLOW / S-03','CLOSE QUARTER / PARHELION',size=.059)
    for z,r in [(.31,.11),(.06,.075)]:cyl('Parallel exterior shroud',(.94,0,z),r,1.28,'dark','X',32,bevel=.012)
    # Oversized segmented pump art, detachable for cosmetic animations.
    profile('Fore-end core',[(.38,.24),(.49,.37),(1.15,.37),(1.27,.23),(1.24,-.08),(.46,-.08),(.36,.01)],.37,'rubber',bevel=.035,group='fore_end')
    for s in [-1,1]:
        profile('Fore-end enamel side',[(.43,.24),(.52,.31),(1.12,.31),(1.20,.21),(1.18,.02),(.44,.02)],.025,'ivory',s*.197,.02,'fore_end')
        for i in range(6):box('Fore-end diagonal grip rib',(.55+i*.105,s*.219,.16),(.04,.025,.24),'dark',.012,'fore_end',rot=(0,.14,0))
        box('Fore-end copper boundary',(1.18,s*.22,.14),(.05,.025,.23),'copper',.01,'fore_end')
    cyl('Front tube linking band',(1.43,0,.31),.13,.10,'steel','X',16,bevel=.01)
    box('Front bridge',(1.43,0,.16),(.09,.18,.29),'dark',.015)
    muzzle(1.65,.31,1.17)
    cyl('Lower nonfunctional cap',(1.49,0,.06),.083,.11,'copper','X',20,bevel=.012)
    rear_stock(-1.42,-.72,.26)
    grip(-.46,.01);guard(-.32,-.01)
    rail(-.59,.28,.52);sight(-.30,.57)
    box('Front post base',(1.45,0,.46),(.13,.15,.08),'dark',.01)
    box('Front post',(1.46,0,.56),(.05,.055,.13),'dark',.008)
    box('Post luminous slit',(1.46,-.03,.60),(.025,.006,.048),'glow',.003)
    bolt_cover(-.14,.25,.214)
    # Side energy counters are deliberately non-ammunition-shaped in this fictional style.
    for i in range(3):
        box('Afterglow status cell',(-.47+i*.14,-.21,.07),(.095,.033,.04),'copper',.008)
        box('Status stripe',(-.47+i*.14,-.232,.07),(.055,.006,.014),'amber',.003)
    return finish_asset({'stock':(-.72,0,.26),'optic':(-.30,0,.57),'trigger':(-.19,0,-.01),'fore_end':(.70,0,.15),'bolt':(-.14,0,.25)})

def build_dmr():
    begin_asset('04_Meridian_DMR')
    # Precision bullpup: rear magazine and a sculpted thumbhole stock distinguish silhouette.
    profile('Meridian upper spine',[(-1.14,.19),(-1.10,.43),(-.94,.52),(.83,.52),(1.03,.34),(.99,.15),(-.75,.10)],.33,'dark',bevel=.035)
    for s in [-1,1]:
        profile('Rear precision armor',[(-1.04,.28),(-.94,.46),(-.30,.46),(-.17,.31),(-.27,.20),(-1.02,.20)],.027,'ivory',s*.18,.024)
        profile('Forward precision armor',[(-.12,.46),(.75,.46),(.92,.32),(.85,.19),(-.16,.19)],.027,'ivory',s*.18,.022)
        vents(.29,.20,s*.20,5,.105)
        plate_bolts([-.91,-.30,.78],.34,s*.204)
    receiver_mark(-.07,.40,-.20,'MERIDIAN / M-04','PRECISION PATH / PARHELION')
    # Open thumbhole stock is a real silhouette opening, not a painted dark rectangle.
    ring_profile('Thumbhole lower frame',[(-1.15,.22),(-.35,.22),(-.27,-.31),(-.92,-.39),(-1.17,-.27)],[(-1.02,.10),(-.48,.10),(-.44,-.17),(-.88,-.23),(-1.04,-.16)],.23,'dark',0,.025,'stock')
    box('Bullpup shoulder pad',(-1.20,0,-.01),(.095,.34,.65),'rubber',.035,'stock')
    box('Cheek pad',(-.78,0,.55),(.62,.31,.10),'rubber',.03,'stock')
    grip(-.08,.15);guard(.04,.13)
    mag(-.69,.12,.24,.54,-.04)
    box('Bullpup magwell',(-.69,0,.09),(.33,.30,.13),'copper',.017)
    cyl('Precision exposed barrel',(1.28,0,.33),.075,.71,'dark','X',32,bevel=.009)
    cyl('Barrel taper collar',(1.10,0,.33),.10,.12,'steel','X',24,bevel=.01)
    muzzle(1.70,.33,1.02)
    rail(-.34,.86,.55);scope(.14,.81,.76,.085)
    rail(.47,.96,.10,.15)
    profile('Precision handstop',[(.75,.10),(.90,.10),(.83,-.11),(.74,-.14)],.19,'dark',bevel=.02)
    bolt_cover(-.63,.29,.20)
    box('Precision cyan seam',(-.21,-.20,.34),(.018,.012,.20),'glow',.003)
    return finish_asset({'magazine':(-.69,0,.12),'bolt':(-.63,0,.29),'stock':(-.35,0,.22),'optic':(.14,0,.55),'trigger':(.17,0,.13)})
