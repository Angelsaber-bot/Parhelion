export type TrackedHand = { points: { x: number; y: number; z?: number }[]; world?: { x: number; y: number; z: number }[] };
type FrameHandler = (points: TrackedHand['points'] | null, timestamp: number, aspect: number,
  world?: TrackedHand['world'], left?: TrackedHand | null, inference?: number) => void;

export async function startHandTracking(
  onFrame: FrameHandler,
  onError: (error: Error) => void,
  signal: AbortSignal,
  showPreview: (video: HTMLVideoElement) => void,
  onCaptureStarted?: (timestamp: number) => void,
  dual = false,
  camera = { deviceId: '', height: 0 },
  onTrack?: (track: MediaStreamTrack, video: HTMLVideoElement) => void,
) {
  if (!navigator.mediaDevices?.getUserMedia || typeof createImageBitmap !== 'function') {
    throw new DOMException('Camera tracking is unavailable', 'unsupported');
  }
  if (signal.aborted) return;
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { ...{ zoom: true, latency: { ideal: 0 } }, ...(camera.deviceId ? { deviceId: { exact: camera.deviceId } } : { facingMode: 'user' }),
      width: { ideal: camera.height ? camera.height * 16 / 9 : dual ? 1280 : 640 },
      height: { ideal: camera.height || (dual ? 720 : 480) }, frameRate: { ideal: 30 } },
    audio: false,
  });
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  let worker: Worker | undefined;
  let reader: ReadableStreamDefaultReader<VideoFrame> | undefined;
  const Processor = (globalThis as typeof globalThis & {
    MediaStreamTrackProcessor?: new (options: {
      track: MediaStreamTrack;
      maxBufferSize: number
    }) => { readable: ReadableStream<VideoFrame> };
  }).MediaStreamTrackProcessor;
  let timer = 0;
  let watchdog = 0;
  let closed = false;
  let previousTime = -1;
  let region: { x: number; y: number; width: number; height: number } | undefined;
  const stop = () => {
    closed = true;
    clearTimeout(timer);
    clearTimeout(watchdog);
    worker?.terminate();
    void reader?.cancel().catch(() => { });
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
    try {
      let frame: VideoFrame | ImageBitmap;
      let timestamp: number, width: number, height: number;
      if (reader) {
        const next = await reader.read();
        if (next.done) {
          if (!closed) fail(new DOMException('Camera stream ended', 'NotReadableError'));
          return;
        }
        frame = next.value;
        timestamp = performance.now();
        width = frame.displayWidth;
        height = frame.displayHeight;
      } else {
        if (video.readyState < 2 || previousTime === video.currentTime) {
          timer = window.setTimeout(capture, 16);
          return;
        }
        previousTime = video.currentTime;
        timestamp = performance.now();
        width = video.videoWidth;
        height = video.videoHeight;
        frame = await createImageBitmap(video);
      }
      if (closed) { frame.close(); return; }
      const crop = region &&
        region.x + region.width <= width &&
        region.y + region.height <= height ? region : undefined;
      worker!.postMessage({ type: 'frame', timestamp, frame, crop, width, height }, [frame]);
      onCaptureStarted?.(timestamp);
      watchdog = window.setTimeout(modelError, 10000);
    } catch { modelError(); }
  };
  try {
    stream.getVideoTracks()[0]?.addEventListener('ended',
      () => fail(new DOMException('Camera disconnected', 'NotReadableError')),
      { once: true });
    if (Processor) {
      try { reader = new Processor({ track: stream.getVideoTracks()[0], maxBufferSize: 1 }).readable.getReader(); }
      catch { /* Older browsers use the video-element capture path. */ }
    }
    showPreview(video);
    video.srcObject = stream;
    await video.play();
    if (closed) return;
    onTrack?.(stream.getVideoTracks()[0], video);
    worker = new Worker(new URL('./handTracking.worker.js', document.baseURI));
    worker.onerror = modelError;
    worker.onmessageerror = modelError;
    worker.onmessage = ({ data }) => {
      if (closed) return;
      clearTimeout(watchdog);
      if (data.type === 'error') { modelError(); return; }
      if (data.type === 'frame') {
        // A lost or ambiguous crop should immediately search the full image for both hands.
        region = dual ? undefined : data.region;
        onFrame(data.points, data.timestamp, data.aspect, data.world, data.left, data.inference);
      }
      timer = window.setTimeout(capture, 0);
    };
    watchdog = window.setTimeout(modelError, 60000);
    worker.postMessage({ type: 'init', dual });
  } catch (error) {
    if (!closed) { stop(); throw error; }
  }
}
