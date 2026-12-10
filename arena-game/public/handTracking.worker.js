// A classic worker lets MediaPipe load its matching Emscripten glue via importScripts.
let detector;
let association, dual;
let handCount = 2;
let patch, patchContext;
let cameraLandmark, handRegion;
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') {
      const base = new URL('./gesture-model/0.10.14/', self.location.href);
      const { FilesetResolver, HandLandmarker } = await import(new URL('vision_bundle.mjs', base).href);
      const geometry = await import('./handAssociation.mjs');
      ({ cameraLandmark, handRegion } = geometry);
      dual = data.dual === true;
      association = dual ? new geometry.DualHandAssociation() : new geometry.HandAssociation();
      detector = await HandLandmarker.createFromOptions(await FilesetResolver.forVisionTasks(new URL('wasm', base).href), {
        baseOptions: { modelAssetPath: new URL('hand_landmarker.task', base).href },
        runningMode: 'VIDEO', numHands: 2,
      });
      self.postMessage({ type: 'ready' });
      return;
    }
    // Search the full image for both hands, then spend inference on the selected palm.
    const { width, height } = data;
    const crop = dual ? undefined : data.crop;
    const wanted = crop ? 1 : 2;
    if (handCount !== wanted) {
      await detector.setOptions({ numHands: wanted });
      handCount = wanted;
    }
    let input = data.frame;
    if (crop) {
      if (!patch) {
        patch = new OffscreenCanvas(256, 256);
        patchContext = patch.getContext('2d', {alpha: false});
      }
      patchContext.drawImage(input, crop.x, crop.y, crop.width, crop.height, 0, 0, patch.width, patch.height);
      input = patch;
    }
    const started = performance.now();
    const result = detector.detectForVideo(input, data.timestamp);
    const inference = performance.now()-started;
    const hands = crop ? result.landmarks.map(hand => hand.map(p => cameraLandmark(p, crop, width, height))) : result.landmarks;
    // Hand Landmarker Tasks labels the physical right hand Right on raw camera frames. Only the preview is mirrored.
    if (dual) {
      const { Left, Right } = association.select(hands, result.handedness, data.timestamp, width / height);
      self.postMessage({ type: 'frame', inference, points: hands[Right] ?? null, world: result.worldLandmarks[Right],
        left: Left >= 0 ? { points: hands[Left], world: result.worldLandmarks[Left] } : null,
        timestamp: data.timestamp, aspect: width / height });
      return;
    }
    const index = association.select(hands, result.handedness, 'Right', data.timestamp, width / height, !!crop);
    const points = hands[index] ?? null;
    const region = handRegion(points, crop, width, height);
    self.postMessage({ type: 'frame', points, world: result.worldLandmarks[index], timestamp: data.timestamp, aspect: width / height, region });
  } catch {
    self.postMessage({ type: 'error' });
  } finally {
    data.frame?.close();
  }
};
