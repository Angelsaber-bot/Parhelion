/** Honest recovery guidance: a missing graphics context is not a network/download failure. */
export function worldBootFailure(message: string): [string, string] {
  if (/WebGL|graphics context/i.test(message)) return [
    '无法启动三维画面。请开启浏览器的图形加速后重新加载。',
    'This browser cannot create a WebGL 2 graphics context. Use a browser and graphics environment with WebGL 2 support. Resetting game progress will not fix this.',
  ];
  const zhDetail = /[A-Za-z]/.test(message) ? '' : `：${message}`;
  const enDetail = /\p{Script=Han}/u.test(message) ? '' : `: ${message}`;
  return [`世界加载失败${zhDetail}。请重新加载。`, `World could not finish loading${enDetail}. Reload to retry.`];
}
