# Classic blue / silver armor — editable visual refinement

Original base: **Artoria by mastjie**, with the creator's original face geometry, UVs, facial shape keys, hair base, body and skeleton preserved. Creator: https://twitter.com/mastjie . The bundled original readme grants modification and redistribution; it does not establish ownership of the Fate character/IP.

The armor adaptation is actual editable Blender mesh geometry, not an image projection or generated concept image. It includes:
- Tailored cobalt sleeves with a weighted cloth shoulder bridge and narrow fluted shoulder section.
- Closed sloping silver neck yoke and short fitted gorget.
- Shaped silver cuirass, raised breast shield, tapered lower shield, blue leaf enamel, rolled seams.
- Individually separated overlapping side tassets, rivets and visible leather belt suspension tabs.
- Fluted ivory underskirt, open cobalt overskirt, central tabard, modeled gold edging.
- Four sliding forearm lames per side, back-of-hand plates and individually rigged finger lames.
- Creator-fitted boot geometry with a new silver material.

The original civilian outfit is hidden, not destroyed. The original Body is hidden intact. Visible head/neck and hands use editable, precisely plane-clipped copies of that original skin mesh with its UVs and weights; the neck cut is concealed inside the fitted gorget. The separate approved Face object is unchanged. Rear hair ribbon is preserved. Source files remain untouched in the original research folder.

## Editable asset and inspection views

- `Artoria_Classic_Armor.blend`
- `01-armor-three-quarter.png`
- `02-armor-front.png`
- `03-armor-back.png`
- `04-armor-upper-detail.png`
- `05-armor-profile.png`

Reproducible construction: `../scripts/armor.py`; strict profile renderer: `../scripts/armor_profile.py`; final five-view rendering / hero-camera save: `../scripts/armor_finish.py`.

Final assembly refinements include torso-conforming chest/abdomen plates, anatomically continuous neck coverage, visible weighted sleeve-to-torso connections, and suspended tasset connections checked from a strict profile.

## Honest production status

This is a visual refinement checkpoint, not an engine-ready combat character. Armor pieces have bone weights/armature modifiers and a non-destructive A-pose for inspection. Original static FBX clips are not represented as functional animations. The long skirt and tassets currently use hips weighting (not cloth simulation); shoulder/upper sleeve weights are intentionally simple. Locomotion, combat, skirt deformation, collision envelopes, LODs and game-engine export remain unverified. A limited idle may be authored separately by the supervising task and must be verified independently.
