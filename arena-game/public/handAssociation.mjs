// Follow the acquired palm through uncertain handedness frames and detection reordering.
export class HandAssociation {
  anchor;
  lastSeen = -Infinity;
  select(hands, labels, preferred, now, aspect) {
    const candidates = hands.flatMap((points, index) => {
      if (points?.length !== 21) return [];
      const palm = [0, 5, 9, 13, 17].map(i => points[i]);
      if (palm.some(p => !p || !Number.isFinite(p.x + p.y))) return [];
      const x = palm.reduce((sum, p) => sum + p.x, 0) / palm.length;
      const y = palm.reduce((sum, p) => sum + p.y, 0) / palm.length / aspect;
      const size = Math.max(Math.hypot(points[5].x - points[17].x, (points[5].y - points[17].y) / aspect),
        Math.hypot(points[0].x - points[9].x, (points[0].y - points[9].y) / aspect));
      const label = labels[index]?.[0];
      return [{ index, x, y, size, preferred: label?.categoryName === preferred ? label.score : 0 }];
    });
    let selected;
    if (this.anchor && now - this.lastSeen <= 300) {
      const a = this.anchor;
      const scored = candidates.map(c => ({
        c, distance: Math.hypot(c.x - a.x, c.y - a.y),
      })).sort((l, r) => l.distance - r.distance);
      const best = scored[0];
      if (best && best.distance <= Math.max(.055, 1.4 * a.size) + .0003 * (now - this.lastSeen)) selected = best.c;
    } else {
      // A player presenting one hand explicitly chooses it, even with a mirrored virtual camera.
      const matching = candidates.filter(c => c.preferred >= .6);
      const pool = matching.length ? matching : candidates;
      const centerDistance = c => Math.hypot(c.x - .5, c.y - .5 / aspect);
      selected = pool.sort((a, b) => centerDistance(a) - centerDistance(b))[0];
    }
    if (!selected) return -1;
    this.anchor = selected;
    this.lastSeen = now;
    return selected.index;
  }
}

export function cameraLandmark(p, crop, width, height) {
  return { x: (crop.x + p.x * crop.width) / width, y: (crop.y + p.y * crop.height) / height,
    z: p.z * crop.width / width };
}

export function handRegion(points, crop, width, height) {
  if (points) {
    const xs = points.map(p => p.x * width), ys = points.map(p => p.y * height);
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
    const size = Math.min(width, height, Math.ceil(Math.max(144, 2 * Math.max(right - left, bottom - top))));
    const cx = (left + right) / 2, cy = (top + bottom) / 2;
    // Keep coordinates stationary between nearby frames so the landmark tracker can reuse its previous box.
    const inside = crop && left > crop.x + crop.width * .12 && right < crop.x + crop.width * .88
      && top > crop.y + crop.height * .12 && bottom < crop.y + crop.height * .88 && size > crop.width * .65;
    return inside ? crop : { x: Math.max(0, Math.min(width - size, Math.round(cx - size / 2))),
      y: Math.max(0, Math.min(height - size, Math.round(cy - size / 2))), width: size, height: size };
    }
}
