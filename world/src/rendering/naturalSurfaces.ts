import * as THREE from 'three';
import { repeatingTexture, tileNoise } from './surfaceGrain';

type Surface = 'bark' | 'rock' | 'leaves' | 'palm';

export function naturalSurfaceFor(mesh: string, material: string): Surface | undefined {
  if (material === 'M_Foliage') return 'leaves';
  if (mesh === 'egypt_Palms_Trunks') return 'palm';
  if (/(?:^|_)Trees_Trunks(?:_|$)/.test(mesh)) return 'bark';
  if (/^Rocks(?:_|$)/.test(mesh)) return 'rock';
}

let atlas: THREE.DataTexture | undefined;

// The shipped foliage has vertex colours and no UV chart. These small, periodic
// motifs sit underneath that paint. All regions share one mipmapped 64 KiB atlas.
function surfaceAtlas() {
  if (atlas) return atlas;
  const size = 128, bytes = new Uint8Array(size * size * 4);
  const tau = Math.PI * 2;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size, i = 4 * (y * size + x);
    const coarse = tileNoise(u, v, 4, 4, 29);
    const grit = tileNoise(u, v, 48, 51, 3);
    const fibre = tileNoise(u + .1 * coarse, v, 21, 4, 13);
    const cleft = THREE.MathUtils.smoothstep(fibre, .53, .75);
    bytes[i] = 170 + 36 * fibre - 125 * cleft + 34 * (grit - .5);

    const vein = Math.abs(Math.sin(tau * (3 * v + u + .54 * coarse)));
    const mineral = 1 - THREE.MathUtils.smoothstep(vein, .04, .28);
    bytes[i + 1] = 106 + 57 * coarse + 52 * (grit - .5) + 42 * mineral;

    bytes[i + 2] = 103 + 34 * coarse;
    const ring = Math.cos(tau * (4 * v + .13 * coarse));
    bytes[i + 3] = 140 + 44 * fibre - 84 * THREE.MathUtils.smoothstep(ring, .55, .95);
  }

  // Short, paired brush marks along a shoot. Wrap each stamp at the tile edge
  // so a crown never shows a rectangular seam, even in close-up.
  function leaf(cx: number, cy: number, angle: number, length: number, width: number) {
    const c = Math.cos(angle), s = Math.sin(angle), bound = Math.ceil(length + width);
    for (let y = Math.floor(cy) - bound;
      y <= cy + bound;
      y++) for (let x = Math.floor(cx) - bound;
        x <= cx + bound;
        x++) {
        const dx = x - cx, dy = y - cy;
        const t = (dx * c + dy * s) / length;
        if (Math.abs(t) >= 1) continue;
        const across = (-dx * s + dy * c) / width;
        const edge = 1 - Math.abs(t) ** 1.55 - Math.abs(across);
        if (edge <= 0) continue;
        const i = 4 * (((y + size) % size) * size + ((x + size) % size)) + 2;
        bytes[i] += (Math.min(210, 160 + across * 55) - bytes[i]) * Math.min(1, edge * width);
      }
  }
  for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) {
    const u = col / 4, v = row / 4, n = tileNoise(u, v, 4, 4, 81);
    const angle = tau * n, c = Math.cos(angle), s = Math.sin(angle);
    const cx = (col + .25 + .5 * tileNoise(u, v, 4, 4, 17)) * 32;
    const cy = (row + .25 + .5 * tileNoise(u, v, 4, 4, 43)) * 32;
    for (let pair = 0; pair < 3; pair++) for (const side of [-1, 1]) {
      const along = (pair - 1) * 5, off = side * (4.5 - pair * .8);
      leaf(cx + c * along - s * off, cy + s * along + c * off,
        angle + side * .76, 5.8 - pair * .6, 2.4 - pair * .2);
    }
    leaf(cx + c * 10, cy + s * 10, angle, 5, 2);
  }
  atlas = repeatingTexture('Bark, mineral beds and foliage brushwork', bytes, size);
  return atlas;
}

const pigment: Record<Surface, string> = {
  leaves: `
    mat3x2 chart = mat3x2(.77, 0., 0., .77, .3311, .6006);
    float brush = textureGrad(uNaturalSurface, chart * p, chart * dx, chart * dy).b - .5;
    // Preserve the high-value snow caps and pale blossom paint.
    float sat = max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b))
              - min(diffuseColor.r, min(diffuseColor.g, diffuseColor.b));
    diffuseColor.rgb *= 1.0 + brush * fade * mix(.16, .58, smoothstep(.02, .19, sat));
  `,
  rock: `
    mat3x2 chart = mat3x2(.52, .22, 0., .82, -.35, .33);
    float bed = textureGrad(uNaturalSurface, chart * p, chart * dx, chart * dy).g - .53;
    diffuseColor.rgb *= 1.0 + fade * bed * vec3(.83, .68, .51);
    naturalHeight = bed * .019 * fade;
  `,
  bark: `
    // White birches and green bamboo have horizontal markings.
    float cane = smoothstep(.028, .10, diffuseColor.g - diffuseColor.r);
    float pale = smoothstep(.44, .72, min(diffuseColor.r, min(diffuseColor.g, diffuseColor.b)));
    float bark = mix(fibres.r, fibres.a, max(cane, pale)) - .54;
    diffuseColor.rgb *= 1.0 + bark * .73 * fade;
    naturalHeight = bark * .010 * fade;
  `,
  palm: `
    float scar = fibres.a - .54;
    diffuseColor.rgb *= 1.0 + scar * .70 * fade;
    naturalHeight = scar * .009 * fade;
  `,
};

/** Chain the regional toon treatment. Rest-space coordinates keep the small
 * foliage marks attached to leaves as their wind animation moves the mesh. */
export function applyNaturalSurface(material: THREE.Material, surface: Surface) {
  const shade = material.onBeforeCompile, program = material.customProgramCacheKey();
  material.customProgramCacheKey = () => program + '/nature-' + surface;
  material.onBeforeCompile = function (shader, renderer) {
    shade.call(this, shader, renderer);
    shader.uniforms.uNaturalSurface = { value: surfaceAtlas() };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vNaturalRest;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvNaturalRest = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>',
        '#include <common>\nvarying vec3 vNaturalRest;\nuniform sampler2D uNaturalSurface;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        float naturalHeight = 0.0;`)
      .replace('#include <alphamap_fragment>', `{
        vec3 p = vNaturalRest;
        float fade = 1.0 - smoothstep(12.0, 44.0, length(vViewPosition));
        // Gradients stay valid on a quad straddling the fade boundary.
        vec3 dx = dFdx(p), dy = dFdy(p);
        if (fade > 0.0) {
        ${surface === 'bark' || surface === 'palm' ? `
          vec3 face = abs(cross(dx, dy));
          float side = face.x / max(face.x + face.z, 1e-8);
          vec2 scale = vec2(1.3, .82);
          vec4 fibres = mix(textureGrad(uNaturalSurface, p.xy * scale, dx.xy * scale, dy.xy * scale),
                            textureGrad(uNaturalSurface, p.zy * scale, dx.zy * scale, dy.zy * scale), side);
        ` : ''}
        ${pigment[surface]}
        }
      }
      #include <alphamap_fragment>`);
    if (surface !== 'leaves') {
      shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          vec3 dx = dFdx(-vViewPosition), dy = dFdy(-vViewPosition);
          vec3 tx = cross(dy, normal), ty = cross(normal, dx);
          float area = dot(dx, tx);
          vec3 slope = (tx * dFdx(naturalHeight) + ty * dFdy(naturalHeight))
            * sign(area) / max(abs(area), 1e-7);
          normal = normalize(normal - slope / max(1.0, 3.0 * length(slope)));
        }`);
    }
  };
}
