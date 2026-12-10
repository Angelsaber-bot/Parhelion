export function mountGameCameraPreview(settings: HTMLElement, feed: HTMLElement) {
  const key = 'arena-game-camera-preview';
  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.setAttribute('role', 'switch');
  try { toggle.checked = localStorage.getItem(key) === 'on'; } catch { /* Session only. */ }
  const label = document.createElement('label');
  label.className = 'settings-check';
  label.append(toggle, ' 显示游戏内摄像头预览 / In-game camera preview');
  settings.append(label);

  const preview = document.createElement('figure');
  preview.className = 'game-camera-preview';
  const video = document.createElement('video');
  video.autoplay = video.muted = video.playsInline = true;
  const caption = document.createElement('figcaption');
  preview.append(video, caption);
  let stream: MediaStream | null = null;
  let playing = false;

  function describe() {
    const info = stream?.getVideoTracks()[0]?.getSettings();
    const width = video.videoWidth || info?.width;
    const height = video.videoHeight || info?.height;
    caption.textContent = [width && height && width + ' × ' + height,
      info?.frameRate && Number(info.frameRate.toFixed(1)) + ' FPS'].filter(Boolean).join(' · ');
  }
  video.addEventListener('resize', describe);
  function sync() {
    const next = playing && toggle.checked ? stream : null;
    if (video.srcObject === next) return;
    video.srcObject = next;
    if (next) {
      describe();
      feed.append(preview);
    } else preview.remove();
  }
  toggle.onchange = () => {
    try { localStorage.setItem(key, toggle.checked ? 'on' : 'off'); } catch { /* Session only. */ }
    sync();
  };
  return {
    setStream(next: MediaStream | null) { stream = next; sync(); },
    setPlaying(next: boolean) {
      if (playing === next) return;
      playing = next;
      sync();
    },
  };
}
