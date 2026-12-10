// Follow the acquired palm through uncertain handedness frames and detection reordering.
export class HandAssociation {
  anchor;
  lastSeen = -Infinity;
  velocity = { x: 0, y: 0 };
  lastConfirmed = -Infinity;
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
      // A confident opposite hand must never take over, even at the last right-hand position.
      if (label?.categoryName !== preferred && label?.score >= .7) return [];
      const confirmed = label?.categoryName === preferred && label.score >= .6;
      return [{ index, x, y, size, confirmed }];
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
        if (!c.confirmed && now - this.lastConfirmed > 220) continue;
        const distance = Math.hypot(c.x - a.x, c.y - a.y);
        const predicted = Math.hypot(c.x - a.x - dx, c.y - a.y - dy);
        if (Math.min(distance, predicted) > radius || distance > radius + Math.min(radius, Math.hypot(dx, dy))) continue;
        // A crop contains only one detector result. If it suddenly follows a different
        // direction without a reliable matching label, search both palms in the full image.
        if (cropped && !c.confirmed && Math.hypot(dx, dy) > .015 && predicted > Math.max(.035, .6 * a.size) &&
            (c.x - a.x) * dx + (c.y - a.y) * dy <= 0) continue;
        const score = .75 * predicted + .25 * distance + .35 * Math.abs(c.size - a.size);
        if (score < best) { selected = c; best = score; }
      }
      if (selected && elapsed > 0) {
        const blend = 1 - Math.exp(-elapsed / 35);
        this.velocity.x += blend * ((selected.x - a.x) / elapsed - this.velocity.x);
        this.velocity.y += blend * ((selected.y - a.y) / elapsed - this.velocity.y);
      }
    } else {
      const centerDistance = c => Math.hypot(c.x - .5, c.y - .5 / aspect);
      selected = candidates.filter(c => c.confirmed).sort((a, b) => centerDistance(a) - centerDistance(b))[0];
      this.velocity = { x: 0, y: 0 };
    }
    if (!selected) {
      // A dropped detection carries no contrary identity evidence. Keep only
      // the existing short confirmation window for a nearby returning palm.
      if (hands.length) this.lastConfirmed = -Infinity;
      return -1;
    }
    if (selected.confirmed) this.lastConfirmed = now;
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

// Assign ownership before updating either track. Ambiguous observations never
// become the next anchor, even when MediaPipe confidently changes a label.
export class DualHandAssociation {
  tracks = {};
  select(hands, labels, now, aspect) {
    const candidates = hands.map((points, index) => {
      if (points?.length !== 21 || !points.every(p => Number.isFinite(p.x + p.y))) return;
      const palm = [0, 5, 9, 13, 17].map(i => points[i]);
      const x = palm.reduce((sum, p) => sum + p.x, 0) / 5;
      const y = palm.reduce((sum, p) => sum + p.y, 0) / (5 * aspect);
      const size = Math.max(Math.hypot(points[5].x - points[17].x, (points[5].y - points[17].y) / aspect),
        .8 * Math.hypot(points[0].x - points[9].x, (points[0].y - points[9].y) / aspect));
      return { index, x, y, size, label: labels[index]?.[0] };
    }).filter(Boolean);
    const picks = { Left: -1, Right: -1 };
    if (candidates.length === 2) {
      const [a, b] = candidates;
      if (Math.hypot(a.x - b.x, a.y - b.y) < Math.max(.035, .65 * Math.min(a.size, b.size))) return picks;
    }
    const sides = ['Left', 'Right'];
    const prediction = (side, c) => {
      const track = this.tracks[side];
      const dt = now - (track?.time ?? -Infinity);
      if (dt > 300 || dt <= 0) return Infinity;
      const horizon = Math.min(100, dt);
      return Math.hypot(c.x - track.x - track.vx * horizon, c.y - track.y - track.vy * horizon);
    };
    if (candidates.length === 1) {
      const a = prediction('Left', candidates[0]), b = prediction('Right', candidates[0]);
      if (Math.min(a, b) < .09 && Math.abs(a - b) < .03) return picks;
    }
    for (const side of sides) {
      const track = this.tracks[side];
      const elapsed = now - (track?.time ?? -Infinity);
      if (elapsed <= 0) continue;
      const recent = elapsed <= 300;
      const options = candidates.map(c => {
        const distance = recent ? prediction(side, c) : 0;
        return { c, distance };
      }).sort((a, b) => a.distance - b.distance);
      // Resolve spatial continuity independently of handedness; conflicting
      // evidence drops the track instead of selecting the other detection.
      if (recent && options.length === 2 && options[1].distance - options[0].distance < .025) continue;
      const eligible = recent ? options.slice(0, 1) : options;
      const matches = eligible.filter(({ c, distance }) => {
        const otherDistance = prediction(side === 'Left' ? 'Right' : 'Left', c);
        if (recent ? otherDistance + .025 < distance : otherDistance < .07) return false;
        const confident = c.label?.score >= .72;
        if (confident) {
          if (c.label.categoryName !== side) return false;
        } else if (!recent || now - track.confirmed > 180) return false;
        return !recent || distance <= Math.max(.07, 1.4 * track.size) + .00035 * elapsed;
      });
      if (matches.length === 1) picks[side] = matches[0].c.index;
    }
    if (picks.Left >= 0 && picks.Left === picks.Right) return { Left: -1, Right: -1 };
    for (const side of sides) {
      const next = candidates.find(c => c.index === picks[side]);
      if (!next) continue;
      const prev = this.tracks[side], dt = now - (prev?.time ?? -Infinity);
      const moving = dt <= 300;
      this.tracks[side] = { ...next, time: now, confirmed: next.label?.score >= .72 ? now : prev.confirmed,
        vx: moving ? .7 * (next.x - prev.x) / dt + .3 * prev.vx : 0,
        vy: moving ? .7 * (next.y - prev.y) / dt + .3 * prev.vy : 0 };
    }
    return picks;
  }
}
