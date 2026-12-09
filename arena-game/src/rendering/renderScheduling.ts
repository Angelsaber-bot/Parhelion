/** Skip world draws while another screen covers the canvas. The session can keep ticking. */
export function worldRenderVisible(doc: Pick<Document, 'visibilityState' | 'getElementById'>) {
  if (doc.visibilityState === 'hidden') return false;
  if ((doc.getElementById('armory-dialog') as HTMLDialogElement | null)?.open ||
    (doc.getElementById('arena-settings') as HTMLDialogElement | null)?.open) return false;

  const pause = doc.getElementById('pause');
  if (pause?.classList.contains('inviting') && !pause.classList.contains('hidden') && !pause.hidden) return false;

  const lobby = doc.getElementById('lobby');
  if (lobby && !lobby.hidden && !lobby.classList.contains('hidden') &&
    doc.getElementById('multiplayer-lobby')?.hidden === false) return false;
  return true;
}
export class FrameGate {
  private last = -Infinity;
  constructor(private fps: number) { }
  allow(now: number) { if (now - this.last < 1000 / this.fps - .1) return false; this.last = now; return true; }
}
