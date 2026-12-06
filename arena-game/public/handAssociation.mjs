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
