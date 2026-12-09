import { describe, expect, it } from 'vitest';
import { getMap } from '../shared/maps/arenaMap.ts';
import { navFor } from '../shared/ai/botLocomotion.ts';
import { botObserver, V5_FEATURES } from '../shared/ai/botObservation.ts';
import { SMOKE, TICK_HZ } from '../shared/content.ts';
import { Match } from '../shared/match.ts';
import { midfightSmokePractice, pairedSmokeSites } from '../scripts/arena-rl/midfight-smoke.ts';

describe('smoke during an ordinary approach', () => {
  it('blooms once after travel and reports only the camera rays crossing smoke', () => {
    const m = new Match(getMap('aster'), '1v1');
    m.addPlayer('pilot', { name:'pilot', team:'A', char:2, skins:[], bot:true, loadout:['lumen','longnight','blade'], utility:'smoke' });
    m.phase='countdown'; m.phaseT=1; m.step();
    const me=m.player('pilot')!, start=m.tick, observer=botObserver(()=>.9);
    const practice=midfightSmokePractice(m,me,'rival',1,3);
    const nodes=navFor(m).nodes;
    const origin={x:me.x,z:me.z};
    let found=false;
    for(let i=0;i<nodes.length;i+=11){
      const n=nodes[i];
      if(Math.hypot(n.x-origin.x,n.z-origin.z)<4) continue;
      Object.assign(me,{x:n.x,y:n.y,z:n.z,yaw:.4,pitch:0});
      if(pairedSmokeSites(m,me)){found=true;break;}
    }
    expect(found).toBe(true);
    expect(practice()).toBe(false);
    m.tick=start+3*TICK_HZ;
    const read=()=>{observer.tick(m,me);return observer.observe(m,me);};
    const at=V5_FEATURES.indexOf('smoke.rightDepth');
    expect(read().slice(at,at+3)).toEqual([0,0,0]);
    expect(practice()).toBe(true);
    expect(practice()).toBe(false);
    expect(m.smokes).toHaveLength(1);
    expect(m.smokes[0].life).toBe(SMOKE.life);
    m.smokes[0].life-=SMOKE.bloom;
    const seen=read().slice(at,at+3);
    expect(seen[2]).toBeGreaterThan(0);
    expect(seen[0]).toBe(0);
    me.yaw+=Math.PI;
    expect(read().slice(at,at+3)).toEqual([0,0,0]);
  });
});
