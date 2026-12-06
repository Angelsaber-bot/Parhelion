// A classic worker lets MediaPipe load its matching Emscripten glue via importScripts.
let detector;
let trackerLabel;
let association;
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') {
      const base = new URL('./gesture-model/0.10.14/', self.location.href);
      const { FilesetResolver, HandLandmarker } = await import(new URL('vision_bundle.mjs', base).href);
      const { HandAssociation } = await import('./handAssociation.mjs');
      association = new HandAssociation();
      detector = await HandLandmarker.createFromOptions(await FilesetResolver.forVisionTasks(new URL('wasm', base).href), {
        baseOptions: { modelAssetPath: new URL('hand_landmarker.task', base).href },
        runningMode: 'VIDEO', numHands: 2,
      });
      // The model labels assume a mirrored selfie. Camera frames here are unmirrored.
      trackerLabel = data.hand === 'Right' ? 'Left' : 'Right';
      self.postMessage({ type: 'ready' });
      return;
    }
    const result = detector.detectForVideo(data.frame, data.timestamp);
    const index = association.select(result.landmarks, result.handedness, trackerLabel, data.timestamp, data.frame.width / data.frame.height);
    self.postMessage({ type: 'frame', points: result.landmarks[index] ?? null, world: result.worldLandmarks[index], timestamp: data.timestamp, aspect: data.frame.width / data.frame.height });
  } catch {
    self.postMessage({ type: 'error' });
  } finally {
    data.frame?.close();
  }
};
