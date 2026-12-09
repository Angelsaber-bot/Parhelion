// Search credit is calculated after the simulated match. Only the actor's own
// observed movement and subsequent sightings are used, never a hidden rival pose.
import { HUMAN_FEATURES, wrapAngle } from '../shared/combat/humanCombat.ts';
import type { MapData } from '../shared/physics/map.ts';

interface Decision { obs: number[]; axes: number[]; reset: boolean; reward: number }
const scene = HUMAN_FEATURES.length;

// The pose at index j + 1 is the first observation after action j.
function creditProgress(steps: Decision[], bounds: MapData['bounds'], start: number, end: number, reward: number, direction: 'route' | 'forward' | 'backward' | 'travel') {
  const scaleX = (bounds.max[0] - bounds.min[0]) / 2, scaleZ = (bounds.max[2] - bounds.min[2]) / 2;
  const routeX = (steps[end].obs[scene] - steps[start].obs[scene]) * scaleX;
  const routeZ = (steps[end].obs[scene + 2] - steps[start].obs[scene + 2]) * scaleZ;
  let total = 0;
  const gains: number[] = [];
  for (let j = start; j < end; j++) {
    const before = steps[j].obs, after = steps[j + 1].obs;
    const dx = (after[scene] - before[scene]) * scaleX, dz = (after[scene + 2] - before[scene + 2]) * scaleZ;
    const forward = -dx * after[scene + 3] - dz * after[scene + 4];
    let progress = dx * routeX + dz * routeZ;
    if (direction === 'travel') progress = Math.hypot(dx, dz);
    if (direction === 'forward') progress = forward;
    if (direction === 'backward') progress = Math.tanh(steps[j].axes[3]) < -.3 ? -forward : 0;
    const gain = Math.max(0, progress);
    gains.push(gain);
    total += gain;
  }
  if (total > 0) for (const [offset, gain] of gains.entries()) steps[start + offset].reward += reward * gain / total;
  return total > 0;
}

// A stalled search can end with a useful escape. Prefer blocked forward
// requests, then low-motion decisions. A continuously moving loop is scored
// over its whole window because no individual step was stationary.
function penalizeStall(steps: Decision[], bounds: MapData['bounds'], start: number, end: number, secondsPerDecision: number) {
  const blocked: number[] = [];
  const lowMotion: number[] = [];
  for (let j = start; j < end; j++) {
    const before = steps[j].obs, after = steps[j + 1].obs;
    const dx = (after[scene] - before[scene]) * (bounds.max[0] - bounds.min[0]) / 2;
    const dz = (after[scene + 2] - before[scene + 2]) * (bounds.max[2] - bounds.min[2]) / 2;
    if (Math.hypot(dx, dz) >= .5 * secondsPerDecision) continue;
    lowMotion.push(j);
    if (Math.tanh(steps[j].axes[3]) > .3) blocked.push(j);
  }
  const responsible = blocked.length ? blocked : lowMotion;
  if (responsible.length) {
    for (const j of responsible) steps[j].reward -= .015 / responsible.length;
  } else {
    for (let j = start; j < end; j++) steps[j].reward -= .015 / (end - start);
  }
}

function stayedUnseen(steps: Decision[], end: number, horizon: number) {
  if (end + horizon >= steps.length) return false;
  for (let j = end + 1; j <= end + horizon; j++) {
    if (steps[j].reset || steps[j].obs[0] > 0) return false;
  }
  return true;
}

export function scoreSearchProgress(steps: Decision[], bounds: MapData['bounds'], period: number, tickRate: number) {
  const horizon = Math.max(2, Math.round(3 * tickRate / period));
  let unseenSteps = 0, unseenStartX = 0, unseenStartZ = 0, searchReach = 0;
  const scanSteps = Math.max(1, Math.round(tickRate / period));
  let scanTurn = 0, scanEndX = 0, scanEndZ = 0, postScanRange = 0, peakIndex = 0;
  let count = 0, turn = 0, range = 0, startX = 0, startZ = 0, heading = 0;
  let minimumYaw = 0, maximumYaw = 0, previousSearchStalled = false;
  let forwardAttempts = 0, forwardMeters = 0, lastX = 0, lastZ = 0;
  let recovery: { x: number; z: number; start: number; newGround: boolean; timedOut: boolean } | undefined;
  let recovered = 0, stayedBlocked = 0, clearRetreatWindows = 0;
  let discoveries = 0, positiveCredits = 0, negativeCredits = 0, newCells = 0;
  const visited = new Set<string>();
  // A respawn starts a new segment but revisiting the same ground is still a revisit.
  const unsuccessful = new Map<string, number>();
  let route: string[] = [];
  for (let i = 0; i < steps.length; i++) {
    const { obs, reset } = steps[i];
    if (reset) { count = unseenSteps = 0; previousSearchStalled = false; }
    const x = obs[scene] * (bounds.max[0] - bounds.min[0]) * .5;
    const z = obs[scene + 2] * (bounds.max[2] - bounds.min[2]) * .5;
    const yaw = Math.atan2(obs[scene + 3], obs[scene + 4]);
    const cell = Math.floor(x / 4) + ',' + Math.floor(z / 4);
    if (reset) recovery = undefined;
    if (recovery) {
      // A scan or wall press is one event even if it lasts several windows.
      // The first sighting can coincide with the step that clears an obstacle.
      recovery.newGround ||= !visited.has(cell);
      if (Math.hypot(x - recovery.x, z - recovery.z) >= 2) {
        if (!recovery.timedOut) {
          recovered++;
          if (recovery.newGround && positiveCredits < 12) {
            // Assign the bounded recovery reward to actions which actually moved
            // the player toward the exit, including a useful sideways step.
            const credits = Math.min(2, 12 - positiveCredits);
            creditProgress(steps, bounds, recovery.start, i, .01 * credits, 'route');
            positiveCredits += credits;
          }
        }
        recovery = undefined;
      } else if (obs[0] > 0) {
        recovery = undefined;
      } else if (i - recovery.start >= horizon && !recovery.timedOut) {
        recovery.timedOut = true;
        stayedBlocked++;
        if (negativeCredits < 8) {
          penalizeStall(steps, bounds, recovery.start, i, period / tickRate);
          negativeCredits++;
        }
      }
    }
    if (obs[0] > 0) {
      // A new approach that actually revealed a rival is more useful than distance alone.
      if (unseenSteps >= 2 && discoveries < 3 && Math.max(searchReach, Math.hypot(x - unseenStartX, z - unseenStartZ)) >= 2) {
        // Reserve sighting credit even when the approach used the entire movement budget.
        steps[i - 1].reward += .02;
        discoveries++;
      }
      count = unseenSteps = 0; previousSearchStalled = false; visited.add(cell); continue;
    }
    // The sighting belongs to the full search, even when it falls at the
    // beginning of the next three-second movement measurement.
    if (!unseenSteps) { unseenStartX = x; unseenStartZ = z; searchReach = 0; }
    unseenSteps++;
    searchReach = Math.max(searchReach, Math.hypot(x - unseenStartX, z - unseenStartZ));
    if (!count) {
      scanTurn = postScanRange = 0;
      forwardAttempts = forwardMeters = 0;
      startX = x; startZ = z;
      turn = minimumYaw = maximumYaw = range = newCells = 0;
      route = [];
    } else {
      // Only past actions could have produced the displacement observed now.
      if (Math.tanh(steps[i - 1].axes[3]) > .3) forwardAttempts++;
      forwardMeters -= (x - lastX) * Math.sin(yaw) + (z - lastZ) * Math.cos(yaw);
      const deltaYaw = wrapAngle(yaw - heading);
      if (count <= scanSteps) scanTurn += Math.abs(deltaYaw);
      if (count === scanSteps) { scanEndX = x; scanEndZ = z; }
      if (count > scanSteps) {
        const displacement = Math.hypot(x - scanEndX, z - scanEndZ);
        if (displacement > postScanRange) { postScanRange = displacement; peakIndex = i; }
      }
      turn += deltaYaw;
      minimumYaw = Math.min(minimumYaw, turn);
      maximumYaw = Math.max(maximumYaw, turn);
    }
    lastX = x; lastZ = z; heading = yaw;
    range = Math.max(range, Math.hypot(x - startX, z - startZ));
    if (!visited.has(cell)) newCells++;
    if (route.at(-1) !== cell) route.push(cell);
    if (++count >= horizon) {
      const scanned = maximumYaw - minimumYaw > Math.PI * .65;
      const pushing = forwardAttempts >= .75 * (horizon - 1);
      if (!recovery && range < 1.5 && (scanned || pushing)) recovery = { x, z, start: i, newGround: false, timedOut: false };
      // Credit and debit remain small compared with a frag or the match outcome.
      if (newCells >= 2 && Math.hypot(x - startX, z - startZ) >= 4) {
        // The same ground can be covered backing away from the camera. Reward
        // additional forward progress only on a genuinely new, displaced route.
        const start = i + 1 - count;
        // Crossing new cells while backing down an empty, unobstructed lane
        // spends the exploration budget without looking into the new cells.
        // Use the views preceding those actions. Near walls, smoke or a recent
        // sighting, retreat can be the useful way out.
        const clearRetreat = forwardMeters <= -4 && steps.slice(start, i).every(({ obs: view }) =>
          view[scene + 6] >= 0 && view[scene + 7] >= .25 && view[scene + 8] >= 0 && view[scene + 9] === 0);
        if (clearRetreat) {
          clearRetreatWindows++;
          // Wait for a full follow-up window: backing up can open a sightline.
          const unsuccessful = stayedUnseen(steps, i, horizon);
          const clearAndUnhurt = steps.slice(start, i + 1).every(({ obs: view }) =>
            view[5] >= steps[start].obs[5] && view[scene + 6] >= .125 && view[scene + 8] >= .125);
          if (unsuccessful && clearAndUnhurt && negativeCredits < 8) {
            const debited = creditProgress(steps, bounds, start, i, -.01, 'backward');
            if (debited) negativeCredits++;
          }
        } else if (positiveCredits < 12) {
          creditProgress(steps, bounds, start, i, .01, 'route');
          positiveCredits++;
        }
        if (forwardMeters >= 4 && positiveCredits < 12) {
          creditProgress(steps, bounds, start, i, .01, 'forward');
          positiveCredits++;
        }
      } else if (negativeCredits < 8 && (
        (range < 2.5 && (scanned || previousSearchStalled)) ||
        (range < 1.5 && pushing)
      )) {
        penalizeStall(steps, bounds, i + 1 - count, i, period / tickRate);
        negativeCredits++;
      } else if (negativeCredits < 8 && horizon > scanSteps + 1 && scanTurn >= Math.PI / 4 &&
        Math.hypot(x - scanEndX, z - scanEndZ) < 1.5 && stayedUnseen(steps, i, horizon)) {
        // A useful turn can precede a motionless search. Debit only the
        // subsequent actions, after allowing another window for a sighting.
        const afterScan = i + 1 - count + scanSteps;
        if (postScanRange < 1.5) {
          penalizeStall(steps, bounds, afterScan, i, period / tickRate);
          negativeCredits++;
        } else if (steps.slice(afterScan, i + 1).every(step => step.obs[5] >= steps[afterScan].obs[5])) {
          // The excursion ended back at the scan point. Debit the return leg,
          // preserving the initial advance and retreats after taking damage.
          if (creditProgress(steps, bounds, peakIndex, i, -.015, 'route')) negativeCredits++;
        }
      }
      if (route.length >= 3 && stayedUnseen(steps, i, horizon)) {
        const path = route.join('/');
        const attempts = unsuccessful.get(path) ?? 0;
        unsuccessful.set(path, attempts + 1);
        if (attempts >= 2 && negativeCredits < 8) {
          creditProgress(steps, bounds, i + 1 - count, i, -.01, 'travel');
          negativeCredits++;
        }
      }
      previousSearchStalled = range < 1.5;
      count = 0;
    }
    visited.add(cell);
  }
  return { recovered, stayedBlocked, clearRetreatWindows };
}
