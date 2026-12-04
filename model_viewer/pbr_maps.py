"""Turn a `mid` unit's extra textures into standard glTF material maps.

Next to each `<name>_basecolor` the game ships (channels worked out from the textures themselves):
  <name>_nms  R,G tangent-space normal X,Y (OpenGL handedness)   B metal mask   A smoothness
  <name>_eao  RGB emissive colour                                A ambient occlusion
"""
import io
import re

import numpy as np
from PIL import Image


def _add(glb, images, img):
    buf = io.BytesIO()
    img.save(buf, 'JPEG', quality=94, subsampling=0)
    images.append({'bufferView': glb.view(buf.getvalue()), 'mimeType': 'image/jpeg'})
    return {'index': len(images) - 1}  # the exporter makes texture i from image i


def add_maps(bundle, base_pid, glb, images, material):
    """Add whichever maps exist for the base colour texture `base_pid` to `material`."""
    textures = {o.read().m_Name.lower(): o for o in bundle.env.objects if o.type.name == 'Texture2D'}
    base = bundle.O[base_pid].read().m_Name.lower()
    if 'basecolor' not in base:
        return

    def load(kind):
        o = textures.get(re.sub('basecolor', kind, base))
        return o.read().image.convert('RGBA') if o else None

    nms, eao = load('nms'), load('eao')
    occlusion = eao.getchannel('A') if eao else None
    pbr = material['pbrMetallicRoughness']

    if nms:
        a = np.asarray(nms, dtype=np.float32)
        xy = a[..., :2] / 127.5 - 1
        z = np.sqrt(np.clip(1 - (xy ** 2).sum(-1), 0, 1))
        normal = np.dstack([xy, z])
        material['normalTexture'] = _add(glb, images, Image.fromarray(np.rint((normal + 1) * 127.5).astype(np.uint8), 'RGB'))
        # glTF packs occlusion in R, roughness in G, metalness in B
        ao = occlusion.resize(nms.size, Image.BILINEAR) if occlusion else Image.new('L', nms.size, 255)
        orm = Image.merge('RGB', (ao, nms.getchannel('A').point(lambda s: 255 - s), nms.getchannel('B')))
        ref = _add(glb, images, orm)
        pbr.update({'metallicFactor': 1, 'roughnessFactor': 1, 'metallicRoughnessTexture': ref})
        if occlusion:
            material['occlusionTexture'] = ref

    if eao:
        glow = eao.convert('RGB')
        if max(hi for _, hi in glow.getextrema()) > 24:  # most units have nothing that glows
            material['emissiveTexture'] = _add(glb, images, glow)
            material['emissiveFactor'] = [1, 1, 1]
