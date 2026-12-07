if (!document.getElementById('parhelion-home-nav')) {
  const nav = document.createElement('nav');
  nav.id = 'parhelion-home-nav';
  const home = document.createElement('a');
  home.href = '/';
  observePageLanguage(en => {
    home.textContent = en ? '← Home' : '← 返回首页';
    nav.setAttribute('aria-label', en ? 'Game navigation' : '游戏导航');
  });
  nav.append(home);
  document.body.append(nav);

  const update = () => { nav.hidden = Boolean(document.pointerLockElement); };
  document.addEventListener('pointerlockchange', update);
  window.addEventListener('pageshow', update);
  nav.addEventListener('click', event => event.stopPropagation());
  nav.addEventListener('pointerdown', event => event.stopPropagation());
  update();
}

export function observePageLanguage(render) {
  const refresh = () => render(document.documentElement.lang === 'en');
  refresh();
  new MutationObserver(refresh).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
}
