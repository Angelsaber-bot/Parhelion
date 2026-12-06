// A classic worker lets MediaPipe load its matching Emscripten glue via importScripts.
let detector;
let trackerLabel;
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') {
      const base = new URL('./gesture-model/0.10.14/', self.location.href);
      const { FilesetResolver, HandLandmarker } = await import(new URL('vision_bundle.mjs', base).href);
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
    const index = result.handedness.findIndex(categories =>
      categories[0]?.categoryName === trackerLabel && categories[0].score >= 0.6);
    self.postMessage({ type: 'frame', points: result.landmarks[index] ?? null, timestamp: data.timestamp, aspect: data.frame.width / data.frame.height });
  } catch {
    self.postMessage({ type: 'error' });
  } finally {
    data.frame?.close();
  }
};
