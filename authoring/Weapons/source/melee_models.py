"""PARHELION / Wayfarer arsenal — original fictional melee game-art modules.

Exterior-only art: no mechanical internals, fabrication details or physics.
Built with the shared common.py presentation/export helpers.
"""
from math import pi, sin, cos
import bpy
from common import (begin_asset, finish_asset, box, profile, cyl, torus,
                    beam, line, text_obj, bolt, ring_profile, reg)


def _facet_blade(name, outline, ridge, width, group='body'):
    """Closed, deliberately stylized faceted shell with a graphic steel edge.

    Both rings have matching vertex counts. The profile helper registers the
    object; replacing its mesh preserves group ownership and shared material.
    This is art topology, not a cutting-tool specification.
    """
    obj = profile(name, outline, width, 'steel', bevel=.0015, group=group)
    n = len(outline)
    # The broad side planes are separated from the silhouette edge, allowing
    # the highlights to read as a hand-designed bevel rather than a flat slab.
    verts = [(x, 0.0, z) for x, z in outline]
    verts += [(x, -width * .5, z) for x, z in ridge]
    verts += [(x, width * .5, z) for x, z in ridge]
    faces = []
    for i in range(n):
        j = (i + 1) % n
        faces.append((i, j, n + j, n + i))
        faces.append((j, i, 2*n + i, 2*n + j))
    faces.extend([tuple(range(n, 2*n)), tuple(reversed(range(2*n, 3*n)))])
    obj.data.clear_geometry()
    obj.data.from_pydata(verts, [], faces)
    obj.data.update()
    return obj


def _annular_badge(x, y, z, radius, group='body'):
    # A repeated visual insignia, not a mechanism.
    s = -1 if y < 0 else 1
    cyl('Parhelion insignia backing', (x, y, z), radius, .012,
        'dark', axis='Y', verts=48, group=group, bevel=.003)
    torus('Parhelion orbit', (x, y+s*.009, z), radius*.72, radius*.085,
          'copper', axis='Y', group=group)
    cyl('Parhelion sun', (x, y+s*.012, z), radius*.22, .008,
        'amber', axis='Y', verts=24, group=group, bevel=.002)
    # Three small orbital ticks are visually cleaner than a copied logo.
    for a in (.15*pi, .83*pi, 1.5*pi):
        xx, zz = x+cos(a)*radius*.76, z+sin(a)*radius*.76
        box('Orbit tick', (xx,y+s*.017,zz), (.012,.008,.018),
            'ivory', bevel=.002, group=group, rot=(0,-a,0))


def _shaft_wrap(start, end, radius=.055, group='body'):
    cyl('Soft grip sleeve', ((start+end)/2,0,0), radius,
        end-start, 'rubber', verts=32, axis='X', bevel=.008, group=group)
    count = max(4, int((end-start)/.040))
    for i in range(count+1):
        x = start+(end-start)*i/count
        # Thin thread rings need fewer segments than the large hero badges.
        bpy.ops.mesh.primitive_torus_add(major_radius=radius*.992,
            minor_radius=.0052,major_segments=24,minor_segments=6,
            location=(x,0,0))
        ob=bpy.context.object; ob.rotation_euler[1]=pi/2
        bpy.ops.object.transform_apply(location=False,rotation=True,scale=True)
        for face in ob.data.polygons: face.use_smooth=True
        reg(ob,'Grip thread','dark',group)
    # Highlighted spine stripes have a purposeful number and spacing.
    for y in (-radius*.91, radius*.91):
        box('Grip seam', ((start+end)*.5,y,0),
            ((end-start)*.82,.010,.014), 'copper', bevel=.003, group=group)


def build_blade():
    begin_asset('06_Refract_Blade')
    # Swept single-edged side silhouette, with a long bright distal facet.
    outline = [(.015,-.132),(.78,-.105),(1.42,.088),(1.18,.184),
               (.41,.198),(.055,.132)]
    ridge = [(.045,-.067),(.78,-.050),(1.349,.092),(1.17,.132),
             (.41,.145),(.075,.095)]
    _facet_blade('Refract / faceted blade',outline,ridge,.068)
    # Dark layered spine flanked by two enamel inlay panels.
    inset = [(.07,-.040),(.73,-.030),(1.29,.091),(1.15,.116),
             (.41,.126),(.087,.083)]
    for side in (-1,1):
        profile('Refract / dark fuller',inset,.0055,'dark',y=side*.036,bevel=.003)
        profile('Refract / enamel spine',[(.075,.091),(.42,.140),
                (1.08,.133),(.93,.110),(.40,.111),(.077,.067)],
                .007,'ivory',y=side*.041,bevel=.0035)
        profile('Refract / copper heel',[(.054,-.041),(.224,-.038),
                (.28,.079),(.088,.076)],.009,'copper',y=side*.042,bevel=.005)
        line('Refract / light filament',[(.31,side*.043,.081),
                (.75,side*.043,.081),(1.08,side*.043,.097)],.0055,'glow')
        # Three short perpendicular stops break the otherwise smooth spine.
        for x in (.36,.405,.45):
            line('Refract / fuller ticks',[(x,side*.046,-.018),
                    (x+.026,side*.046,.047)],.0035,'steel')
        text_obj('Refract / issue number','R-06',(.60,side*.047,.025),.029,
                 'ivory',side=side)
        text_obj('Refract / fine label','PARHELION',(.49,side*.047,-.012),.016,
                 'steel',side=side)
    # Guard has a meaningful aperture rather than a solid block.
    ring_profile('Refract / swept knuckle guard',
        [(-.54,-.115),(-.47,-.265),(-.05,-.235),(.095,-.105),
         (.063,.154),(-.033,.18),(-.07,-.125),(-.44,-.166)],
        [(-.49,-.115),(-.43,-.211),(-.072,-.190),(.044,-.089),
         (.026,.108),(-.005,.115),(-.033,-.150),(-.453,-.185)],
        .056,'copper',bevel=.008)
    # Core tang and asymmetric faceted grip scales.
    profile('Refract / handle tang',[(-.61,-.072),(-.10,-.078),
            (-.047,.089),(-.15,.127),(-.59,.078)],.122,'dark',bevel=.014)
    for side in (-1,1):
        profile('Refract / grip scale',[(-.56,-.058),(-.15,-.058),
                (-.113,.080),(-.18,.095),(-.55,.058)],.015,
                'rubber',y=side*.067,bevel=.010)
        profile('Refract / ivory handle crown',[(-.56,.048),(-.20,.078),
                (-.14,.062),(-.17,.026),(-.55,.003)],.012,
                'ivory',y=side*.078,bevel=.006)
        for i in range(7):
            x=-.51+i*.050
            line('Refract / diagonal grip rib',[(x,side*.081,-.045),
                    (x+.024,side*.081,.007)],.0048,'dark')
        bolt(-.53,side*.086,.028,.016)
        bolt(-.18,side*.086,.043,.016)
    profile('Refract / pommel',[(-.69,-.093),(-.60,-.085),
            (-.56,.071),(-.65,.088),(-.72,.014)],.132,'steel',bevel=.012)
    for side in (-1,1):
        profile('Refract / pommel armor',[(-.68,-.068),(-.614,-.062),
                (-.59,.047),(-.65,.062),(-.693,.010)],.009,
                'ivory',y=side*.071,bevel=.006)
        _annular_badge(-.643,side*.083,.001,.026)
    cyl('Refract / guard hub',(-.018,0,.015),.064,.167,
        'dark',axis='Y',verts=40,bevel=.010)
    for side in (-1,1):
        cyl('Refract / guard sun',(-.018,side*.086,.015),.035,.012,
            'copper',axis='Y',verts=32,bevel=.004)
        cyl('Refract / status core',(-.018,side*.095,.015),.016,.009,
            'glow',axis='Y',verts=24,bevel=.002,group='cosmetic_core')
    return finish_asset(pivots={'body':(-.34,0,0),'cosmetic_core':(-.018,0,.015)})


def build_polearm():
    begin_asset('07_Meteor_Polearm')
    # The shaft stays slim, making the spear/glaive head the visual signature.
    cyl('Meteor / shaft',(-.37,0,0),.043,2.51,'dark',axis='X',verts=40,bevel=.006)
    # Three independent sleeves indicate travel-worn modular exterior, while
    # no internals or working joints are modeled.
    _shaft_wrap(-1.34,-.89,.064)
    _shaft_wrap(-.50,-.04,.063)
    for x in (-1.40,-.84,-.55,.012,.42,.73):
        cyl('Meteor / shaft collar',(x,0,0),.072,.041,
            'steel',axis='X',verts=40,bevel=.007)
        torus('Meteor / collar trim',(x+.015,0,0),.071,.006,
              'copper',axis='X')
    # Long enamel sleeve with diagonal side discontinuity and inset telemetry.
    cyl('Meteor / enamel haft',(.22,0,0),.063,.35,
        'ivory',axis='X',verts=8,bevel=.010)
    for side in (-1,1):
        box('Meteor / haft telemetry',(.21,side*.059,0),(.22,.012,.032),
            'dark',bevel=.006)
        box('Meteor / haft glow',(.21,side*.068,0),(.145,.008,.006),
            'glow',bevel=.002)
        for x in (.11,.31):
            bolt(x,side*.070,0,.010)
    cyl('Meteor / tail sleeve',(-1.52,0,0),.067,.18,
        'ivory',axis='X',verts=12,bevel=.010)
    profile('Meteor / weighted tail',[(-1.76,0),(-1.60,-.079),
            (-1.49,-.056),(-1.49,.056),(-1.60,.079)],.095,'steel',bevel=.006)
    for side in (-1,1):
        profile('Meteor / tail accent',[(-1.65,0),(-1.58,-.046),
                (-1.50,-.036),(-1.50,.036),(-1.58,.046)],.008,
                'copper',y=side*.052,bevel=.004)
    # The hero head: swept, faceted glaive upper blade with a distinct hook
    # recess below its neck, not a scaled-up copy of the single-handed blade.
    outer=[(.72,-.048),(.93,-.090),(1.19,-.052),(1.79,.150),
           (1.43,.346),(1.10,.267),(.89,.157),(.72,.123)]
    ridge=[(.75,-.017),(.94,-.042),(1.18,-.005),(1.715,.149),
           (1.405,.286),(1.11,.215),(.91,.107),(.75,.086)]
    _facet_blade('Meteor / glaive facet',outer,ridge,.088)
    for side in (-1,1):
        profile('Meteor / head dark planar insert',[(.79,.013),
                (.96,-.013),(1.18,.019),(1.64,.153),(1.39,.251),
                (1.13,.188),(.92,.093),(.79,.069)],.007,'dark',
                y=side*.046,bevel=.004)
        profile('Meteor / head ivory petal',[(.84,.072),(1.13,.182),
                (1.38,.241),(1.55,.175),(1.33,.167),(1.07,.115)],
                .011,'ivory',y=side*.052,bevel=.006)
        line('Meteor / head lumen',[(.96,side*.054,.045),
                (1.20,side*.054,.075),(1.53,side*.054,.169)],.006,'glow')
        profile('Meteor / heel copper separator',[(.80,.015),(.90,.007),
                (.97,.073),(.90,.094)],.010,'copper',
                y=side*.055,bevel=.004)
        text_obj('Meteor / spear issue','M-07',(1.12,side*.061,.125),.032,
                 'dark',side=side)
    # An open crescent counterguard around the lower neck gives a historical
    # halberd note without sacrificing the modern, very readable silhouette.
    ring_profile('Meteor / crescent neck guard',
        [(.47,.103),(.69,.125),(.89,.021),(.83,-.212),
         (.58,-.302),(.38,-.222),(.43,-.133),(.59,-.206)],
        [(.50,.063),(.68,.077),(.83,.012),(.78,-.174),
         (.58,-.247),(.44,-.203),(.46,-.183),(.60,-.247)],
        .074,'copper',bevel=.009)
    profile('Meteor / neck housing',[(.47,-.060),(.72,-.073),
            (.83,.015),(.72,.107),(.50,.083)],.174,'dark',bevel=.018)
    for side in (-1,1):
        profile('Meteor / ceramic neck cheek',[(.49,-.032),(.70,-.044),
                (.78,.015),(.70,.072),(.51,.055)],.016,
                'ivory',y=side*.094,bevel=.008)
        _annular_badge(.654,side*.111,.013,.054)
        bolt(.52,side*.110,.010,.017)
        # Distinct core node kept separate for possible later shader pulsing.
        cyl('Meteor / prism jewel',(.654,side*.125,.013),.018,.012,
            'glow',axis='Y',verts=6,bevel=.002,group='cosmetic_core')
        text_obj('Meteor / traveler mark','WAYFARER',(-.81,side*.046,.018),
                 .020,'steel',side=side)
    return finish_asset(pivots={'body':(-.30,0,0),'cosmetic_core':(.654,0,.013)})


def build_hammer():
    begin_asset('08_Faultline_Hammer')
    # Long tapered hand-piece. Head is crosswise in Z, so the hero side view
    # reads as a hammer immediately instead of another blade/long gun.
    profile('Faultline / handle backbone',[(-1.23,-.052),(.47,-.065),
            (.52,.092),(-1.23,.065)],.115,'dark',bevel=.014)
    _shaft_wrap(-1.15,-.72,.074)
    # Stylized angular travel grip front bolster.
    profile('Faultline / grip bolster',[(-.76,-.105),(-.64,-.103),
            (-.56,.077),(-.65,.125),(-.79,.078)],.150,'copper',bevel=.016)
    for side in (-1,1):
        profile('Faultline / long armor cheek',[(-.60,-.034),(.25,-.044),
                (.39,.071),(-.52,.067)],.018,'ivory',
                y=side*.066,bevel=.009)
        profile('Faultline / carbon spine',[(-.52,-.021),(.19,-.027),
                (.28,.040),(-.50,.039)],.009,'dark',y=side*.079,bevel=.005)
        line('Faultline / handle amber rail',[(-.49,side*.085,.011),
                (.20,side*.085,.011)],.006,'amber')
        for x in (-.53,.21):
            bolt(x,side*.087,.017,.016)
        text_obj('Faultline / issue','F-08',(-.25,side*.087,-.010),.023,
                 'steel',side=side)
    # Oversized ceramic/metal impact head: horizontal facets and open shadow
    # lines deliberately separate the three material families.
    profile('Faultline / main head silhouette',[(.26,-.328),(.66,-.391),
            (.84,-.284),(.81,.341),(.67,.463),(.26,.402),
            (.14,.267),(.20,-.184)],.302,'dark',bevel=.034)
    # A forward shoulder with the broad enamel surfaces that bind the set.
    for side in (-1,1):
        profile('Faultline / head ceramic shell',[(.29,-.237),(.64,-.298),
                (.755,-.233),(.73,.293),(.64,.382),(.31,.333),
                (.23,.227),(.27,-.121)],.025,'ivory',
                y=side*.166,bevel=.016)
        # A dark round display is framed by machining-like ornament, but has
        # no working internals. Its visibility is entirely exterior.
        cyl('Faultline / core socket',(.478,side*.187,.036),.155,.032,
            'dark',axis='Y',verts=64,bevel=.009)
        torus('Faultline / core copper orbit',(.478,side*.210,.036),
              .126,.014,'copper',axis='Y')
        cyl('Faultline / opaque prism lens',(.478,side*.216,.036),
            .100,.019,'glass',axis='Y',verts=48,bevel=.009,
            group='cosmetic_core')
        torus('Faultline / interior light ring',(.478,side*.230,.036),
              .077,.006,'glow',axis='Y',group='cosmetic_core')
        cyl('Faultline / sun center',(.478,side*.231,.036),.024,.014,
            'amber',axis='Y',verts=32,bevel=.004,group='cosmetic_core')
        for a in (0,pi*.5,pi,pi*1.5):
            x=.478+cos(a)*.124; z=.036+sin(a)*.124
            cyl('Faultline / orbit fastener',(x,side*.226,z),.013,.011,
                'steel',axis='Y',verts=16,bevel=.003)
        # Head plates are separated from the core by small black relief cuts.
        for k in range(4):
            x=.334+k*.075
            profile('Faultline / upper cheek vent',[(x,.275),(x+.034,.281),
                    (x+.046,.324),(x+.014,.319)],.008,
                    'dark',y=side*.184,bevel=.004)
            profile('Faultline / lower cheek vent',[(x,-.188),(x+.035,-.193),
                    (x+.046,-.229),(x+.011,-.223)],.008,
                    'dark',y=side*.184,bevel=.004)
        for x,z in ((.302,.224),(.682,.279),(.677,-.205),(.310,-.156)):
            bolt(x,side*.188,z,.017)
        text_obj('Faultline / forge mark','PH / 08',(.345,side*.188,.220),
                 .025,'dark',side=side)
        text_obj('Faultline / head issue','F-08',(.400,side*.188,-.164),
                 .023,'dark',side=side)
    # A broad strike cap is layered in three material steps. Decorative teeth
    # are flat pads, making this clearly a blunt hammer rather than an axe.
    profile('Faultline / upper cap copper gasket',[(.23,.375),(.68,.430),
            (.79,.353),(.81,.428),(.69,.499),(.22,.446)],.350,
            'copper',bevel=.014)
    profile('Faultline / upper steel impact crown',[(.20,.449),(.69,.508),
            (.82,.437),(.84,.510),(.70,.579),(.19,.521)],.392,
            'steel',bevel=.019)
    for y in (-.143,-.048,.048,.143):
        box('Faultline / impact pad',(.46,y,.558),(.36,.063,.032),
            'dark',bevel=.009,rot=(0,-.115,0))
    # Underside is the smaller counterweight, with a sharply stepped silhouette.
    profile('Faultline / lower counterweight',[(.30,-.287),(.67,-.351),
            (.77,-.287),(.76,-.402),(.64,-.469),(.28,-.407)],
            .325,'steel',bevel=.017)
    profile('Faultline / counterweight enamel',[(.33,-.331),(.63,-.382),
            (.68,-.374),(.65,-.419),(.32,-.366)],.344,'ivory',bevel=.010)
    for side in (-1,1):
        box('Faultline / counterweight light',(.47,side*.180,-.370),
            (.19,.009,.014),'glow',bevel=.003,rot=(0,.16,0))
    # Connection socket and a real visual air gap either side of it.
    cyl('Faultline / handle socket',(.25,0,0),.115,.23,
        'steel',axis='X',verts=40,bevel=.014)
    for x in (.17,.22):
        torus('Faultline / socket trim',(x,0,0),.114,.009,
              'copper',axis='X')
    profile('Faultline / pommel',[(-1.34,-.092),(-1.22,-.084),
            (-1.20,.083),(-1.33,.104),(-1.40,.033)],.153,'steel',bevel=.017)
    for side in (-1,1):
        profile('Faultline / pommel inlay',[(-1.33,-.065),(-1.25,-.059),
                (-1.24,.060),(-1.32,.075),(-1.365,.024)],.009,
                'ivory',y=side*.080,bevel=.007)
        _annular_badge(-1.300,side*.091,.011,.028)
    return finish_asset(pivots={'body':(-.91,0,0),'cosmetic_core':(.478,0,.036)})


BUILDERS = [build_blade, build_polearm, build_hammer]

