# Independent QA — Artoria refinement checkpoint

## Data checks (final promoted models)
- Civilian: 12 mesh objects; armor: 138 mesh objects (including preserved hidden source body and derived clipped parts).
- Both Face objects match the approved creator source exactly: base vertex coordinates, polygon indices, UV coordinates, all 57 shape-key entries (Basis + 56 morph targets), their names and every coordinate. SHA-256 comparisons are in `data-validation.json`.
- Every mesh has an armature modifier and nonzero vertex weights. No nonfinite base mesh coordinates or out-of-range material indices detected.
- All six source texture images have data and are packed in each Blender file.
- Both files contain **zero animation actions**. Editable presentation posing is not evidence of functional walking, combat, or other animation.

## Visual checks
- Civilian front, three-quarter, close-up, back and strict profile inspected. Initial chest poke-through, floating waistband/collar seams, floating placket/buttons and mismatched stale poses were detected and corrected. Final profile has attached buttons/seams and no floating wire.
- Armored front, three-quarter, close-up, back and strict profile inspected including final saved model renders. Initial detached hands, hollow shoulder interfaces, floating chest plates and jagged exposed neck-mask edges were detected and corrected. Latest fitted gorget and derived clipped body resolve the neck-edge defects in back/detail/profile views.
- Final numbered armor renders 01–05 completed and final back, upper-detail and strict-profile pixels were re-inspected after the final save. Neckline, wrist connections and chest-plate attachment corrections remain intact. No additional major static visual blocker was detected.

## Limits / honest status
This is an editable visual refinement checkpoint, not a production-ready animated game character or film-quality sculpt. Source hair-card seams remain visible, especially at crown/rear/profile; experimental hair subdivision is removed, preserving the source Hair mesh and rig. Armor is an interpreted simplified blue/silver outfit, not an exact reproduction of every reference detail. Cloth, rigid skirt, armor articulation and weights have not been validated across locomotion or combat ranges; no cloth simulation or animation quality pass is claimed. User aesthetic acceptance is still required.
