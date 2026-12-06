// Follow the acquired palm through uncertain handedness frames and detection reordering.
export class HandAssociation {
  anchor;
  lastSeen = -Infinity;
  velocity = { x: 0, y: 0 };
  label;
  select(hands, labels, preferred, now, aspect, cropped = false) {
    if (!Number.isFinite(now) || now <= this.lastSeen) return -1;
    const candidates = hands.flatMap((points, index) => {
      if (points?.length !== 21) return [];
      const palm = [0, 5, 9, 13, 17].map(i => points[i]);
      if (palm.some(p => !p || !Number.isFinite(p.x + p.y))) return [];
      const x = palm.reduce((sum, p) => sum + p.x, 0) / palm.length;
      const y = palm.reduce((sum, p) => sum + p.y, 0) / palm.length / aspect;
      const size = Math.max(Math.hypot(points[5].x - points[17].x, (points[5].y - points[17].y) / aspect),
        Math.hypot(points[0].x - points[9].x, (points[0].y - points[9].y) / aspect));
      const label = labels[index]?.[0];
      return [{ index, x, y, size, label, preferred: label?.categoryName === preferred ? label.score : 0 }];
    });
    let selected;
    const elapsed = now - this.lastSeen;
    if (this.anchor && elapsed <= 300) {
      const a = this.anchor;
      // Extrapolate briefly through a crossing. A dropped frame must not send the search far ahead.
      const horizon = Math.min(110, elapsed);
      const dx = this.velocity.x * horizon, dy = this.velocity.y * horizon;
      const radius = Math.max(.055, 1.4 * a.size) + .0003 * elapsed;
      let best = Infinity;
      for (const c of candidates) {
        const distance = Math.hypot(c.x - a.x, c.y - a.y);
        const predicted = Math.hypot(c.x - a.x - dx, c.y - a.y - dy);
        if (Math.min(distance, predicted) > radius || distance > radius + Math.min(radius, Math.hypot(dx, dy))) continue;
        // A crop contains only one detector result. If it suddenly follows a different
        // direction without a reliable matching label, search both palms in the full image.
        const matchingLabel = this.label && c.label?.score >= .8 && c.label.categoryName === this.label;
        if (cropped && !matchingLabel && Math.hypot(dx, dy) > .015 && predicted > Math.max(.035, .6 * a.size) &&
            (c.x - a.x) * dx + (c.y - a.y) * dy <= 0) continue;
        // Handedness is a tie-breaker. One incorrect detector label should not lose the only nearby palm.
        const differentHand = this.label && c.label?.score >= .8 && c.label.categoryName !== this.label;
        const score = .75 * predicted + .25 * distance + .35 * Math.abs(c.size - a.size) +
          (differentHand ? .35 * Math.max(.04, a.size) : 0);
        if (score < best) { selected = c; best = score; }
      }
      if (selected && elapsed > 0) {
        const blend = 1 - Math.exp(-elapsed / 35);
        this.velocity.x += blend * ((selected.x - a.x) / elapsed - this.velocity.x);
        this.velocity.y += blend * ((selected.y - a.y) / elapsed - this.velocity.y);
      }
    } else {
      // A player presenting one hand explicitly chooses it, even with a mirrored virtual camera.
      const matching = candidates.filter(c => c.preferred >= .6);
      const pool = matching.length ? matching : candidates;
      const centerDistance = c => Math.hypot(c.x - .5, c.y - .5 / aspect);
      selected = pool.sort((a, b) => centerDistance(a) - centerDistance(b))[0];
      this.velocity = { x: 0, y: 0 };
      this.label = undefined;
    }
    if (!selected) return -1;
    if (!this.label && selected.label?.score >= .8) this.label = selected.label.categoryName;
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
