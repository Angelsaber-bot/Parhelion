export type PreloadStage = 'map' | 'heroes' | 'equipment' | 'ready' | 'failed';

/** The lobby and Start await the same assets. Only one shader warm-up may use the renderer at a time. */
export class LobbyPreload {
  private selected?: { key: string; ready: Promise<void> };
  private heroes?: Promise<void>;
  private rendererIdle = Promise.resolve();
  compiling = false;
  stage: PreloadStage = 'map';

  constructor(private loadHeroes: () => Promise<void>, private onChange: () => void) { }

  prepare(key: string, loadMap: () => Promise<void>, warmEquipment: () => Promise<void>): Promise<void> {
    if (this.selected?.key === key) return this.selected.ready;
    const task = { key, ready: Promise.resolve() };
    this.selected = task;
    this.setStage('map');
    const mapReady = loadMap().then(() => {
      if (this.selected === task) this.setStage('heroes');
    });
    this.heroes ??= this.loadHeroes().catch(error => {
      this.heroes = undefined;
      throw error;
    });
    task.ready = Promise.all([mapReady, this.heroes]).then(() => {
      const warmup = this.rendererIdle.then(async () => {
        if (this.selected !== task) return;
        this.setStage('equipment');
        this.compiling = true;
        try { await warmEquipment(); }
        finally { this.compiling = false; }
        if (this.selected === task) this.setStage('ready');
      });
      this.rendererIdle = warmup.catch(() => { });
      return warmup;
    }).catch(error => {
      if (this.selected === task) {
        this.selected = undefined;
        this.setStage('failed');
      }
      throw error;
    });
    return task.ready;
  }

  invalidate() { this.selected = undefined; }

  private setStage(stage: PreloadStage) {
    this.stage = stage;
    this.onChange();
  }
}
