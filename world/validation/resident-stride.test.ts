import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {createSettlementNpcs} from '../src/settlements/npcs';
import {residentWalkRig} from '../src/settlements/residentWalk';

test('walking residents plant alternate boot soles, clear the ground on return and settle at the navigation anchor', () => {
  const cast = createSettlementNpcs([{id:'walker',role:['园丁','Gardener'],lines:[],region:'alpha',position:[6,4,-3]}]);
  const actor = cast.group.children[0], rig = residentWalkRig(actor), pos = new THREE.Vector3();
  const yaw = .74;
  actor.rotation.y = yaw;
  for (const [side, startPhase] of [[-1,0],[1,Math.PI]]) {
    const leg = actor.getObjectByName('ResidentWalkingLeg_'+side) as THREE.SkinnedMesh;
    const toe = Array.from({length:leg.geometry.attributes.position.count},(_,i)=>i)
      .find(i=>leg.geometry.attributes.position.getY(i)<.002 && leg.geometry.attributes.position.getZ(i)>.18)!;
    const contact = new THREE.Vector3();
    for(let step=0;step<16;step++) {
      const phase = startPhase+Math.PI*step/16;
      const walked = phase/5;
      actor.position.set(6+walked*Math.sin(yaw),4,-3+walked*Math.cos(yaw));
      rig.update(phase,true,.25);
      actor.updateMatrixWorld(true);
      leg.localToWorld(leg.getVertexPosition(toe,pos));
      if(step===0) contact.copy(pos);
      assert.ok(pos.distanceTo(contact)<.002,'planted toe holds its world position on a patrol stride');
    }
  }
  actor.position.set(6,4,-3);
  for (const [phase, expectedPlanted] of [[Math.PI*.5,-1],[Math.PI*1.5,1]]) {
    rig.update(phase,true,.25);
    assert.deepEqual(actor.position.toArray(),[6,4.25,-3]);
    actor.updateMatrixWorld(true);
    for (const side of [-1,1]) {
      const mesh = actor.getObjectByName('ResidentWalkingLeg_'+side) as THREE.SkinnedMesh;
      let lowest = Infinity, highest = -Infinity;
      for (let i=0;i<mesh.geometry.attributes.position.count;i++) {
        if(mesh.geometry.attributes.position.getY(i)>.002)continue;
        const world = mesh.localToWorld(mesh.getVertexPosition(i,pos));
        lowest = Math.min(lowest,world.y); highest = Math.max(highest,world.y);
      }
      if(side === expectedPlanted) {
        assert.ok(Math.abs(lowest-4.25)<.003);
        assert.ok(highest-lowest<.001,'the tread sits flat');
      } else {
        assert.ok(lowest>4.25+.08,'whole boot clears the surface');
        assert.ok(actor.getObjectByName('ResidentKnee_'+side)!.rotation.x>.8);
      }
    }
  }
  rig.update(1,false,.25);
  assert.equal(actor.getObjectByName('ResidentTorso')!.position.y,1.04);
  for(const side of [-1,1]) for(const joint of ['Hip','Knee','Ankle']) {
    assert.equal(actor.getObjectByName('Resident'+joint+'_'+side)!.rotation.x,0);
  }
  cast.dispose();
});
