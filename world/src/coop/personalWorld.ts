import { COMPANIONS, type CompanionId } from '../companions/contracts';
import { WORLD_PROGRESS_KEY, type ProgressStorage } from '../core/progress';
import { WORLD_REGION_IDS, type WorldRegionId } from '../core/regionIdentity';
import type { Marker } from '../core/types';

export const WORLD_RETURN_KEY = 'parhelion.world.visit-return.v1';
type Point = [number, number, number];

/** Only the local personal runtime can produce this record. It is never sent over the relay. */
export interface PersonalWorldAnchor {
  version: 1;
  world: string;
  layoutVersion: number;
  region: WorldRegionId;
  pos: Point;
  velocity: Point;
  yaw: number;
  pitch: number;
  facing: number;
  ground: boolean;
  swimming: boolean;
  gliding: boolean;
  flying: boolean;
  camera: { thirdPerson: boolean; distance: number; pos: Point; rotation: [number, number, number, number] };
  spawn: Marker;
  character: { chosen: CompanionId; active: boolean };
  health: number;
  ammo: number;
  progress: { slot: typeof WORLD_PROGRESS_KEY; done: string[]; found: string[]; camp?: WorldRegionId };
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const vector = (v: unknown, size = 3): boolean => Array.isArray(v) && v.length === size && v.every(finite);
const point = (v: unknown) => vector(v) && (v as number[]).every(n => Math.abs(n) < 10000);
const flags = (v: unknown): v is string[] => Array.isArray(v) && v.every(s => typeof s === 'string');
const region = (v: unknown) => WORLD_REGION_IDS.includes(v as WorldRegionId);

/** A tab-local recovery journal. Quest storage has its own conflict detection and is never rolled back. */
export class PersonalWorldJournal {
  constructor(private readonly storage?: ProgressStorage) {}
  record(value: PersonalWorldAnchor): boolean {
    try {
      if (!this.storage) return false;
      this.storage.setItem(WORLD_RETURN_KEY, JSON.stringify(value)); return true;
    } catch { return false; }
  }
  read(world: { id: string; version: number }, done: ReadonlySet<string>, found: ReadonlySet<string>): PersonalWorldAnchor | null {
    try {
      const raw = this.storage?.getItem(WORLD_RETURN_KEY);
      if (!raw || raw.length > 1024 * 1024) return null;
      const v = JSON.parse(raw);
      if (v?.version !== 1 || v.world !== world.id || v.layoutVersion !== world.version || !region(v.region) ||
        !point(v.pos) || !point(v.velocity) || ![v.yaw,v.pitch,v.facing,v.health,v.ammo,v.camera?.distance].every(finite) ||
        ![v.ground,v.swimming,v.gliding,v.flying,v.camera?.thirdPerson,v.character?.active].every(b => typeof b === 'boolean') ||
        !point(v.camera.pos) || !vector(v.camera.rotation, 4) || !point(v.spawn?.p) ||
        typeof v.spawn.id !== 'string' || typeof v.spawn.label !== 'string' ||
        !COMPANIONS.some(c => c.id === v.character?.chosen) || v.progress?.slot !== WORLD_PROGRESS_KEY ||
        !flags(v.progress.done) || !flags(v.progress.found) ||
        !v.progress.done.every((id: string) => done.has(id)) || !v.progress.found.every((id: string) => found.has(id))) return null;
      return v;
    } catch { return null; }
  }
  clear() { try { this.storage?.removeItem?.(WORLD_RETURN_KEY); } catch { /* storage unavailable */ } }
}
