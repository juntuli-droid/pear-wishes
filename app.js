'use strict';
const $ = id => document.getElementById(id);
const state = { wishes: [], db: null, persistent: true, recorder: null, stream: null, audio: null, audioUrl: null, readUrl: null, interval: null, recordingStarted: 0, recordingSeconds: 0, requesting: false, stopping: false, submitting: false, requestToken: 0, preview: false };
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const MAX_RECORD_SECONDS = 45;
let toastTimeout;
function toast(message) {
  $('toast').textContent = message;
  $('toast').classList.add('visible');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => $('toast').classList.remove('visible'), 4000);
}
function status(message, error = false) {
  $('record-status').textContent = message;
  $('record-status').classList.toggle('error', error);
}
function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('IndexedDB unavailable'));
    const request = indexedDB.open('pear-memory-jar', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('wishes', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Database blocked'));
  });
}
function loadWishes(db) {
  return new Promise((resolve, reject) => {
    const request = db.transaction('wishes').objectStore('wishes').getAll();
    request.onsuccess = () => resolve(request.result.sort((a, b) => a.createdAt - b.createdAt));
    request.onerror = () => reject(request.error);
  });
}
function saveWish(wish) {
  if (!state.persistent) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const transaction = state.db.transaction('wishes', 'readwrite');
    transaction.objectStore('wishes').put(wish);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('Save aborted'));
  });
}
function updateCounts() {
  $('wish-count').replaceChildren(document.createTextNode('已收下 '));
  const count = document.createElement('strong'); count.textContent = state.wishes.length;
  $('wish-count').append(count, document.createTextNode(' 个愿望'));
  $('wish-number').textContent = `第 ${state.wishes.length + 1} 个愿望`;
  $('collection-button').hidden = !state.wishes.length;
  $('links-divider').hidden = !state.wishes.length;
  updateJarHint();
}
function updateJarHint() {
  $('jar-hint').textContent = state.preview ? '满瓶效果预览 · 愿每份心意都有回响' : '新年，从一颗梨开始。';
}
function setPreview(enabled) {
  state.preview = enabled;
  $('empty-jar').hidden = enabled;
  $('full-jar').hidden = !enabled;
  $('pears').hidden = enabled;
  $('preview-button').textContent = enabled ? '回到我的玻璃罐' : '看看装满的样子';
  $('preview-button').setAttribute('aria-pressed', String(enabled));
  updateJarHint();
}
function showDialog(dialog) {
  dialog.showModal();
  document.body.style.overflow = 'hidden';
  dialog.scrollTop = 0;
}
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  });
  dialog.addEventListener('close', () => { if (!document.querySelector('dialog[open]')) document.body.style.overflow = ''; });
}
$('preview-button').addEventListener('click', () => setPreview(!state.preview));
$('open-wish').addEventListener('click', () => {
  $('wish-number').textContent = `第 ${state.wishes.length + 1} 个愿望`;
  showDialog($('wish-dialog'));
  // Focusing the close control prevents a mobile keyboard from covering the form on open.
  $('wish-dialog').querySelector('[data-close]').focus({ preventScroll: true });
});
$('wish-message').addEventListener('input', () => { $('character-count').textContent = `${$('wish-message').value.length} / 500`; });
function recordingControls() {
  const recording = state.recorder?.state === 'recording';
  $('start-record').disabled = recording || state.requesting || state.stopping || state.submitting;
  $('stop-record').disabled = !recording;
  $('submit-wish').disabled = recording || state.requesting || state.stopping || state.submitting;
  $('start-record').classList.toggle('recording', Boolean(recording));
  $('record-button-label').textContent = state.requesting ? '等待麦克风' : recording ? '正在录音' : state.audio ? '重新录音' : '开始录音';
}
function setTimer(seconds) {
  state.recordingSeconds = Math.min(MAX_RECORD_SECONDS, seconds);
  $('record-timer').textContent = `00:${String(Math.floor(state.recordingSeconds)).padStart(2, '0')} / 00:45`;
  $('record-progress').style.width = `${state.recordingSeconds / MAX_RECORD_SECONDS * 100}%`;
  $('record-progress').parentElement.setAttribute('aria-valuenow', String(Math.floor(state.recordingSeconds)));
}
function stopTracks() {
  state.stream?.getTracks().forEach(track => track.stop());
  state.stream = null;
}
function releaseDraftAudio() {
  $('record-preview').pause();
  $('record-preview').removeAttribute('src');
  $('record-preview').hidden = true;
  if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
  state.audioUrl = null;
  state.audio = null;
}
function stopRecording() {
  clearInterval(state.interval);
  state.interval = null;
  if (state.recorder?.state === 'recording') {
    state.stopping = true;
    state.recorder.stop();
    status('正在整理你的声音…');
  }
  stopTracks();
  recordingControls();
}
async function startRecording() {
  if (state.requesting || state.stopping || state.recorder?.state === 'recording') return;
  if (!window.isSecureContext) {
    status('录音需要 HTTPS 或 localhost。手机通过普通局域网地址访问时，可以先用文字许愿。', true);
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    status('当前浏览器不支持录音，你仍然可以用文字许愿。建议使用新版 Safari 或 Chrome。', true);
    return;
  }
  const token = ++state.requestToken;
  state.requesting = true;
  recordingControls();
  status('请允许使用麦克风，让梨子听见你的声音。');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (token !== state.requestToken || !$('wish-dialog').open) { stream.getTracks().forEach(track => track.stop()); return; }
    state.stream = stream;
    const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks = [];
    recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
    recorder.addEventListener('stop', () => {
      clearInterval(state.interval);
      state.interval = null;
      stopTracks();
      state.stopping = false;
      const blob = new Blob(chunks, { type: recorder.mimeType || chunks[0]?.type || 'audio/webm' });
      if (blob.size) {
        state.audio = blob;
        state.audioUrl = URL.createObjectURL(blob);
        $('record-preview').src = state.audioUrl;
        $('record-preview').hidden = false;
        status('你的心愿，已顺梨抵达。');
      } else status('这次没有录到声音，请重新录音，或直接用文字许愿。', true);
      state.recorder = null;
      recordingControls();
    });
    recorder.addEventListener('error', () => { status('录音中断，请重新尝试，或用文字许愿。', true); stopRecording(); });
    stream.getAudioTracks().forEach(track => track.addEventListener('ended', stopRecording));
    releaseDraftAudio();
    state.recorder = recorder;
    recorder.start(250);
    state.recordingStarted = performance.now();
    setTimer(0);
    status('正在录音，最长 45 秒。说完后，点「停止录音」。');
    state.interval = setInterval(() => {
      const seconds = (performance.now() - state.recordingStarted) / 1000;
      setTimer(seconds);
      if (seconds >= MAX_RECORD_SECONDS) stopRecording();
    }, 150);
  } catch (error) {
    if (token !== state.requestToken) return;
    stopTracks();
    const messages = {
      NotAllowedError: '没有获得麦克风权限。可以在浏览器设置中允许麦克风，或直接用文字许愿。',
      NotFoundError: '没有找到麦克风，你仍然可以用文字许愿。',
      NotReadableError: '麦克风正被其他应用占用，请稍后重试，或用文字许愿。'
    };
    status(messages[error.name] || '暂时无法录音，请重试，或直接用文字许愿。', true);
  } finally {
    if (token === state.requestToken) { state.requesting = false; recordingControls(); }
  }
}
$('start-record').addEventListener('click', startRecording);
$('stop-record').addEventListener('click', stopRecording);
$('wish-dialog').addEventListener('close', () => {
  ++state.requestToken;
  state.requesting = false;
  stopRecording();
  $('record-preview').pause();
});
$('wish-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (state.submitting || state.requesting || state.stopping || state.recorder?.state === 'recording') return;
  const message = $('wish-message').value.trim();
  if (!message && !state.audio) { status('先写下一个愿望，或者录下一段声音吧。', true); $('wish-message').focus(); return; }
  const wish = {
    id: globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    name: $('wish-name').value.trim() || '一位想念你的人',
    message,
    audio: state.audio,
    duration: state.recordingSeconds,
    createdAt: Date.now(),
    variant: Math.floor(Math.random() * 21)
  };
  state.submitting = true;
  recordingControls();
  $('submit-wish').textContent = '正在收藏…';
  try {
    await saveWish(wish);
    state.wishes.push(wish);
    updateCounts();
    setPreview(false);
    $('wish-dialog').close();
    $('wish-form').reset();
    $('character-count').textContent = '0 / 500';
    releaseDraftAudio();
    setTimer(0);
    status('可以先写下愿望，或录一段最长 45 秒的悄悄话。');
    $('jar-stage').scrollIntoView({ behavior: reducedMotion ? 'instant' : 'smooth', block: 'center' });
    setTimeout(() => { addPear(wish, true); scatterPetals(); }, reducedMotion ? 0 : 350);
    toast(state.persistent ? '你的心愿，已顺梨抵达。' : '心意已放进瓶中；当前仅在本次打开期间保留。');
  } catch {
    status('愿望暂时没有保存成功，可能是设备空间不足。文字和录音仍在，可以稍后重试。', true);
  } finally {
    state.submitting = false;
    $('submit-wish').textContent = '确认愿望';
    recordingControls();
  }
});
function readWish(wish) {
  $('read-name').textContent = wish.name;
  $('read-message').textContent = wish.message || '这个愿望，藏在声音里。';
  $('read-date').textContent = new Date(wish.createdAt).toLocaleDateString('zh-CN', { year:'numeric', month:'long', day:'numeric' });
  $('read-date').dateTime = new Date(wish.createdAt).toISOString();
  const player = $('wish-audio');
  player.pause();
  if (state.readUrl) URL.revokeObjectURL(state.readUrl);
  state.readUrl = null;
  player.removeAttribute('src');
  player.hidden = !wish.audio;
  if (wish.audio) { state.readUrl = URL.createObjectURL(wish.audio); player.src = state.readUrl; }
  showDialog($('read-dialog'));
}
$('read-dialog').addEventListener('close', () => {
  $('wish-audio').pause();
  $('wish-audio').removeAttribute('src');
  if (state.readUrl) URL.revokeObjectURL(state.readUrl);
  state.readUrl = null;
});
$('collection-button').addEventListener('click', () => {
  const list = $('collection-list');
  list.replaceChildren();
  for (const wish of [...state.wishes].reverse()) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'collection-item';
    const symbol = document.createElement('span'); symbol.className = 'collection-symbol'; symbol.textContent = '❧'; symbol.setAttribute('aria-hidden', 'true');
    const copy = document.createElement('span'); copy.className = 'collection-copy';
    const name = document.createElement('strong'); name.textContent = wish.name;
    const message = document.createElement('small'); message.textContent = wish.message || '一个藏在声音里的愿望';
    copy.append(name, message); button.append(symbol, copy);
    button.addEventListener('click', () => { $('collection-dialog').close(); readWish(wish); });
    list.append(button);
  }
  showDialog($('collection-dialog'));
});
// Physics uses the illustration's own 560 × 770 coordinates, so resizing does not move the pile.
const bodies = [];
let frame = 0, lastTime = 0, activeUntil = 0;
const cells = [
  [48,25],[193,25],[330,25],[468,25],[596,25],[738,25],[880,25],
  [48,213],[202,213],[341,213],[466,213],[588,213],[745,213],[883,213],
  [45,401],[190,401],[333,401],[463,401],[580,401],[730,401],[875,401]
];
function paintBody(body) {
  body.el.style.left = `${body.x / 560 * 100}%`;
  body.el.style.top = `${body.y / 770 * 100}%`;
  body.el.style.setProperty('--rotation', `${body.angle}deg`);
}
function addPear(wish, falling = false) {
  // Keep the jar legible; every older wish remains available in the collection.
  if (bodies.length >= 54) { bodies.shift().el.remove(); }
  const index = bodies.length;
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'pear';
  button.setAttribute('aria-label', `打开${wish.name}的愿望`);
  button.title = `${wish.name}的愿望`;
  const [x, y] = cells[wish.variant % cells.length];
  button.style.backgroundSize = `${1080 / 150 * 100}% ${1554 / 180 * 100}%`;
  button.style.backgroundPosition = `${x / (1080 - 150) * 100}% ${y / (1554 - 180) * 100}%`;
  button.addEventListener('click', () => readWish(wish));
  $('pears').append(button);
  const body = { el:button, x: falling && !reducedMotion ? 275 + Math.random() * 24 : 116 + (index % 6) * 61, y: falling && !reducedMotion ? 145 : 658 - Math.floor(index / 6) * 55, vx:falling ? (Math.random() - .5) * 90 : 0, vy:0, angle:(Math.random() - .5) * 65, spin:(Math.random() - .5) * 45, radius:28 };
  bodies.push(body); paintBody(body);
  if (falling && !reducedMotion) { activeUntil = performance.now() + 7000; if (!frame) { lastTime = performance.now(); frame = requestAnimationFrame(simulate); } }
}
function simulate(now) {
  const dt = Math.min((now - lastTime) / 1000, .032) / 3;
  lastTime = now;
  for (let step = 0; step < 3; step++) {
    for (const b of bodies) {
      b.vy += 1150 * dt;
      b.x += b.vx * dt; b.y += b.vy * dt;
      b.angle += b.spin * dt;
      if (b.x < 99) { b.x = 99; b.vx = Math.abs(b.vx) * .35; }
      if (b.x > 455) { b.x = 455; b.vx = -Math.abs(b.vx) * .35; }
      if (b.y > 661) { b.y = 661; b.vy = -Math.abs(b.vy) * .23; b.vx *= .86; b.spin *= .75; }
      b.vx *= .996;
    }
    for (let pass = 0; pass < 3; pass++) for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) {
      const a = bodies[i], b = bodies[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const distance = Math.hypot(dx, dy) || .01;
      const minDistance = a.radius + b.radius;
      if (distance >= minDistance) continue;
      const nx = dx / distance, ny = dy / distance;
      const overlap = (minDistance - distance) / 2;
      a.x -= nx * overlap; a.y -= ny * overlap;
      b.x += nx * overlap; b.y += ny * overlap;
      const relativeSpeed = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
      if (relativeSpeed < 0) {
        const impulse = -.57 * relativeSpeed;
        a.vx -= impulse * nx; a.vy -= impulse * ny;
        b.vx += impulse * nx; b.vy += impulse * ny;
        a.spin *= .85; b.spin *= .85;
      }
      a.vx *= .97; b.vx *= .97;
    }
  }
  for (const b of bodies) { b.x = Math.max(99,Math.min(455,b.x)); b.y = Math.min(661,b.y); paintBody(b); }
  frame = now < activeUntil ? requestAnimationFrame(simulate) : 0;
}
function scatterPetals() {
  if (reducedMotion) return;
  for (let i = 0; i < 14; i++) {
    const petal = document.createElement('span'); petal.className = 'petal';
    petal.style.setProperty('--left', `${15 + Math.random() * 70}%`);
    petal.style.setProperty('--drift', `${(Math.random() - .5) * 140}px`);
    petal.style.setProperty('--duration', `${2.7 + Math.random() * 1.3}s`);
    petal.style.setProperty('--delay', `${Math.random() * .5}s`);
    $('petals').append(petal); petal.addEventListener('animationend', () => petal.remove(), {once:true});
  }
}
window.addEventListener('pagehide', () => { ++state.requestToken; stopRecording(); });
async function init() {
  $('open-wish').disabled = true;
  try { state.db = await openDatabase(); state.wishes = await loadWishes(state.db); }
  catch { state.persistent = false; $('storage-note').hidden = false; $('storage-note').textContent = '当前浏览器无法保存，愿望仅在本次打开期间保留。'; }
  state.wishes.slice(-54).forEach(wish => addPear(wish));
  updateCounts();
  $('open-wish').disabled = false;
}
init();

// Keep the same localhost origin and IndexedDB when the preview server is offline.
if ('serviceWorker' in navigator && window.location?.hostname === 'localhost') {
  navigator.serviceWorker.register('./offline.js').catch(error => {
    console.warn('离线预览暂不可用', error);
  });
}
