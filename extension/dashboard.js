// Local mod: the activity dashboard page. A live card for a record whose tab is
// still open (active while DSH is operating, idle otherwise), the history list,
// and a session view: running records are live-only (LIVE frames while active,
// last frame while idle); finished records are a slideshow replay.
(() => {
  const $ = id => document.getElementById(id);
  let index = [];
  let task = null;
  let cursor = 0;
  let total = 1;
  let playing = false;
  let speed = 1;
  let raf = 0;
  let lastTick = 0;
  let livePort = null;
  let liveImg = null;
  let liveTaskId = null;

  const clock = ms => {
    const s = Math.max(0, Math.floor(ms / 1000));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };
  const hostOf = url => {
    try {
      const u = new URL(url);
      return u.host + (u.pathname && u.pathname !== '/' ? u.pathname : '');
    } catch { return String(url || ''); }
  };
  const ago = ts => {
    const d = Date.now() - ts;
    if (d < 60000) return '刚刚';
    if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
    if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
    const t = new Date(ts);
    return (t.getMonth() + 1) + '-' + t.getDate() + ' ' + String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0');
  };
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  // ---- live frame port from the service worker ----
  function connectLive() {
    try {
      livePort = chrome.runtime.connect({ name: 'dsh-dashboard' });
      livePort.onMessage.addListener(onPortMessage);
      livePort.onDisconnect.addListener(() => {
        livePort = null; liveImg = null;
        setTimeout(connectLive, 1200);
      });
    } catch { setTimeout(connectLive, 2000); }
  }
  function onPortMessage(message) {
    if (!message || message.type !== 'live-frame') return;
    liveImg = message.img;
    liveTaskId = message.taskId;
    if (task && task.id === message.taskId && !$('detail-view').hidden) renderFrame();
    if (!$('list-view').hidden) updateLiveThumb(message.taskId, message.img);
  }
  function updateLiveThumb(taskId, img) {
    for (const card of document.querySelectorAll('.live-card')) {
      if (card.dataset.id !== taskId) continue;
      const box = card.querySelector('.live-thumb');
      if (!box) continue;
      let target = box.querySelector('img');
      if (!target) { box.replaceChildren(); target = document.createElement('img'); target.alt = ''; box.append(target); }
      target.src = img;
    }
  }

  function tickElapsed() {
    const now = Date.now();
    for (const n of document.querySelectorAll('.elapsed[data-start]')) {
      const start = Number(n.dataset.start) || now;
      n.textContent = (n.dataset.prefix || '已进行 ') + clock(Math.max(0, now - start)) + (n.dataset.suffix || '');
    }
    if (task && task.running && $('d-duration')) {
      $('d-duration').textContent = (task.active ? '进行中 · 已用 ' : '空闲 · 已用 ') + clock(now - task.startedAt);
    }
  }
  setInterval(tickElapsed, 500);

  async function loadIndex() {
    const got = await chrome.storage.local.get('wcuTaskIndex');
    index = Array.isArray(got.wcuTaskIndex) ? got.wcuTaskIndex : [];
    renderLive();
    renderList();
  }

  function elapsedSpan(item, prefixForActive, suffixForIdle) {
    const sp = el('span', 'elapsed');
    if (item.active) {
      sp.dataset.start = String(item.startedAt || Date.now());
      sp.dataset.prefix = prefixForActive || '已进行 ';
    } else {
      sp.dataset.start = String(item.lastActiveAt || item.startedAt || Date.now());
      sp.dataset.prefix = '上次操作 ';
      sp.dataset.suffix = suffixForIdle || ' 前';
    }
    return sp;
  }

  function watchTab(tabId) {
    if (typeof tabId !== 'number') return;
    chrome.tabs.update(tabId, { active: true }).then(() => chrome.tabs.get(tabId)).then(tab => chrome.windows.update(tab.windowId, { focused: true })).catch(() => { });
  }
  function doStop() {
    chrome.runtime.sendMessage({ type: 'stop' }).catch(() => { });
  }

  async function renderLive() {
    const running = index.filter(item => item.running);
    $('live-view').hidden = running.length === 0 || !$('detail-view').hidden;
    const box = $('live-cards');
    box.replaceChildren();
    if (!running.length) return;
    const actives = running.filter(i => i.active).length;
    $('live-count').textContent = running.length > 1 ? running.length + ' 个任务' : (actives ? '' : '（空闲）');
    const keys = running.map(item => 'wcuTask:' + item.id);
    const got = await chrome.storage.local.get(keys);
    for (const item of running) {
      const t = got['wcuTask:' + item.id];
      const steps = Array.isArray(t?.steps) ? t.steps : [];
      const lastStep = steps[steps.length - 1];
      const active = Boolean(item.active);
      const card = el('div', 'live-card');
      card.dataset.id = item.id;
      const thumb = el('div', 'live-thumb');
      const cover = (active && liveTaskId === item.id && liveImg) ? liveImg : item.cover;
      if (cover) {
        const img = document.createElement('img');
        img.src = cover;
        img.alt = '';
        thumb.append(img);
      } else {
        thumb.append(el('span', 'none', '无截图'));
      }
      const info = el('div', 'live-info');
      const head = el('div', 'live-status');
      if (active) head.append(el('i', 'pulse'), document.createTextNode('正在操作'));
      else head.append(el('i', 'idle-dot'), document.createTextNode('空闲 · 5 分钟无操作自动收尾'));
      info.append(head);
      info.append(el('div', 'title', item.title || hostOf(item.url) || '(未命名)'));
      info.append(el('div', 'step', (lastStep
        ? (active ? '第 ' + steps.length + ' 步 · ' : '停留在「') + (lastStep.label || '') + (active ? '' : '」')
        : '准备中…')));
      const foot = el('div', 'live-foot');
      foot.append(elapsedSpan(item));
      const watch = el('button', '', 'Watch');
      watch.title = '切到这个网页看实时操作';
      watch.addEventListener('click', e => { e.stopPropagation(); watchTab(item.tabId); });
      foot.append(watch);
      const stopBtn = el('button', '', '停止');
      stopBtn.title = '停止 DSH 当前操作';
      stopBtn.addEventListener('click', e => { e.stopPropagation(); doStop(); });
      foot.append(stopBtn);
      info.append(foot);
      card.append(thumb, info);
      card.addEventListener('click', () => { void openTask(item.id); });
      box.append(card);
    }
    tickElapsed();
  }

  function renderList() {
    const cards = $('cards');
    cards.replaceChildren();
    $('empty').hidden = index.length > 0;
    $('recent-title').hidden = index.length === 0;
    for (const item of index) {
      const card = el('div', 'card');
      const thumb = el('div', 'thumb');
      if (item.cover) {
        const img = document.createElement('img');
        img.src = item.cover;
        img.alt = '';
        thumb.append(img);
      } else {
        thumb.append(el('span', 'none', '无截图'));
      }
      const info = el('div', 'info');
      info.append(el('div', 'title', item.title || hostOf(item.url) || '(未命名)'));
      info.append(el('div', 'host', hostOf(item.url) || ''));
      const foot = el('div', 'foot');
      if (item.running) {
        const run = el('span', 'run');
        if (item.active) run.append(el('i', 'pulse'), document.createTextNode('进行中'));
        else { run.classList.add('idle'); run.append(el('i', 'idle-dot'), document.createTextNode('空闲')); }
        foot.append(run);
        foot.append(elapsedSpan(item, '已用 '));
      } else {
        foot.append(el('span', '', ago(item.startedAt)));
        foot.append(el('span', '', item.count + ' 步'));
      }
      info.append(foot);
      card.append(thumb, info);
      card.addEventListener('click', () => { void openTask(item.id); });
      cards.append(card);
    }
    tickElapsed();
  }

  function updateDetailButtons() {
    if (!task) return;
    $('watch-btn').hidden = !(typeof task.tabId === 'number');
    $('stop-btn').hidden = !task.running;
    for (const id of ['play', 'progress', 'speeds']) $(id).hidden = Boolean(task.running);
  }

  function fillDetail(steps) {
    const t = task;
    $('d-title').textContent = t.title || hostOf(t.url) || '(未命名)';
    $('d-url').textContent = t.url || '';
    const t0 = new Date(t.startedAt);
    $('d-time').textContent = (t0.getMonth() + 1) + '-' + t0.getDate() + ' ' + String(t0.getHours()).padStart(2, '0') + ':' + String(t0.getMinutes()).padStart(2, '0');
    $('d-duration').textContent = t.running
      ? ((t.active ? '进行中 · 已用 ' : '空闲 · 已用 ') + clock(Date.now() - t.startedAt))
      : '用时 ' + clock(t.duration);
    $('d-count').textContent = steps.length + ' 步';
    total = Math.max(1, steps.length ? steps[steps.length - 1].t : 1);
    const slider = $('progress');
    slider.max = String(total);
    const list = $('steps');
    const scrollTop = list.scrollTop;
    list.replaceChildren();
    steps.forEach((step, i) => {
      const li = el('li');
      li.dataset.idx = String(i);
      li.append(el('span', 'st', clock(step.t)));
      li.append(el('span', 'lb', step.label || ''));
      li.addEventListener('click', () => {
        if (task && task.running) return;
        stop();
        cursor = step.t;
        renderFrame();
      });
      list.append(li);
    });
    list.scrollTop = scrollTop;
    updateDetailButtons();
  }

  async function openTask(id) {
    const key = 'wcuTask:' + id;
    const got = await chrome.storage.local.get(key);
    const t = got[key];
    if (!t) return;
    task = t;
    stop();
    $('live-view').hidden = true;
    $('list-view').hidden = true;
    $('detail-view').hidden = false;
    const steps = task.steps || [];
    fillDetail(steps);
    cursor = task.running ? total : 0;
    $('progress').value = String(cursor);
    renderFrame();
  }

  async function refreshCurrent() {
    if (!task) return;
    const key = 'wcuTask:' + task.id;
    const got = await chrome.storage.local.get(key);
    const t = got[key];
    if (!t) return;
    const wasRunning = Boolean(task.running);
    task = t;
    const steps = task.steps || [];
    fillDetail(steps);
    if (task.running) cursor = total;
    else if (wasRunning && !task.running) cursor = 0; // just finished: switch to replay from the start
    cursor = Math.min(cursor, total);
    renderFrame();
  }

  function frameIndex() {
    const steps = task?.steps || [];
    let idx = 0;
    for (let i = 0; i < steps.length; i++) if (steps[i].t <= cursor) idx = i;
    return idx;
  }

  function renderFrame() {
    if (!task) return;
    const steps = task.steps || [];
    const frame = $('frame');
    if (task.running) {
      // Live view only: no replay here until the record has finished.
      let img = null;
      if (task.active && liveImg && liveTaskId === task.id) img = liveImg;
      if (!img) for (let i = steps.length - 1; i >= 0; i--) if (steps[i].img) { img = steps[i].img; break; }
      if (!img) img = task.cover || null;
      if (img) { frame.src = img; frame.style.visibility = 'visible'; $('frame-empty').hidden = true; }
      else { frame.removeAttribute('src'); frame.style.visibility = 'hidden'; $('frame-empty').hidden = false; }
      $('clock').textContent = task.active ? '● LIVE' : '空闲 · 等待操作继续';
      const lastIdx = String(Math.max(0, steps.length - 1));
      for (const li of $('steps').children) li.classList.toggle('active', li.dataset.idx === lastIdx);
      return;
    }
    const idx = frameIndex();
    let img = steps[idx]?.img || null;
    if (!img) for (let i = idx; i >= 0; i--) if (steps[i].img) { img = steps[i].img; break; }
    if (!img) for (let i = idx + 1; i < steps.length; i++) if (steps[i].img) { img = steps[i].img; break; }
    if (img) { frame.src = img; frame.style.visibility = 'visible'; $('frame-empty').hidden = true; }
    else { frame.removeAttribute('src'); frame.style.visibility = 'hidden'; $('frame-empty').hidden = false; }
    $('progress').value = String(cursor);
    $('clock').textContent = clock(cursor) + ' / ' + clock(total);
    for (const li of $('steps').children) li.classList.toggle('active', li.dataset.idx === String(idx));
  }

  function tick(now) {
    if (!playing) return;
    const dt = Math.min(200, now - lastTick);
    lastTick = now;
    cursor = Math.min(total, cursor + dt * speed);
    renderFrame();
    if (cursor >= total) { stop(); return; }
    raf = requestAnimationFrame(tick);
  }

  function play() {
    if (!task || task.running) return;
    if (cursor >= total) cursor = 0;
    playing = true;
    $('play').textContent = '⏸';
    lastTick = performance.now();
    raf = requestAnimationFrame(tick);
  }
  function stop() {
    playing = false;
    cancelAnimationFrame(raf);
    $('play').textContent = '▶';
  }

  $('play').addEventListener('click', () => { if (playing) stop(); else play(); });
  $('progress').addEventListener('input', e => { if (task && task.running) return; cursor = Number(e.target.value); renderFrame(); });
  $('watch-btn').addEventListener('click', () => { watchTab(task && task.tabId); });
  $('stop-btn').addEventListener('click', () => { doStop(); });
  $('back').addEventListener('click', () => {
    stop();
    task = null;
    $('detail-view').hidden = true;
    $('list-view').hidden = false;
    cursor = 0;
    void loadIndex();
  });
  $('refresh').addEventListener('click', () => { if (task) { void refreshCurrent(); } else void loadIndex(); });
  $('speeds').addEventListener('click', e => {
    const btn = e.target.closest('button[data-speed]');
    if (!btn) return;
    speed = Number(btn.dataset.speed) || 1;
    for (const b of $('speeds').children) b.classList.toggle('on', b === btn);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.wcuTaskIndex) void loadIndex();
    if (task && changes['wcuTask:' + task.id]) void refreshCurrent();
  });
  connectLive();
  void loadIndex();
})();
