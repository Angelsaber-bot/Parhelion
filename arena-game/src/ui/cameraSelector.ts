export function mountCameraSelector(restart: () => void) {
  const box = document.createElement('div');
  function field<T extends HTMLElement>(caption: string, control: T) {
    const label = document.createElement('label');
    label.append(caption + ' ', control);
    box.append(label, ' ');
    return label;
  }
  const camera = document.createElement('select');
  field('摄像头 / Camera', camera);
  const quality = document.createElement('select');
  field('分辨率 / Resolution', quality);
  for (const [label, value] of [['自动 / Auto', 'auto'], ['720p','720'], ['1080p','1080']]) {
    quality.add(new Option(label, value));
  }
  const zoom = document.createElement('input');
  zoom.type = 'range';
  const zoomLabel = field('硬件变焦 / Hardware zoom', zoom);
  zoomLabel.hidden = true;
  const info = document.createElement('output');
  box.append(info);
  let selected = '';
  try {
    selected = localStorage.getItem('arena-camera-device') || '';
    quality.value = localStorage.getItem('arena-camera-resolution') || 'auto';
  } catch { /* Storage may be unavailable. */ }
  if (!quality.value) quality.value = 'auto';
  let generation = 0;
  async function refresh() {
    const request = ++generation;
    const devices = await navigator.mediaDevices?.enumerateDevices?.().catch(() => []);
    if (request !== generation) return;
    camera.replaceChildren(new Option('系统默认 / System default', ''));
    for (const d of devices || []) {
      if (d.kind === 'videoinput' && d.deviceId) camera.add(new Option(d.label || '摄像头 / Camera ' + camera.length, d.deviceId));
    }
    if (selected && !Array.from(camera.options).some(o => o.value === selected)) {
      camera.add(new Option('已保存的摄像头 / Saved camera', selected));
    }
    camera.value = selected;
  }
  void refresh();
  navigator.mediaDevices?.addEventListener?.('devicechange', refresh);
  camera.onchange = quality.onchange = () => {
    selected = camera.value;
    try {
      localStorage.setItem('arena-camera-device', selected);
      localStorage.setItem('arena-camera-resolution', quality.value);
    } catch { /* Session selection still applies. */ }
    restart();
  };
  return {
    box,
    get options() { return { deviceId: selected, height: Number(quality.value) || 0 }; },
    attach(track: MediaStreamTrack, video: HTMLVideoElement) {
      const settings = track.getSettings();
      const width = video.videoWidth || settings.width, height = video.videoHeight || settings.height;
      info.textContent = (width && height ? width + ' × ' + height : '—') + ' · ' + (settings.frameRate?.toFixed(1) ?? '—') + ' FPS';
      const caps = track.getCapabilities?.() as { zoom?: { min: number; max: number; step?: number } } | undefined;
      if (caps?.zoom && caps.zoom.max > caps.zoom.min) {
        const { min, max, step } = caps.zoom;
        zoom.min = String(min); zoom.max = String(max); zoom.step = String(step || 'any');
        const readZoom = () => String((track.getSettings() as {zoom?: number}).zoom ?? min);
        zoom.value = readZoom();
        zoomLabel.hidden = false;
        zoom.onchange = async () => {
          try { await track.applyConstraints({ advanced: [{zoom: zoom.valueAsNumber} as MediaTrackConstraintSet] }); }
          catch { /* Some drivers reject zoom while reconnecting. */ }
          if (track.readyState === 'live') zoom.value = readZoom();
        };
      }
      void refresh();
      return settings.deviceId || selected || track.label;
    },
    clear() { info.textContent = ''; zoom.onchange = null; zoomLabel.hidden = true; },
  };
}
