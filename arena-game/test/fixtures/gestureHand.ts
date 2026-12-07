// Camera-space right-hand landmarks. Adjacent fingers have different lengths and knuckle heights.
export function gestureHand(pose: 'spread' | 'joined' | 'fist' | 'two', x = .5, y = .5, aspect = 4 / 3) {
  const point = (dx: number, dy: number) => ({ x: x + dx, y: y + dy * aspect });
  const points = [point(0, .055), point(-.025, .026), point(-.053, .01), point(-.072, -.005), point(-.088, -.02)];
  const spread = pose === 'spread';
  for (const [i, baseX] of [-.05, -.017, .017, .05].entries()) {
    const baseY = [-.016, -.022, -.017, -.001][i];
    const length = [.084, .095, .083, .067][i];
    const tipX = spread ? [-.114, -.035, .04, .11][i] : [-.034, -.011, .012, .034][i];
    const extended = pose !== 'fist' && (pose !== 'two' || i < 2);
    for (const [j, fraction] of [0, .42, .73, 1].entries()) {
      const rise = extended ? length * fraction : [0, .031, .024, .006][j];
      points.push(point(baseX + (tipX - baseX) * fraction, baseY - rise));
    }
  }
  return points;
}
