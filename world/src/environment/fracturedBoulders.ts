import * as THREE from 'three';

const bedding = {
  alpha: { slope: .42, direction: .45, relief: .10 },
  britain: { slope: .28, direction: 1.38, relief: .13 },
  blacksail: { slope: .65, direction: -.85, relief: .12 },
  winter: { slope: .50, direction: 2.44, relief: .09 },
  kyoto: { slope: .72, direction: -.21, relief: .08 },
};
type RockRegion = keyof typeof bedding;
type Vertex = { point: THREE.Vector3; color: THREE.Vector3 };

function split(polygon: Vertex[], normal: THREE.Vector3, level: number, intersections?: Vertex[]) {
  const below: Vertex[] = [], above: Vertex[] = [];
  let previous = polygon[polygon.length - 1], last = normal.dot(previous.point) - level;
  for (const vertex of polygon) {
    const distance = normal.dot(vertex.point) - level;
    if ((last < 0) !== (distance < 0)) {
      const t = last / (last - distance);
      const hit = {
        point: previous.point.clone().lerp(vertex.point, t),
        color: previous.color.clone().lerp(vertex.color, t)
      };
      below.push(hit); above.push(hit); intersections?.push(hit);
    }
    (distance < 0 ? below : above).push(vertex);
    previous = vertex; last = distance;
  }
  return [below, above];
}

// Meshopt changes the face order, and each hard edge has separate normal vertices.
// Weld positions only to recover each original stone after route clearance.
function stones(geometry: THREE.BufferGeometry) {
  const p = geometry.getAttribute('position'), index = geometry.index!;
  const roots = new Int32Array(p.count), welded = new Map<string, number>();
  for (let i = 0; i < p.count; i++) {
    const key = p.getX(i) + ',' + p.getY(i) + ',' + p.getZ(i);
    const old = welded.get(key); roots[i] = old ?? i;
    if (old === undefined) welded.set(key, i);
  }
  function root(i: number) {
    while (i !== roots[i]) { roots[i] = roots[roots[i]]; i = roots[i]; }
    return i;
  }
  for (let i = 0; i < index.count; i += 3) {
    const a = root(index.getX(i));
    roots[root(index.getX(i + 1))] = a;
    roots[root(index.getX(i + 2))] = a;
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < index.count; i += 3) {
    const id = root(index.getX(i));
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(index.getX(i), index.getX(i + 1), index.getX(i + 2));
  }
  return groups.values();
}

/** Carve a broad cheek and one recessed bedding joint into each intact five-sided-face boulder.
 * The bevel, fresh cut and original vertex paint share the existing rock draw batch. */
export function fractureBoulders(region: string, source: THREE.BufferGeometry) {
  if (!Object.hasOwn(bedding, region) || !source.index?.count) return null;
  const p = source.getAttribute('position'), c = source.getAttribute('color');
  if (!p || !c || Object.keys(source.attributes).some(k => !['position', 'normal', 'color'].includes(k))) return null;
  const profile = bedding[region as RockRegion], sourceNormals = source.getAttribute('normal');
  if (!sourceNormals) return null;
  const positions: number[] = [], normals: number[] = [], colors: number[] = [], indices: number[] = [];
  const vertices: Vertex[] = new Array(p.count);
  const read = (i: number) => vertices[i] ??= {
    point: new THREE.Vector3().fromBufferAttribute(p, i),
    color: new THREE.Vector3().fromBufferAttribute(c, i),
  };
  const normal = new THREE.Vector3(), edge = new THREE.Vector3(), area = new THREE.Vector3();
  function face(poly: Vertex[], tone: number) {
    if (poly.length < 3) return;
    const start = positions.length / 3;
    // Evaluate winding at GPU precision. Cuts near a quantized corner can round two points together.
    const points = poly.map(v => new THREE.Vector3(Math.fround(v.point.x), Math.fround(v.point.y), Math.fround(v.point.z)));
    // Clipping a triangulated pentagon can leave an extra collinear edge vertex.
    normal.set(0, 0, 0);
    for (let i = 1; i < poly.length - 1; i++) {
      area.subVectors(points[i], points[0]).cross(edge.subVectors(points[i + 1], points[0]));
      normal.add(area);
    }
    if (normal.lengthSq() < 1e-14) return;
    normal.normalize();
    for (const { point, color } of poly) {
      positions.push(point.x, point.y, point.z); normals.push(normal.x, normal.y, normal.z);
      colors.push(Math.min(255, Math.round(color.x * tone * 255)),
        Math.min(255, Math.round(color.y * tone * 255)),
        Math.min(255, Math.round(color.z * tone * 255)));
    }
    for (let i = 1; i < poly.length - 1; i++) {
      area.subVectors(points[i], points[0]).cross(edge.subVectors(points[i + 1], points[0]));
      if (area.dot(normal) > 1e-7) indices.push(start, start + i, start + i + 1);
    }
  }

  let changed = false;
  for (const ids of stones(source)) {
    // Some paths cut through the shipped sandstone set. Leave partial and hand-made pieces alone.
    if (ids.length !== 108) {
      for (let i = 0; i < ids.length; i += 3) face([read(ids[i]), read(ids[i + 1]), read(ids[i + 2])], 1);
      continue;
    }
    // Restore the flat pentagons before carving. This removes the exporters' diagonals from the
    // bevel and prevents a single ledge crossing a face from turning into nine thin triangles.
    const planes = new Map<string, { indices: Set<number>; normal: THREE.Vector3 }>();
    for (let i = 0; i < ids.length; i += 3) {
      const first = ids[i],
        nx = sourceNormals.getX(first),
        ny = sourceNormals.getY(first),
        nz = sourceNormals.getZ(first);
      const key = nx + ',' + ny + ',' + nz;
      if (!planes.has(key)) planes.set(key, { indices: new Set<number>(), normal: new THREE.Vector3(nx, ny, nz) });
      const set = planes.get(key)!.indices;
      set.add(first); set.add(ids[i + 1]); set.add(ids[i + 2]);
    }
    const corners = [...new Set(ids)].map(read);
    const facets: Vertex[][] = [];
    for (const plane of planes.values()) {
      const points = [...plane.indices].map(read);
      const origin = new THREE.Vector3();
      for (const v of points) origin.add(v.point);
      origin.divideScalar(points.length);
      const u = points[0].point.clone().sub(origin).normalize(), v = new THREE.Vector3().crossVectors(plane.normal, u);
      const angle = (p: Vertex) => { edge.subVectors(p.point, origin); return Math.atan2(edge.dot(v), edge.dot(u)); };
      facets.push(points.sort((a, b) => angle(a) - angle(b)));
    }
    const bounds = new THREE.Box3();
    for (const vertex of corners) bounds.expandByPoint(vertex.point);
    const center = bounds.getCenter(new THREE.Vector3()), size = bounds.getSize(new THREE.Vector3());
    const seed = Math.sin(center.x * 13.47 + center.z * 8.91) * 471.2;
    const phase = seed - Math.floor(seed);
    const angle = profile.direction + (phase - .5) * 1.3;
    const dip = new THREE.Vector3(Math.cos(angle) * profile.slope, 1, Math.sin(angle) * profile.slope).normalize();
    const slip = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
    const depth = Math.min(profile.relief, size.y * .055);
    const seam = dip.dot(center) + size.y * (.06 + .16 * phase);
    const lip = seam + Math.max(.038, depth * .74);
    const crest = Math.max(...corners.map(v => dip.dot(v.point)));
    function bed(poly: Vertex[], tone: number) {
      if (poly.length < 3) return;
      const [base, upper] = split(poly, dip, seam);
      face(base, tone);
      if (upper.length < 3) return;
      const [bevel, shoulder] = split(upper, dip, lip);
      // The upper slab steps back from the lower lip and returns to the original crest.
      // The slip is horizontal and the buried portion retains its authored ground contact.
      const offset = (v: Vertex) => {
        const h = dip.dot(v.point);
        const amount = depth * Math.max(0, Math.min(1, (h - seam) / (lip - seam), (crest - h) / Math.max(.01, crest - lip)));
        return { point: v.point.clone().addScaledVector(slip, -amount), color: v.color };
      };
      face(bevel.map(offset), tone * .74);
      face(shoulder.map(offset), tone * 1.035);
    }

    const strike = angle + .9 + phase * 2.8;
    const cheek = new THREE.Vector3(Math.cos(strike), .26 + phase * .3, Math.sin(strike)).normalize();
    const extreme = Math.max(...corners.map(v => cheek.dot(v.point)));
    // Spare the topmost and bottommost points, including on stones tilted into a stream bank.
    const protectedPoints = corners.filter(v => v.point.y >= bounds.max.y - .02 || v.point.y <= bounds.min.y + .02);
    const level = Math.max(extreme - Math.min(.20, size.y * .12),
      ...protectedPoints.map(v => cheek.dot(v.point) + .002));
    const cut: Vertex[] = [];
    for (const facet of facets) {
      // A broad flake breaks off an exposed face along a diagonal. Most of the old face remains
      // intact. The shallow hollow and its lip create three distinct planes under grazing light.
      const surface = facet.length > 2 ? facet[1].point.clone().sub(facet[0].point)
        .cross(edge.subVectors(facet[2].point, facet[0].point)).normalize() : new THREE.Vector3();
      const facePolygons: [Vertex[], number][] = [];
      if (facet.length === 5 && surface.y > -.08 && (surface.dot(slip) > -.28 || surface.y > .66)) {
        const pivot = facet.reduce((best, a) => cheek.dot(a.point) > cheek.dot(best.point) ? a : best);
        const k = facet.indexOf(pivot);
        const ordered = facet.slice(k).concat(facet.slice(0, k));
        const shelf = ordered[1].point.clone().lerp(ordered[3].point, .44).lerp(ordered[2].point, .30);
        shelf.addScaledVector(surface, -Math.min(.12, size.y * .067));
        const flake = { point: shelf, color: ordered[2].color };
        facePolygons.push([[ordered[0], ordered[1], ordered[4]], 1],
          [[ordered[1], flake, ordered[4]], .98], [[flake, ordered[3], ordered[4]], .96],
          [[ordered[1], ordered[2], flake], 1.08], [[ordered[2], ordered[3], flake], 1.16]);
      } else facePolygons.push([facet, 1]);
      for (const [polygon, tone] of facePolygons) {
        if (level >= extreme) bed(polygon, tone);
        else bed(split(polygon, cheek, level, cut)[0], tone);
      }
    }
    if (cut.length) {
      const unique = new Map<string, Vertex>();
      for (const hit of cut) unique.set(hit.point.toArray().map(x => Math.round(x * 10000)).join(','), hit);
      const boundary = [...unique.values()];
      const midpoint = new THREE.Vector3();
      for (const v of boundary) midpoint.add(v.point);
      midpoint.divideScalar(boundary.length);
      const u = new THREE.Vector3(-cheek.z, 0, cheek.x).normalize(), v = new THREE.Vector3().crossVectors(cheek, u);
      const polar = (a: Vertex) => {
        edge.subVectors(a.point, midpoint);
        return Math.atan2(edge.dot(v), edge.dot(u));
      };
      boundary.sort((a, b) => polar(a) - polar(b));
      const contour = boundary.map(a => {
        edge.subVectors(a.point, midpoint);
        return new THREE.Vector2(edge.dot(u), edge.dot(v));
      });
      // A cheek can intersect a flake scar, leaving a shallow concavity in this cross-section.
      for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(contour, []))
        bed([boundary[a], boundary[b], boundary[c]], .92);
    }
    changed = true;
  }
  if (!changed) return null;
  const result = new THREE.BufferGeometry();
  result.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  result.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  result.setAttribute('color', new THREE.Uint8BufferAttribute(colors, 3, true));
  result.setIndex(indices);
  result.computeBoundingBox(); result.computeBoundingSphere();
  return result;
}
