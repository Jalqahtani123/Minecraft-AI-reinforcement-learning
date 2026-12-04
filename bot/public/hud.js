/* Rocket-League-style HUD overlay (served by bot/hud.js, data over ws://<host>/hud). */
(function () {
  'use strict';
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  const root = el('div', 'hud-root');
  const top = el('div', 'hud-top');

  function makeSide(cls) {
    const side = el('div', `hud-side ${cls}`);
    const head = el('div', 'hud-name');
    const name = el('span', '', cls === 'red' ? 'Red' : 'Blue');
    const hpText = el('span', '', '');
    head.append(name, hpText);
    const hp = el('div', 'hud-bar hud-hp');
    const hpFill = el('i');
    hp.append(hpFill);
    const cd = el('div', 'hud-bar hud-cd');
    const cdFill = el('i');
    cd.append(cdFill);
    const tag = el('div', 'hud-tag', '');
    side.append(head, hp, cd, tag);
    return { side, name, hpText, hp, hpFill, cd, cdFill, tag };
  }

  const red = makeSide('red');
  const blue = makeSide('blue');
  const center = el('div', 'hud-center');
  const elo = el('div', 'hud-elo', 'Elo --');
  const sub1 = el('div', 'hud-sub', '');
  const sub2 = el('div', 'hud-sub', '');
  center.append(elo, sub1, sub2);
  top.append(red.side, center, blue.side);
  const arenas = el('div', 'hud-arenas');
  root.append(top, arenas);
  document.body.appendChild(root);

  let builtCount = -1;
  function buildButtons(n, active) {
    if (n !== builtCount) {
      builtCount = n;
      arenas.textContent = '';
      for (let i = 1; i <= n; i++) {
        const b = el('button', '', String(i));
        b.dataset.arena = String(i);
        b.onclick = () => fetch('/api/watch?arena=' + i).catch(() => {});
        arenas.appendChild(b);
      }
    }
    for (const b of arenas.children) b.classList.toggle('active', Number(b.dataset.arena) === active);
    arenas.style.display = n > 0 ? 'flex' : 'none';
  }

  function setSide(s, data) {
    if (!data) {
      s.name.textContent = '-';
      s.hpText.textContent = '';
      s.hpFill.style.width = '0%';
      s.cdFill.style.width = '0%';
      s.tag.textContent = '';
      return;
    }
    s.name.textContent = data.name;
    if (data.hp === null || data.hp === undefined) {
      s.hpText.textContent = '';
      s.hpFill.style.width = '100%';
    } else {
      s.hpText.textContent = data.hp.toFixed(1) + ' HP';
      s.hpFill.style.width = Math.max(0, Math.min(100, (data.hp / 20) * 100)) + '%';
    }
    s.hp.classList.toggle('low', data.hp !== null && data.hp < 8);
    s.cdFill.style.width = Math.round((data.cd || 0) * 100) + '%';
    s.cd.classList.toggle('ready', (data.cd || 0) >= 1);
    const bits = [];
    if (data.weapon) bits.push(data.weapon.toUpperCase());
    if (data.blocking) bits.push('SHIELD UP');
    s.tag.textContent = bits.join(' · ');
  }

  function flash(f) {
    const d = el('div', 'hud-flash ' + (f.delta >= 0 ? 'pos' : 'neg'));
    d.textContent = (f.delta >= 0 ? '+' : '') + f.delta.toFixed(1) + ' ' + f.label;
    d.style.left = f.side === 'red' ? 'calc(50% - 300px)' : 'calc(50% + 150px)';
    root.appendChild(d);
    setTimeout(() => d.remove(), 1500);
  }

  function render(s) {
    setSide(red, s.red);
    setSide(blue, s.blue);
    elo.textContent = 'Elo ' + (s.elo === null || s.elo === undefined ? '--' : Math.round(s.elo));
    sub1.textContent = s.mode === 'play' ? 'Skill ' + s.skill + '/10' : s.stage ? s.stage.replace(/_/g, ' ') : s.mode;
    sub2.textContent =
      s.mode === 'play' ? 'real match' : 'Arena ' + s.arena + '/' + s.arenas +
      (s.win_rate !== null && s.win_rate !== undefined ? ' · win ' + Math.round(s.win_rate * 100) + '%' : '');
    buildButtons(s.mode === 'play' ? 0 : s.arenas, s.arena);
    (s.flashes || []).forEach(flash);
  }

  let wasClosed = false;
  function connect() {
    const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/hud');
    ws.onopen = () => {
      if (wasClosed) location.reload(); // the viewer restarted (arena switch): reload the 3D scene too
    };
    ws.onmessage = (m) => {
      try {
        render(JSON.parse(m.data));
      } catch (_) {
        /* ignore malformed frame */
      }
    };
    ws.onclose = () => {
      wasClosed = true;
      setTimeout(connect, 1000);
    };
    ws.onerror = () => ws.close();
  }
  connect();
})();
