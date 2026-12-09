import * as THREE from 'three';

type Vec = [number, number, number];
interface Tier { x: number; z: number; y: number; radius: number; height: number; apex: number; faces: number[]; }
const TIERS = [[2.3, 2.4, 0], [1.8, 2.2, 1.5], [1.25, 2.0, 2.9], [.7, 1.6, 4.1]];
const BOUGHS = [9, 8, 7, 6];
const SNOW = [[1.9, 1.7], [1.4, 3.1], [.9, 4.4]];
const MIX = (a: Vec,
  b: Vec,
  t: number): Vec => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];

function findTiers(g: THREE.BufferGeometry, snow: boolean) {
  const p = g.getAttribute('position'), n = g.getAttribute('normal'), c = g.getAttribute('color'), index = g.index!;
  const groups = new Map<number | string, Tier>();
  for (let i = 0; i < index.count; i += 3) {
    let a = index.getX(i), b = index.getX(i + 1), d = index.getX(i + 2);
    if (snow) {
      if (c.getX(a) < .77 || c.getY(a) < .8 || c.getZ(a) < .84) continue;
    } else if (n.getY(a) < .9999 && n.getY(b) < .9999 && n.getY(d) < .9999) continue;
    if (p.getY(b) > p.getY(a)) [a, b] = [b, a];
    if (p.getY(d) > p.getY(a)) [a, d] = [d, a];
    const y = p.getY(b), x = p.getX(a), z = p.getZ(a), h = p.getY(a) - y;
    if (h < .12 || Math.abs(y - p.getY(d)) > .03) continue;
    const radius = Math.hypot(p.getX(b) - x, p.getZ(b) - z);
    const other = Math.hypot(p.getX(d) - x, p.getZ(d) - z);
    const edge = Math.hypot(p.getX(b) - p.getX(d), p.getZ(b) - p.getZ(d));
    // Production foliage has open nine-sided cones. The snow trays are closed six-sided cones.
    if (radius < .24 ||
      radius > 7 ||
      Math.abs(radius - other) > .06 ||
      Math.abs(edge / radius - (snow ? 1 : .684)) > .055) continue;
    const ratio = h / radius;
    if (snow ? ratio < .10 || ratio > .34 : ratio < .94 || ratio > 2.51) continue;
    const key = snow ? x + ',' + p.getY(a) + ',' + z : a;
    const prior = groups.get(key);
    if (prior) prior.faces.push(i);
    else groups.set(key, { x, y, z, radius, height: h, apex: a, faces: [i] });
  }
  return [...groups.values()].filter(tier => tier.faces.length === (snow ? 6 : 9));
}

function tierIndex(ratio: number, snow: boolean) {
  if (snow) return ratio < .15 ? 1 : ratio < .22 ? 2 : 3;
  return ratio < 1.13 ? 0 : ratio < 1.4 ? 1 : ratio < 1.91 ? 2 : 3;
}

/** Rebuild only complete pine tiers, after landscape clearances have removed any displaced trees.
 * The broadleaf crowns, palm fronds and ground shrubs share these source batches. */
export function carveConiferBoughs(source: THREE.BufferGeometry, snow: boolean) {
  if (!source.index || !source.hasAttribute('normal') || !source.hasAttribute('color')) return null;
  const tiers = findTiers(source, snow);
  if (!tiers.length) return null;
  const index = source.index, p = source.getAttribute('position'), color = source.getAttribute('color');
  const skip = new Uint8Array(index.count / 3), snowBases = new Map<string, number[]>();
  const sourceNormal = source.getAttribute('normal');
  const keepSourceVertices = snow || tiers.length * 9 !== index.count / 3;
  const firstBough = keepSourceVertices ? p.count : 0;
  const sprays = tiers.reduce((total, t) => total + BOUGHS[tierIndex(t.height / t.radius, snow)], 0);
  const lowBoughs = snow ? 0 : tiers.filter(t => tierIndex(t.height / t.radius, false) === 0).length * 3;
  const skirts = snow ? 0 : tiers.reduce((sum, t) => {
    const level = tierIndex(t.height / t.radius, false);
    return sum + (level < 2 ? BOUGHS[level] : 0);
  }, 0);
  const vertices = firstBough + (snow ? sprays * 5 : tiers.length + sprays * 3 + skirts * 3 + lowBoughs * 7);
  const positions = new Float32Array(vertices * 3),
    normals = new Float32Array(vertices * 3),
    colors = new Uint8Array(vertices * 3);
  if (keepSourceVertices) {
    positions.set(p.array); normals.set(sourceNormal.array);
    if ('isInterleavedBufferAttribute' in color) {
      const attr = color as THREE.InterleavedBufferAttribute, bytes = attr.data.array;
      for (let i = 0, read = attr.offset, write = 0; i < color.count; i++, read += attr.data.stride) {
        colors[write++] = bytes[read]; colors[write++] = bytes[read + 1]; colors[write++] = bytes[read + 2];
      }
    } else if (color.normalized && color.array instanceof Uint8Array) colors.set(color.array);
    else for (let i = 0; i < color.count; i++) {
      colors[i * 3] = Math.round(255 * color.getX(i));
      colors[i * 3 + 1] = Math.round(255 * color.getY(i));
      colors[i * 3 + 2] = Math.round(255 * color.getZ(i));
    }
  }
  const Index = vertices > 65535 ? Uint32Array : Uint16Array;
  const added = new Index(sprays * 12 + skirts * 3 + lowBoughs * 27);
  let vertexCount = firstBough, addedCount = 0;
  for (const t of tiers) {
    for (const i of t.faces) skip[i / 3] = 1;
    const level = tierIndex(t.height / t.radius, snow);
    const [width, rise, base] = TIERS[level];
    const scale = t.radius / (snow ? SNOW[level - 1][0] : width);
    const floor = snow ? t.y + (base - SNOW[level - 1][1] + .125) * scale : t.y;
    if (snow) {
      const key = t.x + ',' + t.z;
      const floors = snowBases.get(key) ?? [];
      floors.push(t.y); snowBases.set(key, floors);
    }
    const r = width * scale, h = rise * scale, count = BOUGHS[level], step = Math.PI * 2 / count;
    // A broad, slowly varying angle keeps independently quantized snow and needles together.
    const phase = 1.68 * Math.sin(t.x * .087 + t.z * .051) + level * 1.77;
    const plane = (angle: number,
      radius: number,
      lift: number): Vec => [t.x + Math.cos(angle) * radius, floor + h * lift, t.z + Math.sin(angle) * radius];
    const peak = plane(phase + 1.2, .065 * r, 1);
    const rim: Vec[] = [], points: Vec[] = [], elbows: Vec[] = [];
    for (let i = 0; i < count; i++) {
      const angle = phase + i * step;
      const variation = Math.sin(2 * angle + .65 * level + phase);
      rim.push(plane(angle + .038 * variation,
        r * (.815 + .09 * variation),
        .13 + .078 * Math.cos(3 * angle - phase)));
      elbows.push(plane(angle + step * (.38 + .15 * variation),
        r * (.48 + .065 * variation),
        .40 + .062 * Math.cos(angle + level)));
      points.push(plane(angle + step * (.49 + .10 * Math.sin(3 * angle - phase)),
        r * (1.055 + .082 * Math.cos(2 * angle + phase)), .008 + .085 * Math.sin(2 * angle + .38 * level)));
    }
    // Preserve the authored regional hue and the upward light response of the needle masses.
    const sample = index.getX(t.faces[0]), rgb = [color.getX(sample), color.getY(sample), color.getZ(sample)];
    const vertex = (v: Vec, up: number, tone: number) => {
      const offset = vertexCount++, at = offset * 3, dx = (v[0] - t.x) / r, dz = (v[2] - t.z) / r;
      const length = Math.hypot(dx, up, dz);
      positions[at] = v[0]; positions[at + 1] = v[1] + (snow ? .085 * scale : 0); positions[at + 2] = v[2];
      normals[at] = dx / length; normals[at + 1] = up / length; normals[at + 2] = dz / length;
      for (let q = 0; q < 3; q++) colors[at + q] = Math.min(255, Math.round(255 * rgb[q] * tone));
      return offset;
    };
    if (snow) {
      // Separate snow pads follow the two faces of each sloping bough. Green tips and
      // inter-branch seams remain visible where the load thins toward the eaves.
      for (let i = 0; i < count; i++) {
        const j = (i + 1) % count, end = points[i];
        const endFraction = .78 + .075 * Math.sin(phase + i * 2.2);
        const elbow = elbows[i];
        // Snow lies on the outer pair of folded faces, with a broad shoulder
        // above the elbow. It loads the branch midway out and leaves needle tips free.
        const a = vertex(MIX(peak, elbow, .60), 1, 1.0);
        const b = vertex(MIX(elbow, rim[i], .84), .54, .91);
        const c = vertex(MIX(elbow, end, endFraction), .40, .98);
        const d = vertex(MIX(elbow, rim[j], .80), .57, .89);
        const ridge = vertex(elbow, .64, 1);
        added.set([a, ridge, b, a, d, ridge, ridge, c, b, ridge, d, c], addedCount); addedCount += 12;
      }
    } else {
      const a = vertex(peak, 1, 1.05);
      const seams = rim.map(v => vertex(v, .48, .84));
      const tips = points.map((v, i) => vertex(v, .24, .94 + .075 * Math.cos(i * 2 + phase)));
      for (let i = 0; i < count; i++) {
        const j = (i + 1) % count;
        const ridge = vertex(elbows[i], .59, 1.02);
        added.set([a, ridge, seams[i], a, seams[j], ridge, ridge, tips[i], seams[i], ridge, seams[j], tips[i]],
          addedCount);
        addedCount += 12;
        // The returning edge is visible when the player looks up beneath the skirt.
        if (level < 2) {
          const b = vertex(rim[i], -.68, .64), c = vertex(points[i], -.68, .67), d = vertex(rim[j], -.68, .64);
          added.set([b, c, d], addedCount); addedCount += 3;
        }
        if (level === 0 && i % 3 === 0) {
          // Three exposed supporting limbs connect the underside of the skirt to the real trunk.
          const angle = phase + (i + .43) * step, ux = Math.cos(angle), uz = Math.sin(angle);
          const start = plane(angle, r * .025, .11),
            bend = MIX(start, elbows[i], .84),
            tip = MIX(elbows[i], points[i], .49);
          bend[1] -= .105 * scale;
          const bark = (v: Vec, up: number) => {
            const index = vertex(v, up, 1), at = index * 3;
            colors[at] = 34; colors[at + 1] = 23; colors[at + 2] = 14;
            return index;
          };
          const first = vertexCount;
          for (const [point, radius] of [[start, .105 * scale], [bend, .060 * scale]] as const) {
            bark([point[0] - uz * radius, point[1], point[2] + ux * radius], .3);
            bark([point[0] + uz * radius, point[1], point[2] - ux * radius], .3);
            bark([point[0], point[1] - 1.3 * radius, point[2]], -.9);
          }
          const end = bark(tip, -.3);
          for (let k = 0; k < 3; k++) {
            const m = first + k, next = first + (k + 1) % 3;
            added.set([m, m + 3, next, next, m + 3, next + 3, m + 3, end, next + 3], addedCount);
            addedCount += 9;
          }
        }
      }
    }
  }
  const indices = new Index(index.count - tiers.length * (snow ? 18 : 27) + addedCount);
  let count = 0;
  for (let i = 0; i < index.count; i += 3) {
    if (skip[i / 3]) continue;
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
    // The tray's underside has split normals but shares the cap's lower centre position.
    if (snow && source.getAttribute('normal').getY(a) < -.99 && [a, b, c].some(v =>
      snowBases.get(p.getX(v) + ',' + p.getZ(v))?.some(y => Math.abs(p.getY(v) - y) < .035))) continue;
    indices[count++] = a; indices[count++] = b; indices[count++] = c;
  }
  indices.set(added, count);
  const result = new THREE.BufferGeometry();
  result.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  result.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  result.setAttribute('color', new THREE.BufferAttribute(colors, 3, true));
  result.setIndex(new THREE.BufferAttribute(indices.subarray(0, count + addedCount), 1));
  // Retain conservative bounds for culling before spatial chunking. The largest
  // new bough projects less than a metre beyond the old closed silhouette.
  if (!source.boundingBox) source.computeBoundingBox();
  result.boundingBox = source.boundingBox!.clone().expandByScalar(1);
  result.boundingSphere = result.boundingBox.getBoundingSphere(new THREE.Sphere());
  return result;
}
