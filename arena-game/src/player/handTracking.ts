type FrameHandler = (points: {x: number; y: number}[] | null, timestamp: number, aspect: number, world?: {x: number; y: number; z: number}[]) => void;

export async function startHandTracking(
  onFrame: FrameHandler, onError: (error: Error) => void, signal: AbortSignal, hand: 'Left' | 'Right', showPreview: (video: HTMLVideoElement) => void,
) {
  if (!navigator.mediaDevices?.getUserMedia || typeof createImageBitmap !== 'function') {
    throw new DOMException('Camera tracking is unavailable', 'unsupported');
  }
  if (signal.aborted) return;
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24 } }, audio: false,
  });
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  let worker: Worker | undefined;
  let timer = 0;
  let watchdog = 0;
  let closed = false;
  let previousTime = -1;
  let region: {x: number; y: number; width: number; height: number} | undefined;
  let missed = 0;
  const stop = () => {
    closed = true;
    clearTimeout(timer);
    clearTimeout(watchdog);
    worker?.terminate();
    stream.getTracks().forEach(track => track.stop());
    video.pause();
    video.srcObject = null;
    video.remove();
    signal.removeEventListener('abort', stop);
  };
  if (signal.aborted) { stop(); return; }
  signal.addEventListener('abort', stop, { once: true });
  const fail = (error: Error) => {
    if (closed) return;
    stop();
    onError(error);
  };
  const modelError = () => fail(new DOMException('Hand tracking failed', 'model'));
  const capture = async () => {
    if (closed) return;
    if (video.readyState < 2 || previousTime === video.currentTime) {
      timer = window.setTimeout(capture, 16);
      return;
    }
    previousTime = video.currentTime;
    const timestamp = performance.now();
    try {
      const width = video.videoWidth, height = video.videoHeight;
      const crop = region && region.x + region.width <= width && region.y + region.height <= height ? region : undefined;
      const frame = crop ? await createImageBitmap(video, crop.x, crop.y, crop.width, crop.height) : await createImageBitmap(video);
      if (closed) { frame.close(); return; }
      worker!.postMessage({ type: 'frame', timestamp, frame, crop, width, height }, [frame]);
      watchdog = window.setTimeout(modelError, 10000);
    } catch { modelError(); }
  };
  try {
    stream.getVideoTracks()[0]?.addEventListener('ended', () => fail(new DOMException('Camera disconnected', 'NotReadableError')), { once: true });
    showPreview(video);
    video.srcObject = stream;
    await video.play();
    if (closed) return;
    worker = new Worker(new URL('./handTracking.worker.js', document.baseURI));
    worker.onerror = modelError;
    worker.onmessageerror = modelError;
    worker.onmessage = ({ data }) => {
      if (closed) return;
      clearTimeout(watchdog);
      if (data.type === 'error') { modelError(); return; }
      if (data.type === 'frame') {
        if (data.region) { region = data.region; missed = 0; }
        else if (++missed >= 2) region = undefined;
        onFrame(data.points, data.timestamp, data.aspect, data.world);
      }
      timer = window.setTimeout(capture, 0);
    };
    watchdog = window.setTimeout(modelError, 60000);
    worker.postMessage({ type: 'init', hand });
  } catch (error) {
    if (!closed) { stop(); throw error; }
  }
}
