import * as THREE from 'three';

// The front rope is carried by three timber brackets. The rear edge is
// laced along a batten. Each two-support span has its own weighted belly.
export const MARKET_HALF_SPAN = 3.20;
export const MARKET_REAR = 2.47;
export const MARKET_FRONT = 3.98;
export const MARKET_LIP = -.37;

// One repeat covers 19.2 cm of canvas. The paired yarns are 4 mm apart
// across the bolt and 3 mm along it. Broad stripes still come from the dye.
const WEAVE_TILE = .192;
function linenMaterial() {
  const size = 256, tau = Math.PI * 2;
  const albedo = new Uint8Array(size * size * 4), normals = new Uint8Array(albedo.length);
  const relief = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size;
    const warp = u * 48 + .075 * Math.sin(tau * (u + 3 * v));
    const weft = v * 64 + .06 * Math.sin(tau * (4 * u - v));
    const warpYarn = .5 + .5 * Math.cos(tau * warp), weftYarn = .5 + .5 * Math.cos(tau * weft);
    const over = .5 + .5 * Math.cos(Math.PI * warp) * Math.cos(Math.PI * weft);
    const height = warpYarn * over + weftYarn * (1 - over);
    const slub = Math.sin(tau * (9 * u + v)) * Math.sin(tau * (2 * u - v));
    const thread = Math.round(222 + 24 * height + 5 * slub);
    const i = y * size + x;
    relief[i] = height;
    albedo[i * 4] = albedo[i * 4 + 1] = albedo[i * 4 + 2] = thread;
    albedo[i * 4 + 3] = 255;
  }
  // Tangent normals follow the twisted threads as the cloth billows. Wrap
  // the finite differences at the repeat seam before building the mip chain.
  const normal = new THREE.Vector3();
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = relief[y * size + (x + 1) % size] - relief[y * size + (x + size - 1) % size];
    const dy = relief[((y + 1) % size) * size + x] - relief[((y + size - 1) % size) * size + x];
    normal.set(-dx, -dy, 1).normalize();
    const i = (y * size + x) * 4;
    normals[i] = Math.round((normal.x + 1) * 127.5);
    normals[i + 1] = Math.round((normal.y + 1) * 127.5);
    normals[i + 2] = Math.round((normal.z + 1) * 127.5);
    normals[i + 3] = 255;
  }
  function tile(data: Uint8Array, colorSpace: THREE.ColorSpace) {
    const texture = new THREE.DataTexture(data, size, size);
    texture.colorSpace = colorSpace;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = 4;
    texture.needsUpdate = true;
    return texture;
  }
  const material = new THREE.MeshStandardMaterial({
    name: 'HomeMarketLinen', vertexColors: true, metalness: 0, roughness: .96,
    map: tile(albedo, THREE.SRGBColorSpace), normalMap: tile(normals, THREE.NoColorSpace),
    normalScale: new THREE.Vector2(.27, .27),
  });
  material.userData.noGroundGrime = true;
  return material;
}

export function makeMarketCanvas() {
  const positions: number[] = [],
    windPositions: number[] = [],
    colors: number[] = [],
    uvs: number[] = [],
    indices: number[] = [];
  const widths = 6, stripes = 8;
  const depths = [0, .2, .45, .7, .90, 1, 1, 1, 1];
  const rows = depths.length;

  for (let stripe = 0; stripe < stripes; stripe++) {
    const first = positions.length / 3;
    const dye = new THREE.Color(stripe % 2 ? '#e4cc98' : '#aa4f40');
    const binding = new THREE.Color('#76604c');
    for (const outer of [true, false]) {
      const start = positions.length / 3;
      for (let row = 0; row < rows; row++) {
        const t = depths[row];
        for (let col = 0; col <= widths; col++) {
          const u = (stripe + col / widths) / stripes;
          const bay = (u * 2) % 1;
          const sag = 4 * bay * (1 - bay);
          const belly = 4 * t * (1 - t);
          const fold = Math.cos(2 * Math.PI * (stripe + col / widths) + .65 * t);
          const scallop = Math.sin(Math.PI * col / widths);
          const dx = (2 * u - 1) * MARKET_HALF_SPAN;
          let y = .13 + (MARKET_LIP - .13) * t - sag * (.29 * t + .13 * belly) + .044 * belly * fold;
          let z = THREE.MathUtils.lerp(MARKET_REAR, MARKET_FRONT, t) - .075 * sag * t;
          // Fold over the rope, then into a scalloped valance with a dyed hem.
          if (row >= 6) {
            z += .047 + scallop * .03;
            y -= row === 6 ? .055 : .14 + .15 * scallop + (row === 8 ? .028 : 0);
          }
          if (!outer) {
            y -= row < 6 ? .014 : .004;
            z -= row < 5 ? 0 : .014;
          }
          const free = sag * t;
          const gust = (.64 + .36 * Math.sin(u * Math.PI * 3 - t * 1.2)) * free;
          // Follow the rest surface in metres, including the turned-down
          // valance. The same points keep their yarns throughout a gust.
          const above = positions.length / 3 - (widths + 1);
          const v = row === 0 ? 0 : uvs[2 * above + 1]
            + Math.hypot(y - positions[3 * above + 1], z - positions[3 * above + 2]) / WEAVE_TILE;
          uvs.push((dx + MARKET_HALF_SPAN) / WEAVE_TILE, v);
          positions.push(dx, y, z);
          windPositions.push(dx, y + .076 * gust, z + .12 * gust);
          const color = row === 8 ? binding : dye;
          colors.push(color.r, color.g, color.b);
        }
      }
      for (let row = 0; row < rows - 1; row++) for (let col = 0; col < widths; col++) {
        const a = start + row * (widths + 1) + col, b = a + widths + 1;
        if (outer) indices.push(a, b, a + 1, a + 1, b, b + 1);
        else indices.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
    // Bind the outer perimeter only. The internal stripes share their sewn edges.
    const layerSize = rows * (widths + 1);
    function bind(edge: number[]) {
      // The narrow stitched edges need their own UVs across the thickness.
      let run = 0;
      for (const [i, at] of edge.entries()) {
        const face = 3 * (first + at), back = face + 3 * layerSize;
        if (i) {
          const prev = 3 * (first + edge[i - 1]);
          run += Math.hypot(positions[face] - positions[prev], positions[face + 1] - positions[prev + 1],
            positions[face + 2] - positions[prev + 2]) / WEAVE_TILE;
        }
        const index = positions.length / 3;
        for (const vertex of [face, back]) {
          positions.push(positions[vertex], positions[vertex + 1], positions[vertex + 2]);
          windPositions.push(windPositions[vertex], windPositions[vertex + 1], windPositions[vertex + 2]);
          colors.push(colors[vertex], colors[vertex + 1], colors[vertex + 2]);
        }
        const thickness = Math.hypot(positions[back + 1] - positions[face + 1], positions[back + 2] - positions[face + 2]);
        uvs.push(run, 0, run, thickness / WEAVE_TILE);
        if (i) indices.push(index - 2, index, index - 1, index, index + 1, index - 1);
      }
    }
    const columns = Array.from({ length: widths + 1 }, (_, col) => col);
    const ends = Array.from({ length: rows }, (_, row) => row * (widths + 1));
    bind(columns);
    bind(columns.map(col => layerSize - 1 - col));
    if (stripe === 0) bind(ends.slice().reverse());
    if (stripe === stripes - 1) bind(ends.map(at => at + widths));
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(indices);
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeVertexNormals();
  const billowed = new THREE.BufferGeometry();
  billowed.setIndex(geometry.index);
  billowed.setAttribute('position', new THREE.Float32BufferAttribute(windPositions, 3));
  billowed.computeVertexNormals();
  geometry.morphAttributes.position = [billowed.getAttribute('position') as THREE.BufferAttribute];
  geometry.morphAttributes.normal = [billowed.getAttribute('normal') as THREE.BufferAttribute];
  const cloth = new THREE.Mesh(geometry, linenMaterial());
  cloth.name = 'HomeMarketCanvas';
  cloth.castShadow = cloth.receiveShadow = true;
  return cloth;
}
