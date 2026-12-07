import { observePageLanguage } from './home-nav.js';

// The unified server hosts Colyseus on this same origin. The original Arena
// client still works standalone; only this injected navigation layer supplies
// its local endpoint. An explicit ?server= remains an intentional override.
if (!new URLSearchParams(location.search).has('server')) {
  const useLocalServer = () => {
    const input = document.getElementById('server');
    if (input instanceof HTMLInputElement) input.value = location.origin.replace(/^http/, 'ws');
  };
  useLocalServer();
  // All module dependencies and the lobby's stored settings finish before load.
  if (document.readyState !== 'complete') window.addEventListener('load', useLocalServer, { once: true });
}

{
// Preserve the original matchmaker while making its bot-fill limitation clear.
const explainLocalPlay = () => {
  const input = document.getElementById('server');
  if (input?.parentElement && !document.getElementById('parhelion-online-note')) {
    const note = document.createElement('small');
    note.id = 'parhelion-online-note';
    observePageLanguage(en => {
      note.textContent = en ? 'Turn off bot fill to leave seats for friends.' : '与好友同房时，请关闭人机补位。';
    });
    input.parentElement.append(note);
  }
};
explainLocalPlay();
if (document.readyState !== 'complete') window.addEventListener('load', explainLocalPlay, { once: true });
}
