# Model viewer

Local 3D viewer for playable characters and Machines of War.

## Setup (once)

- `npm install` in this folder (three.js).
- `numpy` and `UnityPy` in `../unitypy` (see `../requirements.txt`).
- Put `export-replay-models.py` in this folder. It is a friend's script and is not in git.

## Use

From the repo root:

```sh
unitypy/bin/python3 -I model_viewer/build_models.py    # writes model_viewer/build/
unitypy/bin/python3 -I model_viewer/serve.py           # then open http://127.0.0.1:8765/
```

`build_models.py` converts the **1.45 marketing build (unreleased: keep models and screenshots private)**:
bundles from `client145/Bundles/units`, copied from the build's `StreamingAssets/Bundles/units`, and names
from `extracted_assets_145_marketing`. For another version pass `--bundles` and `--assets` together.

Models use the `mid` meshes, the most detailed ones shipped; units without one fall back to `low`.

Keys: space plays/pauses, left/right step one frame. Drag rotates X/Y (shift-drag Z), scroll zooms.
`?unit=<unitId>&clip=<name>&frame=<n>&rx=&ry=&rz=` opens a given pose.

## Lighting

`pbr_maps.py` converts each unit's `_nms` and `_eao` textures into normal, metalness, roughness, occlusion
and glow maps. The viewer lights them with a key light (directional or point), a rim light, an environment
for reflections, shadows and tone mapping. It is not the game's own shader.

## Local changes to the exporter

- `export_unit` keeps the rig with the most vertices instead of the first one found (without this
  `adept_retributor_01` can export only her cherub).
- It takes geometry from `static_mid` (`--detail`), reads the 1.45 `animations_*` bundles, and
  ignores `_nms` / `_eao` textures when guessing a colour map.
- With mid geometry, bones are also matched by name so clips made for the low rig still drive them.
- `export_unit` takes an `add_maps` hook.
- Only the first UV set is used; reading two sets as interleaved scrambled 20 mid textures.

## Not done yet

Saving screenshots and animations. Weapon and ability effects are not exported.
