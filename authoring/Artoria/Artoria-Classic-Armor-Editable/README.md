# Artoria — two editable outfit studies for Parhelion

**Visual refinement checkpoint, not a claim of final game-ready production quality.**

## Open in Blender 4.3+
- `civilian/artoria_civilian_refined.blend` — tailored ivory blouse, navy skirt, grosgrain ribbons, refined material response, stitched placket and pearl buttons, relaxed presentation pose.
- `armored/Artoria_Classic_Armor.blend` — independently modeled blue/ivory dress, silver breastplate and segmented waist armor, bracers, gauntlet details and boots; uses the same approved face.
- `renders/` and `armored/*.png` — actual Cycles renders from the editable geometry, not generated concept images.

The source face's vertex positions, polygon topology, UVs, and all 56 original morph targets (plus Basis) are compared byte-for-byte against the original in `qa/data-validation.json`. See that file for current verified counts. Facial shape keys keep their source `target_*` names; no semantic naming or animation is asserted for them.

## Editing
Original armature names are retained. The authored outfit pieces have named materials and rig vertex groups. All texture images are packed. The civilian's covered torso is hidden by a reversible Mask modifier, not deleted. Garment thickness and smoothing remain non-destructive modifiers. `refined_shared.blend` is a common rest-pose working base, not one of the final outfits.

## Animation scope
Original imported FBX clips contained no changing channels and were removed. This visual checkpoint contains editable static presentation poses, not authored animation clips. It is **not** a walk, run, combat animation, cloth simulation, or engine integration guarantee. Wide-range pose clipping, cloth dynamics and retargeting require a separate production pass.

## Source, attribution, terms
Original Artoria model by **mastjie**; creator says base mesh originated in VRoid Studio, clothing/accessories/texturing in Blender, rig via Mixamo.
- Creator: https://twitter.com/mastjie
- Creator support: https://ko-fi.com/mastjie
- Exact supplied terms: `source/CREATOR-TERMS.txt`
- Original unmodified download: `source/mastjie-original-artoria.zip`
- Original hashes: `source/original-sha256.txt`

The creator's supplied terms permit commercial use, modification and redistribution and appreciate attribution. Those terms concern the supplied model; they are not a separate clearance of third-party character/IP rights. No publication, paid service, third-party upload, or user-Mac action was performed for this work.

## Reproducibility / QA
Build scripts under `scripts/` record the executed workspace operations (absolute source paths must be adapted before rerunning on another machine); the packed `.blend` files open independently. Measured preservation and finite-geometry/rig/material checks are under `qa/`. Renders were inspected and iterated to remove conversion selection corruption, misplaced stitching, major torso poke-through, hollow shoulder caps and detached hands. No claim of premium finish or exhaustive animation collision certification is made.
