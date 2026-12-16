import { placeClips, sliceClip, timelineCutRanges, visibleRanges } from './timeline.mjs';

const $ = id => document.getElementById(id);
let video = $('video');
let standby = video.cloneNode();
standby.removeAttribute('id');
standby.style.opacity = '0';
video.after(standby);
const players = [video, standby];
const backgroundMusic = $('backgroundMusic');
const picture = $('picture');
let project, crop, markIn, markOut, cursor = 0, cuttingCrop = false;
const timelines = new Map();
let mainKey;
let menuFrame = null;
let proposals = [], cuts = [], history = [], localBusy = false, clientMessage = '';
let clips = [], placed = [], durationFrames = 0, activeClip, clipboard = [], skipped = [];
let subtitleCues = [];
let queuedEdits = [];
let lastReviewInstruction = '';
let serverProgress = null;
let auth = {}, authSignature = '', loadingModels = false, modelsFor = null, retryModelsAfter = 0;
let cropOrigin = null;
let music = null, defaults = null, savedModel = null, initialReviewSettings = null, initialSubtitleSettings = null;
let modelSave = Promise.resolve();
const reviewTargets = new Set(['cuts', 'opening', 'ending']);
const removedCustomIds = new Set();
const customInputs = new Map();
let historyFor = null, loadingHistory = false;
const cropFields = ['x', 'y', 'width', 'height'];

async function post(path, value = {}, other = {}) {
  const response = await fetch(path, {
    method: 'POST', headers: { 'x-editor': '1', 'content-type': 'application/json', ...other },
    body: value instanceof File ? value : JSON.stringify(value)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function message(text, user = false) {
  const bubble = document.createElement('div');
  bubble.className = 'message' + (user ? ' user' : '');
  bubble.textContent = text;
  $('messages').append(bubble);
  $('messages').scrollTop = $('messages').scrollHeight;
  return bubble;
}

function updateButtons() {
  const disabled = !project || localBusy;
  for (const id of ['export', 'cropToggle', 'prev', 'next', 'play', 'backFive', 'forwardFive']) $(id).disabled = disabled;
  $('previewSubtitles').disabled = disabled;
  $('volume').disabled = disabled || !project.tracks.length;
  $('openSettings').disabled = localBusy;
  $('saveSettings').disabled = localBusy;
  $('chooseMusic').disabled = disabled;
  $('removeMusic').disabled = localBusy;
  $('track').disabled = !project?.tracks.length;
  $('microphone').disabled = localBusy || !project?.tracks.length;
  $('effort').disabled = localBusy || $('effort').options.length < 2;
  $('model').disabled = localBusy;
  $('open').disabled = localBusy;
  for (const label of $('timelineStack').querySelectorAll('button')) label.disabled = disabled;
  $('makeMain').disabled = disabled;
  $('copyAll').disabled = disabled;
  $('drop').disabled = localBusy;
  $('send').disabled = localBusy || loadingHistory || !auth.connected || !$('prompt').value.trim();
  $('mark').disabled = disabled;
  $('addCut').disabled = disabled || !markedCut();
  $('copyRange').disabled = $('addCut').disabled;
  $('cutRange').disabled = $('addCut').disabled;
  $('pasteRange').disabled = disabled || !clipboard.length;
  $('undo').disabled = disabled || !history.length;
  $('undo').textContent = 'Undo ' + (history.at(-1)?.action || 'cut');
  $('resetMark').disabled = disabled || (markIn == null && markOut == null);
  $('resetTimeline').disabled = disabled;
  const selectedCuts = proposals.filter(cut => cut.selected).length;
  const allCuts = $('selectAllCuts');
  allCuts.disabled = disabled || !proposals.length;
  allCuts.checked = proposals.length > 0 && selectedCuts === proposals.length;
  allCuts.indeterminate = selectedCuts > 0 && selectedCuts < proposals.length;
  $('approve').disabled = disabled || !selectedCuts;
  $('discard').disabled = localBusy;
  for (const id of ['chatLogin', 'chatLogout', 'youtubeLogin']) {
    $(id).disabled = localBusy || (id === 'chatLogin' && auth.openaiPending) || (id === 'youtubeLogin' && auth.youtubePending);
  }
}

function status(text) {
  clientMessage = text;
  $('status').textContent = text;
}

async function job(task) {
  if (localBusy) return;
  localBusy = true;
  $('subtitleStatus').textContent = '';
  updateButtons();
  try { await task(); }
  catch (error) { status(error.message); }
  finally {
    localBusy = false;
    await refresh().catch(() => {});
    updateButtons();
  }
}

async function refresh() {
  auth = await fetch('status').then(res => res.json());
  if (!defaults && auth.settings) restoreSettings(auth.settings);
  if (localBusy && auth.busy) $('status').textContent = auth.busy;
  if (serverProgress && auth.busy && auth.busy !== 'Working…') {
    const step = auth.exportProgress || { phase: auth.busy };
    showProgress({ name: serverProgress.name, ...step });
  } else if (!$('progressOverlay').hidden && auth.importProgress) showProgress(auth.importProgress);
  if (!localBusy) $('status').textContent = clientMessage;
  $('gate').hidden = auth.connected;
  $('assistant').hidden = !auth.connected;
  $('chatLogout').hidden = !auth.email;
  $('accountLabel').textContent = auth.email || '';
  const planStatus = $('planStatus');
  planStatus.textContent = auth.planLimitReached ? 'Usage limit reached' : '';
  $('chatAuthStatus').textContent = auth.errors.openai || (auth.openaiPending ? 'Complete sign-in in your browser.' : '');
  $('youtubeAuthStatus').textContent = auth.errors.youtube || (auth.youtubePending ? 'Complete sign-in in your browser.' :
    auth.youtube ? 'Connected · Private uploads' : 'Private uploads');
  $('youtubeLogin').textContent = auth.youtube ? 'Disconnect' : 'Connect YouTube';
  $('studio').hidden = !project || auth.uploadedKey !== project.key;
  const signature = JSON.stringify(auth.accounts);
  if (signature !== authSignature) {
    authSignature = signature;
    const accounts = $('accounts');
    accounts.replaceChildren(new Option('Use another ChatGPT account', ''),
      ...auth.accounts.map(account => new Option(account.email, account.client)));
    if (auth.accounts.length) accounts.value = auth.accounts[0].client;
    accounts.hidden = !auth.accounts.length;
  }
  updateButtons();
  await restoreChat();
  if (auth.historyError && !localBusy) status(auth.historyError);
  await refreshModels();
}

function modelStatus(text) {
  $('modelStatus').textContent = text;
  $('modelStatus').hidden = !text;
}

function modelAccount() {
  return auth.connected ? auth.activeAccount || 'connected' : null;
}

async function restoreChat() {
  const account = modelAccount();
  if (account === historyFor) return;
  historyFor = account;
  $('messages').replaceChildren();
  loadingHistory = Boolean(account);
  updateButtons();
  if (!account) return;
  try {
    const response = await fetch('chat-history');
    if (!response.ok) throw new Error('Chat history could not be loaded.');
    const history = await response.json();
    if (historyFor !== account) return;
    for (const { question, answer } of history) {
      message(question, true);
      message(answer);
    }
  } catch (error) {
    if (historyFor === account) message(error.message).classList.add('error');
  } finally {
    if (historyFor === account) {
      loadingHistory = false;
      updateButtons();
    }
  }
}

async function refreshModels() {
  const account = modelAccount();
  if (!account) {
    modelsFor = null;
    retryModelsAfter = 0;
    modelStatus('');
    return;
  }
  if (loadingModels || localBusy || modelsFor === account || Date.now() < retryModelsAfter) return;
  loadingModels = true;
  modelStatus('Loading available models…');
  try {
    const models = await post('models');
    if (modelAccount() !== account) return;
    if (!models.length) throw new Error('This ChatGPT account returned no selectable models.');
    const current = savedModel?.model || $('model').value;
    $('model').replaceChildren(...models.map(({ slug, name, efforts = [] }) => {
      const option = new Option(name || slug, slug);
      option.dataset.efforts = efforts.join(',');
      return option;
    }));
    if (models.some(model => model.slug === current)) $('model').value = current;
    updateEffortOptions();
    if (savedModel && $('model').value === savedModel.model &&
        Array.from($('effort').options).some(option => option.value === savedModel.effort)) $('effort').value = savedModel.effort;
    savedModel = null;
    modelsFor = account;
    modelStatus(models.length === 1 ? 'One model is available on this account.' : '');
  } catch (error) {
    if (modelAccount() === account) {
      retryModelsAfter = Date.now() + 15000;
      modelStatus(error.message);
    }
  } finally { loadingModels = false; }
}

function updateEffortOptions() {
  const labels = { low: 'Light', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
  const levels = ($('model').selectedOptions[0]?.dataset.efforts || '').split(',').filter(level => labels[level]);
  const effort = $('effort');
  const selection = effort.selectedIndex < 0 ? 'low' : effort.value;
  effort.replaceChildren(new Option('Model default', ''), ...levels.map(level => new Option(labels[level], level)));
  if (levels.includes(selection)) effort.value = selection;
  effort.disabled = localBusy || !levels.length;
}

function saveModel() {
  const selection = { model: $('model').value, effort: $('effort').value };
  modelSave = modelSave.then(() => post('settings', selection)).catch(error => modelStatus(error.message));
}

$('model').onchange = () => { savedModel = null; updateEffortOptions(); saveModel(); };
$('effort').onchange = saveModel;
updateEffortOptions();

function timestamp(seconds) {
  return new Date(Math.max(0, seconds) * 1000).toISOString().slice(11, 23);
}

function frameTime(frame) { return timestamp(frame / project.fps); }
function percentage(frame) { return 100 * frame / durationFrames; }

function showCursor() {
  $('playhead').style.left = percentage(cursor) + '%';
  $('time').textContent = frameTime(cursor);
  $('frame').textContent = cursor === durationFrames ? 'End of timeline' : `Frame ${cursor + 1} / ${durationFrames}`;
  $('scrubber').value = cursor;
  showSubtitle();
}

function showSubtitle() {
  const overlay = $('subtitlePreview');
  const time = (activeClip.start + cursor - activeClip.offset) / project.fps;
  const text = activeClip.sourceKey ? '' : subtitleCues.filter(cue => cue.start <= time && time < cue.end).map(cue => cue.text).join(' ');
  if (overlay.textContent !== text) overlay.textContent = text;
  overlay.hidden = !text;
}

function setSavedSubtitlePreview() {
  const captionsOn = $('captions').checked;
  const hasMic = $('microphone').checked;
  subtitleCues = captionsOn && $('track').value === '0' && !hasMic
    ? project.savedSubtitles || [] : [];
  $('subtitleStatus').textContent = captionsOn && !hasMic && !subtitleCues.length
    ? project.subtitleSourceNote || '' : '';
  showSubtitle();
}

function seek(frame, pause = true) {
  if (!project) return;
  if (pause) video.pause();
  cursor = Math.max(0, Math.min(durationFrames, frame));
  const previewFrame = Math.min(durationFrames - 1, cursor);
  activeClip = placed.find(clip => previewFrame < clip.offset + clip.end - clip.start);
  const key = activeClip.sourceKey || project.key;
  const resume = !video.paused;
  if (video.dataset.source !== key && video.dataset.source && video.style.opacity !== '0') {
    video.pause();
    video.removeAttribute('id');
    [video, standby] = [standby, video];
    video.id = 'video';
    video.volume = standby.volume;
    $('play').textContent = '▶';
    $('play').setAttribute('aria-label', 'Play');
  }
  loadFrame(video, key, activeClip.start + previewFrame - activeClip.offset);
  if (!video.loadingSource) presentFrame();
  if (resume && video.paused) video.play().catch(error => {
    if (error.name !== 'AbortError') status(error.message);
  });
  showCursor();
}

function stepPreview(frames, pause = true) {
  seek(Math.min(cursor + frames, durationFrames - 1), pause);
}

function nextPlayable(frame) {
  for (const cut of skipped) {
    if (frame < cut.start) break;
    if (frame < cut.end) frame = cut.end;
  }
  return frame;
}

function advancePlayback(frame) {
  const next = nextPlayable(frame);
  if (next >= durationFrames) {
    video.pause();
    return false;
  }
  seek(next, false);
  return true;
}

function keepPlayback(time) {
  if (!project || video.paused || video.seeking) return;
  const source = Math.floor(time * project.fps + .0001);
  if (source < activeClip.start) return;
  const frame = activeClip.offset + Math.min(source, activeClip.end) - activeClip.start;
  if (source >= activeClip.end || nextPlayable(frame) !== frame) advancePlayback(frame);
  else {
    cursor = frame;
    showCursor();
  }
}

// Seek the idle player ahead of the cut. Reusing an already decoded frame
// avoids resetting the decoder at the exact moment we switch players.
function loadFrame(player, key, frame) {
  const target = (frame + .25) / project.fps;
  player.targetTime = target;
  if (player.dataset.source !== key || player.error) {
    player.dataset.source = key;
    player.loadingSource = true;
    player.src = 'media/' + key;
  } else if (!player.loadingSource && player.readyState >= 1) positionVideo(player);
}

function positionVideo(player) {
  const target = Math.min(player.targetTime, Math.max(0, player.duration - .001));
  if (Math.abs(player.currentTime - target) > .0001) player.currentTime = target;
}

function prepareNext() {
  const boundary = activeClip.offset + activeClip.end - activeClip.start;
  const frame = nextPlayable(boundary);
  if (frame >= durationFrames) return;
  const next = placed.find(clip => frame < clip.offset + clip.end - clip.start);
  const key = next.sourceKey || project.key;
  if (key !== video.dataset.source) loadFrame(standby, key, next.start + frame - next.offset);
}

function presentFrame() {
  if (video.loadingSource || video.seeking || video.readyState < 2) return;
  video.style.opacity = '1';
  standby.style.opacity = '0';
  prepareNext();
}

for (const player of players) {
  function tick(_, { mediaTime }) {
    if (player === video) keepPlayback(mediaTime);
    player.requestVideoFrameCallback(tick);
  }
  player.requestVideoFrameCallback(tick);
  player.addEventListener('loadedmetadata', () => { player.loadingSource = false; positionVideo(player); });
  for (const event of ['loadeddata', 'seeked', 'canplay']) {
    player.addEventListener(event, () => { if (player === video) presentFrame(); });
  }
  player.addEventListener('ended', () => {
    if (player !== video || !player.ended) return;
    if (advancePlayback(activeClip.offset + activeClip.end - activeClip.start)) video.play().catch(error => status(error.message));
  });
  for (const event of ['play', 'playing', 'pause', 'seeked', 'ended']) player.addEventListener(event, () => {
    if (player !== video) return;
    $('play').textContent = video.paused ? '▶' : 'Ⅱ';
    $('play').setAttribute('aria-label', video.paused ? 'Play' : 'Pause');
    syncMusic();
  });
  player.addEventListener('error', () => {
    if (player === video) status('The video could not be played. Reopen it to try again.');
  });
  for (const event of ['waiting', 'seeking']) player.addEventListener(event, () => {
    if (player === video) backgroundMusic.pause();
  });
}
backgroundMusic.addEventListener('loadedmetadata', syncMusic);
$('previewCuts').addEventListener('change', () => { redraw(); syncMusic(); });

function togglePlay() {
  if (video.paused) {
    const start = nextPlayable(cursor);
    if (start >= durationFrames) {
      if (!advancePlayback(0)) return;
    } else if (start !== cursor) seek(start, false);
    video.play().catch(error => status(error.message));
  }
  else video.pause();
}

function drawRange(item, kind, description) {
  const bar = document.createElement('div');
  bar.className = 'range ' + kind;
  bar.style.left = percentage(item.start) + '%';
  bar.style.width = percentage(item.end - item.start) + '%';
  bar.title = description;
  $('overlays').append(bar);
}

function markedCut() {
  if (markIn == null || markOut == null) return null;
  const start = Math.min(markIn, markOut);
  return start < durationFrames ? { start, end: Math.min(durationFrames, Math.max(markIn, markOut) + 1) } : null;
}

function redraw() {
  if (!project) return;
  $('overlays').replaceChildren();
  const approved = timelineCutRanges(placed, cuts);
  const pending = timelineCutRanges(placed, proposals.filter(item => item.selected));
  skipped = [...approved, ...($('previewCuts').checked ? pending : [])].sort((a, b) => a.start - b.start);
  for (const clip of placed) {
    if (!clip.original) drawRange({ start: clip.offset, end: clip.offset + clip.end - clip.start }, 'pasted', 'Pasted clip');
  }
  for (const cut of approved) drawRange(cut, 'cut', 'Approved cut');
  for (const cut of pending) drawRange(cut, 'proposalRange', cut.reason);
  const anchor = markIn ?? markOut;
  if (anchor !== null) drawRange(markedCut() ?? { start: anchor, end: anchor + 1 }, 'selection', 'Marked range');
  $('cutCount').hidden = !cuts.length;
  $('cutCount').textContent = `${cuts.length} applied`;
  $('proposals').hidden = !proposals.length;
  updateButtons();
}

function ruler() {
  if (!project) return;
  $('sheet').style.width = 100 * Number($('zoom').value) + '%';
  drawRuler(sheet, durationFrames, project.fps);
}

function drawRuler(target, frames, fps) {
  const scale = target.querySelector('.ruler');
  scale.replaceChildren();
  const count = Math.max(2, Math.floor(target.clientWidth / 110));
  const step = Math.max(1, Math.ceil(frames / count));
  for (let frame = 0; frame < frames; frame += step) {
    const tick = document.createElement('span');
    tick.className = 'tick';
    tick.style.left = 100 * frame / frames + '%';
    tick.textContent = timestamp(frame / fps);
    scale.append(tick);
  }
}

function fit() {
  if (!project) return;
  const area = $('stage').getBoundingClientRect();
  const rect = cuttingCrop ? { width: project.width, height: project.height } : crop;
  const scale = Math.min(area.width / rect.width, area.height / rect.height);
  picture.style.width = rect.width * scale + 'px';
  picture.style.height = rect.height * scale + 'px';
  for (const player of players) {
    player.style.width = project.width * scale + 'px';
    player.style.height = project.height * scale + 'px';
    player.style.left = (cuttingCrop ? 0 : -crop.x * scale) + 'px';
    player.style.top = (cuttingCrop ? 0 : -crop.y * scale) + 'px';
  }
  $('cropMask').style.left = crop.x * scale + 'px';
  $('cropMask').style.top = crop.y * scale + 'px';
  $('cropMask').style.width = crop.width * scale + 'px';
  $('cropMask').style.height = crop.height * scale + 'px';
  for (const field of cropFields) $(field).value = crop[field];
}

function toggleCrop(active) {
  cuttingCrop = active;
  $('cropControls').hidden = !active;
  $('cropMask').hidden = !active;
  picture.classList.toggle('cropping', active);
  if (active) video.pause();
  fit();
}

function resetCrop() {
  crop = { x: 0, y: 0, width: project.width, height: project.height };
  fit();
}

const stack = $('timelineStack');
const firstRow = stack.querySelector('.tracks');
for (const node of firstRow.querySelectorAll('[id]')) node.dataset.part = node.id;
const rowTemplate = firstRow.cloneNode(true);
for (const node of rowTemplate.querySelectorAll('[id]')) node.removeAttribute('id');

function addTimeline(info) {
  const row = timelines.size ? rowTemplate.cloneNode(true) : firstRow;
  row.dataset.key = info.key;
  row.dataset.number = timelines.size + 1;
  timelines.set(info.key, { info, row });
  const label = row.querySelector('button');
  label.title = info.name;
  label.querySelector('span').textContent = info.name;
  label.onclick = () => {
    if (project.key !== info.key) installed(info);
    sheet.focus({ preventScroll: true });
  };
  if (row !== firstRow) stack.append(row);
  row.querySelector('.lane span').textContent = info.name;
  row.querySelector('.sheet').classList.add('ready');
  row.querySelector('.playhead').hidden = false;
  renderStrip(row.querySelector('.filmstrip'), info, [{ start: 0, end: info.frames }], info.frames);
  drawRuler(row.querySelector('.sheet'), info.frames, info.fps);
  if (timelines.size > 1) $('workspace').style.setProperty('--stack-height', (98 + 118 * timelines.size) + 'px');
}

function activateRow(info) {
  const row = timelines.get(info.key).row;
  const previous = stack.querySelector('.active');
  if (previous) for (const node of previous.querySelectorAll('[data-part]')) node.removeAttribute('id');
  for (const node of row.querySelectorAll('[data-part]')) node.id = node.dataset.part;
  sheet = $('sheet');
  if (row.offsetTop < stack.scrollTop) stack.scrollTop = row.offsetTop;
  else if (row.offsetTop + row.offsetHeight > stack.scrollTop + stack.clientHeight)
    stack.scrollTop = row.offsetTop + row.offsetHeight - stack.clientHeight;
}

function refreshTimelines() {
  for (const { info, row } of timelines.values()) {
    const active = info.key === project.key;
    row.classList.toggle('active', active);
    row.classList.toggle('main', info.key === mainKey);
    row.querySelector('button').setAttribute('aria-pressed', active);
    row.querySelector('strong').textContent = (info.key === mainKey ? 'Main' : 'Video') + ' ' + row.dataset.number;
    row.querySelector('.sheet').tabIndex = active ? 0 : -1;
    row.querySelector('input').disabled = !active;
  }
  $('makeMain').hidden = project.key === mainKey;
  $('studio').hidden = !project || auth.uploadedKey !== project.key;
  $('uploadPrivate').title = 'Upload the main timeline privately: ' + timelines.get(mainKey).info.name;
  $('export').title = 'Export main timeline: ' + timelines.get(mainKey).info.name;
  $('export').textContent = project.key === mainKey ? 'Export MP4' : 'Export main MP4';
}

$('makeMain').onclick = () => job(async () => {
  await post('main', { key: project.key });
  mainKey = project.key;
  refreshTimelines();
  status('Main timeline: ' + project.name);
});

function installed(info) {
  video.pause();
  if (project) {
    timelines.get(project.key).state = {
      cuts, history, proposals, queuedEdits, clips, lastReviewInstruction, markIn, markOut, cursor,
      crop, music, subtitleCues, preview: $('previewCuts').checked, zoom: $('zoom').value,
      scroll: $('timelineScroll').scrollLeft, volume: $('volume').value, track: $('track').value,
      microphone: $('microphone').checked, note: $('subtitleStatus').textContent
    };
  }
  const state = timelines.get(info.key).state;
  project = info;
  activateRow(info);
  cuts = []; history = []; proposals = []; queuedEdits = [];
  clips = [{ start: 0, end: info.frames, original: true }];
  lastReviewInstruction = '';
  markIn = markOut = null;
  $('previewCuts').checked = false;
  $('projectName').textContent = info.name;
  $('laneName').textContent = info.name;
  $('lane').classList.add('ready');
  $('sheet').classList.add('ready');
  $('format').textContent = `${info.width} × ${info.height} · ${Number(info.fps.toFixed(3))} fps`;
  $('volume').value = defaults?.volume ?? 100;
  setVolume();
  setMusic(null);
  $('track').replaceChildren(...(info.tracks.length ? info.tracks : ['No audio']).map((name, index) => new Option(name, index)));
  const mic = info.microphoneTracks?.[0] ?? (defaults?.obsMic && info.obsTrackTwo ? 1 : undefined);
  const speechTrack = info.tracks.findIndex(name => /speech|voice/i.test(name));
  $('track').value = mic ?? Math.max(0, speechTrack);
  $('microphone').checked = mic !== undefined;
  $('drop').hidden = true;
  $('picture').hidden = false;
  $('playhead').hidden = false;
  $('zoom').value = state?.zoom ?? 1;
  if (state) {
    ({ cuts, history, proposals, queuedEdits, clips, lastReviewInstruction, markIn, markOut, crop, subtitleCues } = state);
    $('previewCuts').checked = state.preview;
    $('volume').value = state.volume;
    setVolume();
    setMusic(state.music);
    $('track').value = state.track;
    $('microphone').checked = state.microphone;
    $('subtitleStatus').textContent = state.note;
  } else {
    subtitleCues = [];
    resetCrop();
  }
  refreshTimelines();
  toggleCrop(false);
  layoutTimeline(state?.cursor ?? 0);
  review();
  $('timelineScroll').scrollLeft = state?.scroll ?? 0;
  if (!state || !$('captions').checked) setSavedSubtitlePreview();
  status('Video ready');
}

function showProgress({ name, phase, fraction }) {
  $('progressTitle').textContent = name;
  if ($('progressPhase').textContent !== phase) $('progressPhase').textContent = phase;
  if (Number.isFinite(fraction)) {
    $('progressBar').value = fraction;
    $('progressPercent').textContent = Math.floor(fraction * 100) + '%';
  } else {
    $('progressBar').removeAttribute('value');
    $('progressPercent').textContent = '';
  }
  $('progressOverlay').hidden = false;
}

async function withServerProgress(name, phase, request, fullscreen = false) {
  const overlay = $('progressOverlay');
  serverProgress = { name, fullscreen };
  overlay.classList.toggle('exportProgress', fullscreen);
  showProgress({ name, phase });
  try { return await request(); }
  finally {
    serverProgress = null;
    overlay.hidden = true;
    overlay.classList.remove('exportProgress');
  }
}

function runImport(load, name, phase) {
  return job(async () => {
    video.pause();
    status(phase);
    showProgress({ name, phase });
    try {
      const result = await load();
      if (!result) { status(''); return; }
      for (const info of result.videos) {
        addTimeline(info);
        mainKey ??= info.key;
      }
      if (result.videos.length) installed(result.videos[0]);
      if (result.errors.length) status(result.errors.join(' / '));
    }
    finally { $('progressOverlay').hidden = true; }
  });
}

function importFiles(files) {
  if (!files.length) return;
  return runImport(async () => {
    const videos = [], errors = [];
    for (const file of files) {
      try {
        videos.push(await post('import', file, {
          'content-type': 'application/octet-stream', 'x-video-name': encodeURIComponent(file.name)
        }));
      } catch (error) { errors.push(file.name + ': ' + error.message); }
    }
    return { videos, errors };
  }, files[0].name, 'Copying video to the editor…');
}

function browse() {
  return runImport(() => post('browse'), 'Video import', 'Choose a video in the Windows file picker…');
}

function layoutTimeline(frame) {
  placed = placeClips(clips);
  const last = placed.at(-1);
  durationFrames = last.offset + last.end - last.start;
  $('scrubber').max = durationFrames - 1;
  renderStrip($('filmstrip'), project, placed, durationFrames);
  ruler();
  redraw();
  seek(frame);
}

function renderStrip(target, info, parts, frames) {
  target.replaceChildren(...parts.map(clip => {
    const strip = document.createElement('div');
    strip.style.width = 100 * (clip.end - clip.start) / frames + '%';
    const source = timelines.get(clip.sourceKey || info.key).info;
    const start = clip.start * source.fps / info.fps;
    const end = clip.end * source.fps / info.fps;
    const samples = source.samples.filter(frame => start <= frame && frame < end);
    const nearest = source.samples.reduce((a, b) => Math.abs(a - start) <= Math.abs(b - start) ? a : b);
    strip.title = source.name;
    for (const frame of samples.length ? samples : [nearest]) {
      const image = new Image();
      image.alt = '';
      image.draggable = false;
      image.src = `sample/${source.key}/${frame}`;
      strip.append(image);
    }
    return strip;
  }));
}

function rememberTimeline(action) {
  history.push({ cuts, clips, action });
}

function add(items, nextClips = clips) {
  const next = [...cuts, ...items];
  const sorted = [...next].sort((a, b) => a.start - b.start);
  if (!nextClips.some(clip => !clip.original || visibleRanges(clip.start, clip.end, sorted).length)) {
    status('Keep at least one frame in the edit.');
    return false;
  }
  rememberTimeline('cut');
  cuts = next;
  clips = nextClips;
  return true;
}

function review() {
  $('proposalList').replaceChildren(...proposals.map(cut => {
    const row = document.createElement('div');
    row.className = 'proposal';
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = cut.selected;
    check.setAttribute('aria-label', 'Select cut at ' + frameTime(cut.start));
    check.onchange = () => { cut.selected = check.checked; redraw(); };
    const label = document.createElement('span');
    label.textContent = `${frameTime(cut.start)}–${frameTime(cut.end)} · ${cut.reason}${cut.touchesSpeech ? ' · Near speech' : ''}`;
    const jump = document.createElement('button');
    jump.textContent = 'Jump';
    jump.onclick = () => {
      const clip = placed.find(clip => clip.original && clip.start <= cut.start && cut.start < clip.end);
      seek(clip.offset + cut.start - clip.start);
    };
    row.append(check, label, jump);
    return row;
  }));
  redraw();
}

function clearProposals() {
  proposals = [];
  $('previewCuts').checked = false;
  review();
}

function input() {
  return { key: project.key, model: $('model').value, track: $('track').value, crop, cuts, clips,
    captions: $('captions').checked, microphone: $('microphone').checked,
    volume: Number($('volume').value), effort: $('effort').value,
    speechBuffer: Number($('speechBuffer').value), musicVolume: Number($('musicVolume').value) };
}

$('previewSubtitles').onclick = () => job(async () => {
  video.pause();
  const result = await withServerProgress('Preparing subtitles', 'Checking the microphone track…',
    () => post('subtitles', input()));
  subtitleCues = result.cues;
  showSubtitle();
  status(result.note || `${subtitleCues.length} English subtitles ready. Play or scrub to preview them.`);
});

function exportEdit(upload = false) {
  if (!project) return;
  job(async () => {
    video.pause();
    if (project.key !== mainKey) installed(timelines.get(mainKey).info);
    const phase = upload ? 'Preparing your private upload…' : 'Preparing your MP4…';
    const name = upload ? 'Exporting and uploading privately' : 'Exporting MP4';
    status(phase);
    const result = await withServerProgress(name, phase, () => post('finish', { ...input(), upload }), true);
    status(upload ? 'Uploaded privately · ' + result.title : 'Exported · ' + result.file);
    $('subtitleStatus').textContent = result.subtitleNote || '';
  });
}

function setVolume() {
  const volume = Number($('volume').value);
  video.volume = volume / 100;
  $('volumeValue').textContent = volume + '%';
}

function restoreSettings(settings) {
  defaults = settings;
  savedModel = { model: settings.model, effort: settings.effort };
  $('speechBuffer').value = settings.speechBuffer;
  $('captions').checked = settings.captions;
  $('obsMic').checked = !!settings.obsMic;
  $('captionColor').value = settings.captionColor ?? '#ffffff';
  $('subtitlePreview').style.color = $('captionColor').value;
  $('volume').value = settings.volume;
  $('settingsVolume').value = settings.volume;
  $('musicVolume').value = settings.musicVolume;
  setVolume();
  if (Array.from($('model').options).some(option => option.value === settings.model)) {
    $('model').value = settings.model;
    updateEffortOptions();
    if (Array.from($('effort').options).some(option => option.value === settings.effort)) $('effort').value = settings.effort;
  }
}

function syncMusic() {
  if (!music || !project || !Number.isFinite(backgroundMusic.duration) || backgroundMusic.duration <= 0) return;
  backgroundMusic.volume = Number($('musicVolume').value) / 100;
  if (video.paused || video.ended) { backgroundMusic.pause(); return; }
  const frame = activeClip.offset + video.currentTime * project.fps - activeClip.start;
  const editedFrame = visibleRanges(0, frame, skipped).reduce((sum, range) => sum + range.end - range.start, 0);
  const time = Math.max(0, editedFrame / project.fps) % backgroundMusic.duration;
  if (backgroundMusic.paused || Math.abs(backgroundMusic.currentTime - time) > .12) backgroundMusic.currentTime = time;
  if (backgroundMusic.paused) backgroundMusic.play().catch(() => {});
}

function setMusic(track) {
  music = track;
  backgroundMusic.pause();
  if (track) backgroundMusic.src = 'music/' + track.key;
  else {
    backgroundMusic.removeAttribute('src');
    backgroundMusic.load();
  }
  $('removeMusic').hidden = !track;
  $('musicName').textContent = track ? track.name : 'No music added';
}

function reviewSettingsKey() {
  const custom = (defaults?.customSettings || []).filter(setting => reviewTargets.has(setting.target));
  return JSON.stringify([$('speechBuffer').value, $('track').value, custom.map(({ id, value }) => [id, value])]);
}

function subtitleSettingsKey() {
  return JSON.stringify([$('captions').checked, $('track').value, $('microphone').checked]);
}

function resetCutReview() {
  lastReviewInstruction = '';
  clearProposals();
}

function renderCustomSettings() {
  const list = $('customSettingsList');
  const settings = (defaults?.customSettings || []).filter(setting => !removedCustomIds.has(setting.id));
  customInputs.clear();
  $('customSettingsEmpty').hidden = settings.length > 0;
  list.replaceChildren(...settings.map(setting => {
    const row = document.createElement('div');
    row.className = 'customSetting';
    const header = document.createElement('div');
    header.className = 'reviewBar';
    const name = document.createElement('strong');
    name.textContent = setting.name;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'quiet';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', 'Remove ' + setting.name);
    remove.onclick = () => {
      removedCustomIds.add(setting.id);
      customInputs.delete(setting.id);
      row.remove();
      $('customSettingsEmpty').hidden = list.childElementCount > 0;
    };
    header.append(name, remove);
    const description = document.createElement('p');
    description.className = 'muted';
    description.textContent = setting.description;
    const control = document.createElement(setting.type === 'dropdown' ? 'select' : 'input');
    control.setAttribute('aria-label', setting.name);
    const label = document.createElement('label');
    if (setting.type === 'checkbox') {
      label.className = 'check';
      control.type = 'checkbox';
      control.checked = setting.value;
      label.append(control, 'Enabled');
    } else if (setting.type === 'slider') {
      control.type = 'range';
      control.min = setting.min;
      control.max = setting.max;
      control.step = setting.step;
      control.value = setting.value;
      const readout = document.createElement('output');
      control.oninput = () => { readout.textContent = control.value + (setting.unit ? ' ' + setting.unit : ''); };
      control.oninput();
      label.append(control, readout);
    } else {
      control.replaceChildren(...setting.options.map(option => new Option(option, option)));
      control.value = setting.value;
      label.append(control);
    }
    customInputs.set(setting.id, { setting, control });
    row.append(header, description, label);
    return row;
  }));
}

$('openSettings').onclick = () => {
  video.pause();
  $('settingsVolume').value = $('volume').value;
  $('settingsStatus').textContent = '';
  initialReviewSettings = reviewSettingsKey();
  initialSubtitleSettings = subtitleSettingsKey();
  removedCustomIds.clear();
  renderCustomSettings();
  $('settingsDialog').showModal();
};
$('track').onchange = () => {
  const track = Number($('track').value);
  $('microphone').checked = !!(project?.microphoneTracks?.includes(track) ||
    (track === 1 && project?.obsTrackTwo && $('obsMic').checked));
};
$('obsMic').onchange = () => {
  if (!project?.obsTrackTwo) return;
  if ($('obsMic').checked) $('track').value = '1';
  $('track').onchange();
};
$('settingsDialog').oncancel = event => {
  event.preventDefault();
  if (!localBusy) $('settingsForm').requestSubmit();
};
$('settingsForm').onsubmit = event => {
  event.preventDefault();
  job(async () => {
    $('settingsStatus').textContent = 'Saving settings…';
    try {
      const customValues = Object.fromEntries([...customInputs].map(([id, { setting, control }]) => [id,
        setting.type === 'checkbox' ? control.checked : setting.type === 'slider' ? Number(control.value) : control.value]));
      defaults = await post('settings', {
        speechBuffer: Number($('speechBuffer').value), captions: $('captions').checked,
        captionColor: $('captionColor').value,
        obsMic: $('obsMic').checked,
        volume: Number($('settingsVolume').value), musicVolume: Number($('musicVolume').value),
        customValues, removedCustomIds: [...removedCustomIds]
      });
      if (initialReviewSettings !== reviewSettingsKey()) resetCutReview();
      if (project && initialSubtitleSettings !== subtitleSettingsKey()) setSavedSubtitlePreview();
      $('subtitlePreview').style.color = defaults.captionColor;
      $('volume').value = defaults.volume;
      setVolume();
      $('settingsDialog').close();
    } catch (error) {
      $('settingsStatus').textContent = error.message;
      throw error;
    }
  });
};
$('chooseMusic').onclick = () => $('musicFile').click();
$('musicFile').onchange = () => {
  const file = $('musicFile').files[0];
  $('musicFile').value = '';
  if (!file || !project) return;
  job(async () => {
    $('settingsStatus').textContent = 'Preparing background music…';
    try {
      setMusic(await post('music', file, {
        'content-type': 'application/octet-stream',
        'x-video-name': encodeURIComponent(file.name),
        'x-project-key': project.key
      }));
      $('settingsStatus').textContent = '';
    } catch (error) {
      $('settingsStatus').textContent = error.message;
      throw error;
    }
  });
};
$('removeMusic').onclick = () => job(async () => {
  try {
    await post('music-remove', { key: project.key });
    setMusic(null);
    $('settingsStatus').textContent = '';
  } catch (error) {
    $('settingsStatus').textContent = error.message;
    throw error;
  }
});

$('volume').oninput = setVolume;
$('open').onclick = browse;
$('drop').onclick = browse;
$('prev').onclick = () => stepPreview(-1);
$('next').onclick = () => stepPreview(1);
$('backFive').onclick = () => stepPreview(-Math.round(5 * project.fps), false);
$('forwardFive').onclick = () => stepPreview(Math.round(5 * project.fps), false);
$('play').onclick = togglePlay;
$('cropToggle').onclick = () => toggleCrop(!cuttingCrop);
$('cropDone').onclick = () => toggleCrop(false);
$('cropReset').onclick = resetCrop;
$('zoom').oninput = ruler;
stack.addEventListener('input', event => { if (event.target === $('scrubber')) seek(Number(event.target.value)); }, true);
$('mark').onclick = () => {
  const frame = Math.min(cursor, durationFrames - 1);
  if (markIn == null || markOut != null) {
    markIn = frame;
    markOut = null;
    status('First point marked. Move the playhead and choose Mark again.');
  } else {
    markOut = frame;
    status('Range marked. Choose Copy, Cut, or Add cut.');
  }
  redraw();
};
$('resetMark').onclick = () => {
  markIn = markOut = null;
  redraw();
  status('Selection cleared.');
};

function copyMarked(range) {
  const removed = timelineCutRanges(placed, cuts).sort((a, b) => a.start - b.start);
  return visibleRanges(range.start, range.end, removed).flatMap(part =>
    placed.flatMap(clip => sliceClip(clip, part.start, part.end)).map(clip => ({ ...clip, original: false, sourceKey: clip.sourceKey || project.key, fps: project.fps })));
}

$('copyAll').onclick = () => copySelection({ start: 0, end: durationFrames });
$('copyRange').onclick = () => copySelection(markedCut());
function copySelection(range) {
  if (!range) return;
  const selection = copyMarked(range);
  if (!selection.length) { status('There are no visible frames in the marked range.'); return; }
  clipboard = selection;
  markIn = markOut = null;
  redraw();
  status('Copied. Right-click a destination on the timeline and choose Paste.');
}

function cutMarked(toClipboard) {
  const range = markedCut();
  if (!range) return;
  const selection = copyMarked(range);
  if (!selection.length) { status('There are no visible frames in the marked range.'); return; }
  const originals = placed.filter(clip => clip.original).flatMap(clip => sliceClip(clip, range.start, range.end))
    .map(({ start, end }) => ({ start, end }));
  const next = placed.flatMap((clip, index) => clip.original ? [clips[index]] :
    [...sliceClip(clip, 0, range.start), ...sliceClip(clip, range.end, durationFrames)]);
  if (add(originals, next)) {
    if (toClipboard) clipboard = selection;
    markIn = markOut = null;
    layoutTimeline(range.start);
    status(toClipboard ? 'Cut. Right-click a destination on the timeline and choose Paste.' : 'Cut added to the timeline.');
  }
}
$('addCut').onclick = () => cutMarked(false);
$('cutRange').onclick = () => cutMarked(true);
$('pasteRange').onclick = () => {
  if (!clipboard.length) return;
  const destination = menuFrame ?? cursor;
  rememberTimeline('paste');
  clips = [
    ...placed.flatMap(clip => sliceClip(clip, 0, destination)),
    ...clipboard.map(({ start, end, sourceKey, fps }) => {
      const source = timelines.get(sourceKey).info;
      const limit = Math.max(1, Math.round(source.frames * project.fps / source.fps));
      const first = Math.min(limit - 1, Math.round(start * project.fps / fps));
      const last = Math.min(limit, Math.max(first + 1, Math.round(end * project.fps / fps)));
      return { start: first, end: last, original: false, ...(sourceKey === project.key ? {} : { sourceKey }) };
    }),
    ...placed.flatMap(clip => sliceClip(clip, destination, durationFrames))
  ];
  markIn = markOut = null;
  layoutTimeline(destination);
  status('Clip pasted.');
};
$('undo').onclick = () => {
  const previous = history.pop();
  cuts = previous.cuts;
  clips = previous.clips;
  markIn = markOut = null;
  layoutTimeline(cursor);
  status(`Last ${previous.action} undone.`);
};
$('resetTimeline').onclick = () => {
  if (cuts.length || clips.length > 1) rememberTimeline('reset');
  cuts = [];
  clips = [{ start: 0, end: project.frames, original: true }];
  markIn = markOut = null;
  queuedEdits = [];
  lastReviewInstruction = '';
  clearProposals();
  $('zoom').value = 1;
  $('timelineScroll').scrollLeft = 0;
  layoutTimeline(0);
  status('Timeline reset.');
};
$('discard').onclick = () => {
  clearProposals();
  syncMusic();
  status('Suggestions discarded. You can run AI cut review again.');
};
$('selectAllCuts').onchange = event => {
  for (const cut of proposals) cut.selected = event.target.checked;
  review();
  syncMusic();
};
async function updateApprovedPreview() {
  const next = nextPlayable(cursor);
  seek(next < durationFrames ? next : nextPlayable(0));
  if (video.seeking) {
    await new Promise(resolve => {
      const timeout = AbortSignal.timeout(3000);
      video.addEventListener('seeked', resolve, { once: true, signal: timeout });
      timeout.addEventListener('abort', resolve, { once: true });
    });
  }
}

$('approve').onclick = () => job(async () => {
  const selected = proposals.filter(cut => cut.selected).map(({ start, end }) => ({ start, end }));
  const count = `${selected.length} ${selected.length === 1 ? 'cut' : 'cuts'}`;
  const name = `Applying ${count}`;
  video.pause();
  showProgress({ name, phase: 'Updating the timeline…' });
  try {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (!add(selected)) return;
    proposals = proposals.filter(cut => !cut.selected);
    if (proposals.length) review();
    else clearProposals();
    showProgress({ name, phase: 'Refreshing the preview…' });
    await updateApprovedPreview();
    status(`${count} applied. Preview ready.`);
  } finally {
    $('progressOverlay').hidden = true;
  }
});
function canRunVideoAction() {
  if (localBusy) { status('Wait for the current operation to complete, then try again.'); return false; }
  if (!project) { status('Open a video first.'); return false; }
  return true;
}

$('reviewAI').onclick = () => {
  if (!canRunVideoAction()) return;
  if (!auth.connected) { status('Sign in to ChatGPT to review AI cuts.'); return; }
  if (loadingHistory) { status('Chat history is loading. Try again in a moment.'); return; }
  const draft = $('prompt').value.trim();
  const entered = [...queuedEdits, draft].filter(Boolean).join('\n');
  const instruction = entered || lastReviewInstruction;
  video.pause();
  if (draft) message(draft, true);
  else if (!instruction) message('Review cuts using my saved preferences.', true);
  const pending = entered ? proposals.map(({ start, end }) => ({ start, end })) : [];
  const working = instruction ? 'Preparing cut proposal…' : 'Reviewing the video with your saved preferences…';
  respondInChat(working, () => withServerProgress('Reviewing AI cuts', working,
    () => post('propose', { ...input(), instruction, pending, useDefaults: !instruction })), result => {
    lastReviewInstruction = instruction;
    queuedEdits = [];
    if ($('prompt').value.trim() === draft) $('prompt').value = '';
    showProposals(result.cuts, !entered);
  });
};
$('uploadPrivate').onclick = () => {
  if (!canRunVideoAction()) return;
  if (!auth.youtube) { status('Connect YouTube to upload privately.'); return; }
  if (!auth.connected) { status('Sign in to ChatGPT to prepare your YouTube upload.'); return; }
  exportEdit(true);
};
$('export').onclick = () => exportEdit(false);
$('studio').onclick = () => job(() => post('studio', { key: project.key }));
$('prompt').oninput = updateButtons;

function showProposals(cuts, replace) {
  const previous = new Map(proposals.map(cut => [`${cut.start}:${cut.end}`, cut]));
  const byRange = replace ? new Map() : new Map(previous);
  for (const cut of cuts) {
    const key = `${cut.start}:${cut.end}`;
    if (!byRange.has(key)) byRange.set(key, { ...cut, selected: previous.get(key)?.selected ?? (!cut.touchesSpeech && !cut.needsReview) });
  }
  proposals = [...byRange.values()].sort((a, b) => a.start - b.start);
  if (!proposals.length) $('previewCuts').checked = false;
  review();
  status(proposals.length ? 'Review the proposed cuts before applying them.' : 'No cuts were proposed.');
}

function respondInChat(working, request, onAnswer) {
  job(async () => {
    const reply = message(working);
    status(working);
    try {
      const result = await request();
      reply.textContent = result.answer;
      onAnswer(result);
    } catch (error) {
      reply.textContent = error.message;
      reply.classList.add('error');
      throw error;
    } finally { $('messages').scrollTop = $('messages').scrollHeight; }
  });
}

$('chatForm').onsubmit = event => {
  event.preventDefault();
  if ($('send').disabled) return;
  const prompt = $('prompt').value.trim();
  const state = project ? input() : { model: $('model').value, effort: $('effort').value };
  message(prompt, true);
  respondInChat('ChatGPT is replying…', () => post('ask', { ...state, question: prompt }), result => {
    if ($('prompt').value.trim() === prompt) $('prompt').value = '';
    if (result.customSetting) {
      defaults = { ...defaults, customSettings: [...(defaults?.customSettings || []), result.customSetting] };
      if (reviewTargets.has(result.customSetting.target)) resetCutReview();
    }
    if (result.editRequested) queuedEdits.push(prompt);
    status(result.customSetting ? 'Custom setting saved.' : result.editRequested ? 'Edit request ready for review.' : '');
  });
};
$('prompt').onkeydown = event => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  if (!$('send').disabled) $('chatForm').requestSubmit($('send'));
};

$('chatLogin').onclick = () => job(async () => {
  await post('chat-signin', { account: $('accounts').value });
  status('');
});
$('chatLogout').onclick = () => job(async () => {
  await post('chat-signout');
  $('messages').replaceChildren();
  queuedEdits = [];
  lastReviewInstruction = '';
  clearProposals();
  status('');
});

$('youtubeLogin').onclick = () => job(async () => {
  const result = await post(auth.youtube ? 'youtube-signout' : 'youtube-signin');
  status(result?.setup ? 'Google Cloud opened. Download your Desktop app OAuth JSON and drop it onto the YouTube panel.' : '');
});
function importYouTubeConfig(file) {
  return job(async () => {
    let config;
    try { config = JSON.parse(await file.text()); }
    catch { throw new Error('Choose a valid Google OAuth Desktop app JSON file.'); }
    await post('youtube-config', config);
    await post('youtube-signin');
    status('');
  });
}

const even = value => Math.round(value / 2) * 2;
function applyCrop(x, y, width, height) {
  x = Math.max(0, Math.min(project.width - 2, even(x)));
  y = Math.max(0, Math.min(project.height - 2, even(y)));
  crop = { x, y, width: Math.max(2, Math.min(project.width - x, even(width))), height: Math.max(2, Math.min(project.height - y, even(height))) };
  fit();
}
for (const field of cropFields) $(field).onchange = () => applyCrop(...cropFields.map(key => Number($(key).value) || 0));
function cropPoint(event) {
  const rect = picture.getBoundingClientRect();
  return { x: (event.clientX - rect.left) / rect.width * project.width, y: (event.clientY - rect.top) / rect.height * project.height };
}
picture.onclick = () => {
  if (project && !localBusy && !cuttingCrop) togglePlay();
};
picture.onpointerdown = event => {
  if (!cuttingCrop || localBusy) return;
  cropOrigin = cropPoint(event);
  picture.setPointerCapture(event.pointerId);
};
picture.onpointermove = event => {
  if (!cropOrigin) return;
  const point = cropPoint(event);
  applyCrop(Math.min(cropOrigin.x, point.x), Math.min(cropOrigin.y, point.y),
    Math.abs(cropOrigin.x - point.x), Math.abs(cropOrigin.y - point.y));
};
picture.onpointerup = picture.onpointercancel = () => { cropOrigin = null; };

let sheet = $('sheet');
function selectSheet(event) {
  const row = event.target.closest('.sheet')?.closest('.tracks');
  if (!row || !project || localBusy) return false;
  if (row.dataset.key !== project.key) installed(timelines.get(row.dataset.key).info);
  return true;
}
const timelineMenu = $('timelineMenu');
function frameAt(x) {
  const rect = sheet.getBoundingClientRect();
  return Math.floor((x - rect.left) / rect.width * durationFrames);
}
function scrub(event) {
  seek(Math.min(durationFrames - 1, frameAt(event.clientX)));
}
function openTimelineMenu(x, y, frame) {
  updateButtons();
  menuFrame = frame;
  timelineMenu.hidden = false;
  timelineMenu.style.left = Math.max(4, Math.min(x, innerWidth - timelineMenu.offsetWidth - 4)) + 'px';
  timelineMenu.style.top = Math.max(4, Math.min(y, innerHeight - timelineMenu.offsetHeight - 4)) + 'px';
  timelineMenu.querySelector('button:enabled').focus({ preventScroll: true });
}
function closeTimelineMenu(returnFocus = false) {
  if (timelineMenu.hidden) return;
  menuFrame = null;
  timelineMenu.hidden = true;
  if (returnFocus) sheet.focus({ preventScroll: true });
}
stack.oncontextmenu = event => {
  if (!selectSheet(event)) return;
  event.preventDefault();
  const right = sheet.getBoundingClientRect().right;
  const frame = event.clientX >= right - 1 ? durationFrames : Math.max(0, frameAt(event.clientX));
  openTimelineMenu(event.clientX, event.clientY, frame);
};
stack.onkeydown = event => {
  if (!project || localBusy || event.target !== sheet) return;
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.preventDefault();
    const rect = $('timelineScroll').getBoundingClientRect();
    const x = $('playhead').getBoundingClientRect().left;
    openTimelineMenu(Math.max(rect.left, Math.min(rect.right, x)), rect.top + 10, cursor);
  } else if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault();
    seek(event.key === 'Home' ? 0 : durationFrames);
  }
};
timelineMenu.onclick = event => { if (event.target.tagName === 'BUTTON') closeTimelineMenu(true); };
timelineMenu.onkeydown = event => {
  if (event.key === 'Escape') { event.preventDefault(); closeTimelineMenu(true); }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const buttons = [...timelineMenu.querySelectorAll('button:enabled')];
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    const next = (buttons.indexOf(document.activeElement) + direction + buttons.length) % buttons.length;
    buttons[next].focus();
  }
};
timelineMenu.onfocusout = event => { if (!timelineMenu.contains(event.relatedTarget)) closeTimelineMenu(); };
document.addEventListener('pointerdown', event => { if (!timelineMenu.contains(event.target)) closeTimelineMenu(); }, true);
window.addEventListener('resize', () => closeTimelineMenu());
stack.onpointerdown = event => {
  if (event.button !== 0 || !event.isPrimary || !selectSheet(event)) return;
  event.preventDefault();
  sheet.focus({ preventScroll: true });
  sheet.setPointerCapture(event.pointerId);
  sheet.classList.add('scrubbing');
  scrub(event);
};
stack.onpointermove = event => {
  if (sheet.hasPointerCapture(event.pointerId)) scrub(event);
};
stack.onlostpointercapture = () => sheet.classList.remove('scrubbing');
stack.ondragstart = event => event.preventDefault();
document.addEventListener('keydown', event => {
  if (!project || localBusy || event.defaultPrevented || /INPUT|TEXTAREA|SELECT|BUTTON/.test(event.target.tagName)) return;
  const bind = { ' ': togglePlay, ArrowLeft: $('prev').onclick, ArrowRight: $('next').onclick,
    m: $('mark').onclick, i: $('mark').onclick, o: $('mark').onclick };
  if (event.ctrlKey || event.metaKey || event.altKey || (event.repeat && bind[event.key] === $('mark').onclick)) return;
  if (bind[event.key]) { event.preventDefault(); bind[event.key](); }
});
const youtubePanel = $('youtubePanel');
function clearDragHighlight() {
  $('stage').classList.remove('dragging');
  youtubePanel.classList.remove('dragging');
}
document.addEventListener('dragover', event => {
  if (event.dataTransfer.types.includes('Files')) {
    event.preventDefault();
    const configTarget = !auth.youtube && youtubePanel.contains(event.target) &&
      [...event.dataTransfer.items].some(item => item.kind === 'file' && (!item.type || item.type === 'application/json'));
    $('stage').classList.toggle('dragging', !configTarget);
    youtubePanel.classList.toggle('dragging', configTarget);
  }
});
document.addEventListener('dragleave', event => {
  if (!event.relatedTarget) clearDragHighlight();
});
document.addEventListener('drop', event => {
  event.preventDefault();
  clearDragHighlight();
  const files = [...event.dataTransfer.files];
  const config = files.find(file => /\.json$/i.test(file.name) || file.type === 'application/json');
  if (config) {
    if (files.length === 1 && !auth.youtube && youtubePanel.contains(event.target)) importYouTubeConfig(config);
    else status('Drop the Google Desktop OAuth JSON by itself onto the disconnected YouTube panel.');
    return;
  }
  importFiles(files);
});

const stackedPanels = matchMedia('(max-width: 700px)');

function resizeDivider(divider, container, panel, axis, property) {
  let drag;
  const total = direction => {
    const style = getComputedStyle(container);
    return direction === 'x'
      ? container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      : container.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  };
  const size = direction => direction === 'x' ? panel.offsetWidth : panel.offsetHeight;
  const update = () => {
    const direction = axis();
    divider.setAttribute('aria-orientation', direction === 'x' ? 'vertical' : 'horizontal');
    divider.setAttribute('aria-valuenow', Math.round(100 * size(direction) / total(direction)));
  };
  function resize(direction, pixels) {
    const percent = Math.max(0, Math.min(100, 100 * pixels / total(direction)));
    container.style.setProperty(property(direction), `${percent}%`);
  }
  divider.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    divider.focus({ preventScroll: true });
    const direction = axis();
    drag = {
      direction, start: direction === 'x' ? event.clientX : event.clientY,
      size: size(direction)
    };
    divider.setPointerCapture(event.pointerId);
    divider.classList.add('resizing');
  };
  divider.onpointermove = event => {
    if (!drag || !divider.hasPointerCapture(event.pointerId)) return;
    const position = drag.direction === 'x' ? event.clientX : event.clientY;
    resize(drag.direction, drag.size + drag.start - position);
  };
  divider.onlostpointercapture = () => {
    drag = null;
    divider.classList.remove('resizing');
  };
  divider.onkeydown = event => {
    const direction = axis();
    const grow = direction === 'x' ? 'ArrowLeft' : 'ArrowUp';
    const shrink = direction === 'x' ? 'ArrowRight' : 'ArrowDown';
    const sizes = { [grow]: size(direction) + 32, [shrink]: size(direction) - 32, Home: 0, End: total(direction) };
    if (!Object.hasOwn(sizes, event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    resize(direction, sizes[event.key]);
  };
  divider.ondblclick = () => container.style.removeProperty(property(axis()));
  new ResizeObserver(update).observe(panel);
  update();
}

resizeDivider($('panelDivider'), $('editorPanels'), $('assistantPanel'),
  () => stackedPanels.matches ? 'y' : 'x',
  direction => direction === 'x' ? '--assistant-width' : '--assistant-height');
resizeDivider($('timelineDivider'), $('workspace'), $('timelinePanel'), () => 'y', () => '--timeline-height');
new ResizeObserver(fit).observe($('stage'));
new ResizeObserver(() => {
  for (const { row, info, state } of timelines.values()) {
    if (project?.key === info.key) ruler();
    else drawRuler(row.querySelector('.sheet'), state?.clips.reduce((n, c) => n + c.end - c.start, 0) ?? info.frames, info.fps);
  }
}).observe(stack);
refresh().catch(error => status(error.message));
setInterval(() => refresh().catch(error => status(error.message)), 1100);
