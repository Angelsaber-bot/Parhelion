// Camera-space right-hand landmarks. Adjacent fingers have different lengths and knuckle heights.
export function gestureHand(pose: 'spread' | 'joined' | 'fist' | 'sideThumb' | 'thumbUp' | 'victory' | 'indexUp' | 'two', x = .5, y = .5, aspect = 4 / 3) {
  const point = (dx: number, dy: number) => ({ x: x + dx, y: y + dy * aspect });
  const points = [point(0, .055), point(-.025, .026), point(-.053, .01), point(-.072, -.005), point(-.088, -.02)];
  if (pose === 'fist') points.splice(2, 3, point(-.052, .026), point(-.04, .012), point(-.014, .003));
  if (pose === 'thumbUp') points.splice(2, 3, point(-.053, .01), point(-.055, -.037), point(-.056, -.085));
  const spread = pose === 'spread';
  for (const [i, baseX] of [-.05, -.017, .017, .05].entries()) {
    const baseY = [-.016, -.022, -.017, -.001][i];
    const length = [.084, .095, .083, .067][i];
    const tipX = (spread || (pose === 'victory' && i < 2)) ? [-.114, -.035, .04, .11][i] : [-.034, -.011, .012, .034][i];
    const extended = pose === 'spread' || pose === 'joined' || (pose === 'indexUp' && i === 0) || ((pose === 'two' || pose === 'victory') && i < 2);
    for (const [j, fraction] of [0, .42, .73, 1].entries()) {
      const rise = extended ? length * fraction : [0, .031, .024, .006][j];
      points.push(point(baseX + (tipX - baseX) * fraction, baseY - rise));
    }
  }
  return points;
}
