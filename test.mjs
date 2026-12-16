import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { uploadPrivate } from './youtube.mjs';
import { thumbnail, inspect, protect, retained, render, renderSequence, setup, silenceCuts, remainingCuts, englishSubtitleCues, isMicrophoneTrack } from './media.mjs';
import { Accounts, chat, chatText } from './accounts.mjs';
import { createCustomSetting, updateCustomSettings, customGuidance, edgeProtection } from './custom-settings.mjs';

assert.deepEqual(retained([{ start: 5, end: 9 }, { start: 4, end: 5 }], 12),
  [{ start: 0, end: 4 }, { start: 9, end: 12 }]);
assert.equal(protect({ start: 70, end: 90 }, [{ start: 5, end: 6 }], 20), false);
assert.throws(() => retained([{ start: 0, end: 12 }], 12));
assert.deepEqual(renderSequence([{ start: 4, end: 6 }], 10,
  [{ start: 4, end: 6, original: false }, { start: 0, end: 10, original: true }]),
  [{ start: 4, end: 6 }, { start: 0, end: 4 }, { start: 6, end: 10 }]);
assert.throws(() => renderSequence([], 10, [{ start: 2, end: 10, original: true }]), /Invalid timeline clip/);
const gaps = silenceCuts([{ start: 1, end: 3 }, { start: 10, end: 12 }, { start: 16, end: 17 }],
  { frames: 600, fps: 30 });
assert.deepEqual(gaps.map(({ start, end, needsReview }) => ({ start, end, needsReview })),
  [{ start: 150, end: 240, needsReview: true }]);
assert.deepEqual(remainingCuts(gaps, [{ start: 160, end: 180 }], 600).map(({ start, end }) => [start, end]),
  [[150, 160], [180, 240]]);
assert.deepEqual(silenceCuts([{ start: 1, end: 3 }, { start: 10, end: 12 }],
  { frames: 600, fps: 30 }, 3).map(({ start, end }) => [start, end]), [[180, 210]]);
const speech = [
  { start: 0, end: 1, text: 'Ready to go?' },
  { start: 1, end: 2, text: 'Sí, vamos.' },
  { start: 2, end: 3, text: 'بریم.' },
  { start: 3, end: 4, text: 'Okay, komm mit.' }
];
assert.deepEqual(englishSubtitleCues(speech, [null, 'Yes, let’s go.', 'Let’s go.', 'Come with me.']),
  [{ start: 1, end: 2, text: 'Yes, let’s go.' }, { start: 2, end: 3, text: 'Let’s go.' },
    { start: 3, end: 4, text: 'Come with me.' }]);
assert.deepEqual(englishSubtitleCues(speech.slice(0, 1), [null]), []);
assert.throws(() => englishSubtitleCues(speech, [null]), /incomplete subtitles/);
assert.equal(isMicrophoneTrack('Player Microphone'), true);
assert.equal(isMicrophoneTrack('Game + Microphone mix'), false);
assert.equal(isMicrophoneTrack('Audio 1'), false);
const openingRule = createCustomSetting({ name: 'Keep opening', description: 'Keep the first seconds of the video.',
  target: 'opening', type: 'slider', value: 10, min: 0, max: 30, step: 1 }, []);
const toggleRule = createCustomSetting({ name: 'Keep reactions', description: 'Preserve visible reactions in cut reviews.',
  target: 'cuts', type: 'checkbox', value: true }, []);
const styleRule = createCustomSetting({ name: 'Title style', description: 'Choose the subtitle style.',
  target: 'subtitles', type: 'dropdown', options: ['Direct', 'Playful'], value: 'Direct' }, []);
const rules = updateCustomSettings([openingRule, toggleRule, styleRule], {
  [openingRule.id]: 8, [toggleRule.id]: false, [styleRule.id]: 'Playful'
});
assert.deepEqual(edgeProtection(rules, { fps: 30, frames: 600 }), [{ start: 0, end: 240 }]);
assert.deepEqual(customGuidance(rules, 'cuts'), []);
assert.equal(customGuidance(rules, 'subtitles')[0].value, 'Playful');
assert.deepEqual(updateCustomSettings(rules, {}, [styleRule.id]), rules.slice(0, 2));
assert.throws(() => updateCustomSettings(rules, { [openingRule.id]: 100 }), /valid value/);
assert.throws(() => createCustomSetting({ ...openingRule, target: 'musicSeparation' }, []), /editor can apply/);

const temp = await mkdtemp(join(tmpdir(), 'video-editor-test-'));
const app = spawn(process.execPath, ['app.mjs', '--desktop'], {
  env: { ...process.env, VIDEO_EDITOR_DATA: join(temp, 'accounts'), VIDEO_EDITOR_EXPORTS: join(temp, 'exports') },
  stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true
});
app.stdin.write('start\n');
let browser;
try {
  const [chunk] = await once(app.stdout, 'data');
  const url = chunk.toString().trim();
  const require = createRequire(join(setup, 'package.json'));
  const puppeteer = require('puppeteer-core');
  const browserPath = process.env.VIDEO_EDITOR_TEST_BROWSER || join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe');
  browser = await puppeteer.launch({ executablePath: browserPath, headless: true, userDataDir: join(temp, 'browser'),
    args: ['--disable-background-networking', '--no-first-run'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1370, height: 900 });
  await page.goto(url);
  assert.equal(await page.$eval('#assistant', element => element.hidden), true);
  assert.equal(await page.$eval('#chatLogin', element => element.textContent), 'Continue with ChatGPT');
  await page.setRequestInterception(true);
  let planLimitReached = false;
  const mockQuestion = request => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/status')) return request.respond({ contentType: 'application/json',
      body: JSON.stringify({ connected: true, accounts: [], errors: {}, planLimitReached }) });
    if (path.endsWith('/chat-history')) return request.respond({ contentType: 'application/json',
      body: JSON.stringify([{ question: 'Earlier question', answer: 'Earlier answer' }]) });
    if (path.endsWith('/models')) return request.respond({ contentType: 'application/json', body: '[]' });
    if (path.endsWith('/ask')) {
      const { question, key, effort } = JSON.parse(request.postData());
      const error = key || effort !== 'low' || question !== 'Can I ask without a video?';
      return request.respond({ status: error ? 400 : 200, contentType: 'application/json',
        body: JSON.stringify(error ? { error: 'Test reply error.' } : { answer: 'Yes, you can ask questions without a video.' }) });
    }
    return request.continue();
  };
  page.on('request', mockQuestion);
  await page.waitForSelector('#assistant', { visible: true });
  assert.ok(await page.$('#assistant #model'));
  assert.ok(await page.$('#assistant #effort'));
  assert.equal(await page.$('#settingsDialog #model, #settingsDialog #effort'), null);
  await page.waitForFunction(() => document.querySelector('#messages').textContent.includes('Earlier answer'));
  assert.equal(await page.$eval('#planStatus', node => getComputedStyle(node).display), 'none');
  assert.equal(await page.$('#manageUsage'), null);
  planLimitReached = true;
  await page.waitForFunction(() => document.querySelector('#planStatus').textContent === 'Usage limit reached');
  assert.deepEqual(await page.$$eval('#effort option', nodes => nodes.map(node => node.textContent)),
    ['Model default', 'Light', 'Medium', 'High', 'Extra high', 'Max']);
  assert.equal(await page.$eval('#effort', node => node.value), 'low');
  await page.type('#prompt', 'Can I ask without a video?');
  assert.equal(await page.$('#start'), null);
  assert.equal(await page.$eval('#reviewAI', node => node.disabled), false);
  await page.click('#reviewAI');
  assert.equal(await page.$eval('#status', node => node.textContent), 'Open a video first.');
  assert.equal(await page.$eval('#send', node => node.getAttribute('aria-label')), 'Send message');
  assert.equal(await page.$eval('#send', node => node.textContent.trim()), '');
  await page.focus('#prompt');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#messages').textContent.includes('Yes, you can ask questions without a video.'));
  assert.equal(await page.$eval('#prompt', node => node.value), '');
  await page.type('#prompt', 'Try an error.');
  await page.click('#send');
  await page.waitForSelector('.message.error', { visible: true });
  assert.equal(await page.$eval('.message.error', node => node.textContent), 'Test reply error.');
  assert.equal(await page.$eval('#prompt', node => node.value), 'Try an error.');
  await page.$eval('#prompt', node => { node.value = ''; node.dispatchEvent(new Event('input')); });
  await page.setRequestInterception(false);
  page.off('request', mockQuestion);
  const fixture = join(setup, 'tool-tests', 'ffmpeg.mp4');
  const encoded = (await readFile(fixture)).toString('base64');
  const loading = await page.evaluate(encoded => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(encoded), c => c.charCodeAt(0))], 'Fixture.mp4', { type: 'video/mp4' }));
    document.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    return {
      hidden: document.querySelector('#progressOverlay').hidden,
      filename: document.querySelector('#progressTitle').textContent
    };
  }, encoded);
  assert.deepEqual(loading, { hidden: false, filename: 'Fixture.mp4' });
  await page.waitForFunction(() => document.getElementById('status').textContent === 'Video ready', { timeout: 60000 });
  assert.equal(await page.$eval('#progressOverlay', node => node.hidden), true);
  await page.waitForFunction(() => document.querySelector('#video').readyState >= 2);
  assert.equal(await page.$eval('#projectName', node => node.textContent), 'Fixture.mp4');
  await page.click('#previewSubtitles');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('need a separate microphone track'));
  assert.equal(await page.$eval('#subtitlePreview', node => node.hidden), true);
  const bounds = id => page.$eval('#' + id, node => {
    const { width, height, top } = node.getBoundingClientRect();
    return { width, height, top };
  });
  const dragDivider = async (id, x, y) => {
    const left = await page.$('#' + id);
    await left.scrollIntoView();
    const box = await left.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + x, box.y + box.height / 2 + y, { steps: 4 });
    await page.mouse.up();
  };
  const originalChat = await bounds('assistantPanel');
  const originalPreview = await bounds('previewPanel');
  const originalTimeline = await bounds('timelinePanel');
  const originalLane = await bounds('lane');
  await dragDivider('panelDivider', -110, 0);
  assert.ok((await bounds('assistantPanel')).width > originalChat.width + 90);
  assert.ok((await bounds('previewPanel')).width < originalPreview.width - 90);
  await dragDivider('timelineDivider', 0, -120);
  assert.ok((await bounds('timelinePanel')).height > originalTimeline.height + 100);
  assert.ok((await bounds('lane')).height > originalLane.height + 100);
  await page.focus('#timelineDivider');
  await page.keyboard.press('ArrowDown');
  assert.ok((await bounds('timelinePanel')).height < originalTimeline.height + 100);
  await page.click('#timelineDivider', { count: 2 });
  await page.click('#panelDivider', { count: 2 });
  assert.equal((await bounds('timelinePanel')).height, originalTimeline.height);
  assert.equal((await bounds('assistantPanel')).width, originalChat.width);

  await page.setViewport({ width: 640, height: 740 });
  const narrowChat = await bounds('assistantPanel');
  const narrowPreview = await bounds('previewPanel');
  assert.equal(narrowChat.width, narrowPreview.width);
  assert.ok(narrowChat.top > narrowPreview.top);
  assert.equal(await page.$eval('#panelDivider', node => node.getAttribute('aria-orientation')), 'horizontal');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await dragDivider('panelDivider', 0, -38);
  assert.ok((await bounds('assistantPanel')).height > narrowChat.height + 25);
  await page.setViewport({ width: 1370, height: 900 });
  await page.evaluate(() => window.scrollTo(0, 0));
  const { count, width, height, fps } = await page.evaluate(() => ({
    count: Number(document.querySelector('#scrubber').max) + 1,
    width: document.querySelector('#video').videoWidth, height: document.querySelector('#video').videoHeight,
    fps: Number(document.querySelector('#format').textContent.match(/([\d.]+) fps/)[1])
  }));
  const seekFrame = frame => page.$eval('#scrubber', (node, frame) => {
    node.value = frame;
    node.dispatchEvent(new Event('input'));
  }, frame);
  const menuAction = async id => {
    await page.focus('#sheet');
    await page.keyboard.down('Shift');
    await page.keyboard.press('F10');
    await page.keyboard.up('Shift');
    await page.waitForSelector('#timelineMenu', { visible: true });
    await page.click('#' + id);
    await page.waitForSelector('#timelineMenu', { hidden: true });
  };
  const openingLane = await (await page.$('#lane')).boundingBox();
  const openMenuAtStart = async () => {
    await page.mouse.click(openingLane.x + openingLane.width / (count * 2), openingLane.y + openingLane.height / 2, { button: 'right' });
    await page.waitForSelector('#timelineMenu', { visible: true });
  };
  await seekFrame(9);
  await openMenuAtStart();
  await page.click('#mark');
  assert.equal(await page.$eval('#copyRange', node => node.disabled), true);
  await seekFrame(5);
  await openMenuAtStart();
  await page.click('#mark');
  assert.equal(await page.$eval('#copyRange', node => node.disabled), false);
  await menuAction('copyRange');
  await seekFrame(9);
  await menuAction('mark');
  await page.click('#resetMark');
  assert.equal(await page.$('#overlays .selection'), null);
  await menuAction('mark');
  await seekFrame(12);
  await menuAction('mark');
  await page.focus('#sheet');
  await page.keyboard.press('m');
  assert.equal(await page.$eval('#copyRange', node => node.disabled), true);
  await menuAction('mark');
  assert.equal(await page.$eval('#copyRange', node => node.disabled), false);
  await page.click('#resetMark');
  assert.equal(await page.$('#overlays .selection'), null);
  assert.equal(await page.$eval('#resetMark', node => node.disabled), true);
  assert.equal(await page.$eval('#scrubber', node => node.value), '12');
  assert.equal(await page.$eval('#pasteRange', node => node.disabled), false);
  await seekFrame(9);
  await page.waitForFunction(fps => {
    const video = document.querySelector('#video');
    return !video.seeking && Math.floor(video.currentTime * fps) === 9;
  }, {}, fps);
  const timeBeforeMenu = await page.$eval('#video', node => node.currentTime);
  await openMenuAtStart();
  assert.equal(await page.$eval('#scrubber', node => Number(node.value)), 9);
  assert.equal(await page.$eval('#video', node => node.currentTime), timeBeforeMenu);
  await page.click('#pasteRange');
  assert.equal(await page.$$eval('.range.pasted', nodes => nodes.length), 1);
  assert.equal(await page.$eval('.range.pasted', node => node.style.left), '0%');
  assert.equal(await page.$eval('#scrubber', node => Number(node.max)), count + 4);
  await page.waitForFunction((fps) => {
    const video = document.querySelector('#video');
    return !video.seeking && Math.floor(video.currentTime * fps) === 5;
  }, {}, fps);
  await page.click('#video');
  await page.waitForFunction(() => !document.querySelector('#video').paused);
  await page.waitForFunction(() => Number(document.querySelector('#scrubber').value) >= 5);
  await page.click('#video');
  assert.equal(await page.$eval('#video', node => node.paused), true);
  await page.click('#export');
  await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Exported · '), { timeout: 60000 });
  const withPaste = (await page.$eval('#status', node => node.textContent)).slice('Exported · '.length);
  assert.equal(Number((await inspect(withPaste)).streams[0].nb_frames), count + 5);
  await menuAction('undo');
  assert.equal(await page.$$eval('.range.pasted', nodes => nodes.length), 0);
  await seekFrame(5);
  await menuAction('mark');
  await seekFrame(9);
  await menuAction('mark');
  await menuAction('cutRange');
  assert.equal(await page.$$eval('.range.cut', nodes => nodes.length), 1);
  await seekFrame(12);
  await menuAction('pasteRange');
  await page.waitForFunction((fps) => {
    const video = document.querySelector('#video');
    return !video.seeking && Math.floor(video.currentTime * fps) === 5;
  }, {}, fps);
  await menuAction('undo');
  await menuAction('undo');
  await seekFrame(0);
  await page.click('#next');
  assert.match(await page.$eval('#frame', node => node.textContent), /^Frame 2 /);
  await menuAction('mark');
  await page.click('#next');
  await menuAction('mark');
  await menuAction('addCut');
  assert.equal(await page.$$eval('.range.cut', items => items.length), 1);
  const lane = await (await page.$('#lane')).boundingBox();
  const point = fraction => [lane.x + lane.width * fraction, lane.y + lane.height / 2];
  const thumbs = await page.$$eval('#filmstrip img', nodes => nodes.length);
  assert.ok(thumbs > 0);
  assert.equal(await page.$eval('#filmstrip img', node => node.draggable), false);
  await page.mouse.move(...point(.15));
  assert.equal(await page.$eval('#lane', node => getComputedStyle(node).cursor), 'grab');
  await page.mouse.down();
  const start = await page.$eval('#playhead', node => parseFloat(node.style.left));
  assert.equal(await page.$eval('#lane', node => getComputedStyle(node).cursor), 'grabbing');
  await page.mouse.move(...point(.75), { steps: 8 });
  await page.mouse.up();
  assert.ok(await page.$eval('#playhead', node => parseFloat(node.style.left)) > start);
  assert.equal(await page.$eval('#lane', node => getComputedStyle(node).cursor), 'grab');
  assert.equal(await page.$$eval('#filmstrip img', nodes => nodes.length), thumbs);
  assert.equal(await page.$$eval('.range.cut', items => items.length), 1);
  assert.equal(page.url(), url);
  await page.click('#cropToggle');
  await page.click('#picture');
  assert.equal(await page.$eval('#video', node => node.paused), true);
  await page.$eval('#width', node => { node.value = Number(node.value) - 32; node.dispatchEvent(new Event('change')); });
  await page.click('#cropDone');
  const exporting = await page.evaluate(() => {
    document.querySelector('#export').click();
    const overlay = document.querySelector('#progressOverlay');
    const card = overlay.querySelector('.progressCard').getBoundingClientRect();
    return {
      visible: !overlay.hidden,
      title: document.querySelector('#progressTitle').textContent,
      phase: document.querySelector('#progressPhase').textContent,
      centered: Math.abs(card.x + card.width / 2 - innerWidth / 2) < 2 &&
        Math.abs(card.y + card.height / 2 - innerHeight / 2) < 2
    };
  });
  assert.deepEqual(exporting, { visible: true, title: 'Exporting MP4', phase: 'Preparing your MP4…', centered: true });
  await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Exported · '), { timeout: 60000 });
  assert.equal(await page.$eval('#progressOverlay', node => node.hidden), true);
  const output = (await page.$eval('#status', node => node.textContent)).slice('Exported · '.length);
  assert.match(await page.$eval('#subtitleStatus', node => node.textContent), /need a separate microphone track/);
  const result = await inspect(output);
  assert.equal(Number(result.streams[0].nb_frames), count - 2);
  assert.equal(result.streams[0].width, width - 32);
  assert.equal(result.streams[0].height, height);
  const source = await inspect(fixture);
  assert.equal(result.streams.filter(stream => stream.codec_type === 'audio').length,
    source.streams.filter(stream => stream.codec_type === 'audio').length);
  const image = await thumbnail({ video: output, fps, width: width - 32, height }, temp, 0,
    { x: 0, y: 0, width: width - 32, height }, 'TEST FRAME');
  const still = await inspect(image);
  assert.equal(still.streams[0].width, 1280);
  assert.equal(still.streams[0].height, 720);
  const first = { start: 3, end: 4, reason: 'Pause' };
  const second = { start: 5, end: 6, reason: 'Retake' };
  const third = { start: 7, end: 8, reason: 'Dead air' };
  const suggestions = [[first, second], [first, second], [first, second], [second, third], []];
  let youtubeConnected = false;
  const pendingRequests = [];
  const uploadRequests = [];
  const configImports = [];
  let youtubeSignIns = 0;
  let releaseUpload;
  let reviewPhase = '';
  let releaseReview;
  let failReview = false;
  let exportProgress = null;
  let delayedSource, signalRequest, releaseSource;
  const requested = new Promise(resolve => { signalRequest = resolve; });
  const resumeSource = new Promise(resolve => { releaseSource = resolve; });
  await page.setRequestInterception(true);
  page.on('request', async request => {
    const path = new URL(request.url()).pathname;
    if (delayedSource && path.endsWith('/media/' + delayedSource)) {
      signalRequest();
      await resumeSource;
    }
    if (path.endsWith('/finish')) {
      const payload = JSON.parse(request.postData());
      if (payload.upload) {
        uploadRequests.push(payload);
        exportProgress = { phase: 'Creating the title, description, and thumbnail…' };
        await new Promise(resolve => { releaseUpload = resolve; });
        exportProgress = null;
        if (uploadRequests.length === 1) return request.respond({ status: 400, contentType: 'application/json',
          body: JSON.stringify({ error: 'Test upload interrupted.' }) });
        return request.respond({ contentType: 'application/json', body: JSON.stringify({ title: 'Private upload test' }) });
      }
    }
    if (path.endsWith('/youtube-config')) {
      configImports.push(JSON.parse(request.postData()));
      return request.respond({ contentType: 'application/json', body: 'null' });
    }
    if (path.endsWith('/youtube-signin')) {
      return request.respond({ contentType: 'application/json', body: JSON.stringify({setup: ++youtubeSignIns === 1}) });
    }
    if (path.endsWith('/propose')) {
      const { instruction, useDefaults, effort, pending } = JSON.parse(request.postData());
      pendingRequests.push({ instruction, useDefaults, effort, pending });
      if (failReview) {
        failReview = false;
        return request.respond({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'Test review error.' }) });
      }
      if (pendingRequests.length === 1) {
        reviewPhase = 'Transcribing speech locally…';
        await new Promise(resolve => { releaseReview = resolve; });
        reviewPhase = '';
      }
    }
    const mock = path.endsWith('/status')
      ? { connected: true, accounts: [], errors: {},
        youtube: youtubeConnected, busy: exportProgress?.phase || reviewPhase, exportProgress }
      : path.endsWith('/models')
        ? [{ slug: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
          { slug: 'test-model', name: 'Test Model', efforts: [] }]
          : path.endsWith('/propose')
            ? { answer: 'Here are suggested cuts.', cuts: suggestions.shift() }
            : path.endsWith('/ask')
              ? { answer: 'Use Review AI cuts.', editRequested: true }
              : null;
    if (mock) request.respond({ contentType: 'application/json', body: JSON.stringify(mock) });
    else request.continue();
  });
  await page.waitForSelector('#assistant', { visible: true });
  await page.waitForSelector('#model option[value="test-model"]');
  await page.select('#model', 'test-model');
  assert.equal(await page.$eval('#effort', node => node.disabled), true);
  assert.equal(await page.$eval('#effort', node => node.value), '');
  await page.select('#model', 'gpt-6.2-sol');
  await page.select('#effort', 'high');
  assert.equal(await page.$('#youtubeConfig'), null);
  assert.equal(await page.$('#googleFile'), null);
  await page.click('#youtubeLogin');
  await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Google Cloud opened.'));
  assert.equal(configImports.length, 0);
  const mockCredentials = { installed: { client_id: 'drag-test.apps.googleusercontent.com' } };
  await page.$eval('#youtubePanel', (panel, data) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([JSON.stringify(data)], 'credentials.json', { type: 'application/json' }));
    panel.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, mockCredentials);
  await page.waitForFunction(() => !document.querySelector('#youtubeLogin').disabled &&
    document.querySelector('#status').textContent === '');
  assert.deepEqual(configImports, [mockCredentials]);
  assert.equal(youtubeSignIns, 2);
  youtubeConnected = true;
  assert.equal(await page.$eval('#prompt', node => node.value), '');
  assert.equal(await page.$eval('#reviewAI', node => node.textContent), 'Review AI cuts');
  assert.equal(await page.$eval('#reviewAI', node => node.disabled), false);
  await page.click('#reviewAI');
  await page.waitForSelector('#progressOverlay', { visible: true });
  assert.equal(await page.$eval('#progressTitle', node => node.textContent), 'Reviewing AI cuts');
  assert.equal(await page.$eval('#progressBar', node => node.hasAttribute('value')), false);
  await page.waitForFunction(() => document.querySelector('#progressPhase').textContent === 'Transcribing speech locally…');
  reviewPhase = 'ChatGPT is preparing cut suggestions…';
  await page.waitForFunction(() => document.querySelector('#progressPhase').textContent === 'ChatGPT is preparing cut suggestions…');
  releaseReview();
  await page.waitForSelector('.proposal', { visible: true });
  assert.equal(await page.$eval('#progressOverlay', node => node.hidden), true);
  assert.equal(await page.$$eval('.range.cut', items => items.length), 1);
  assert.equal(await page.$$eval('.proposalRange', items => items.length), 2);
  const reviewReady = () => page.waitForFunction(() => {
    return !document.querySelector('#export').disabled;
  });
  const rerunReview = async () => {
    const response = page.waitForResponse(item => item.url().endsWith('/propose'));
    await page.click('#reviewAI');
    await response;
    await reviewReady();
    assert.equal(await page.$$eval('.proposal', items => items.length), 2);
  };
  await reviewReady();
  await page.click('#previewCuts');
  await reviewReady();
  await rerunReview();
  await page.click('#discard');
  assert.equal(await page.$$eval('.proposal', items => items.length), 0);
  await reviewReady();
  await rerunReview();
  await page.click('.proposal:nth-child(2) input');
  await page.type('#prompt', 'Find one more cut.');
  await page.click('#send');
  await page.waitForFunction(() => document.querySelector('#prompt').value === '' &&
    !document.querySelector('#export').disabled);
  const defaultReview = { instruction: '', useDefaults: true, effort: 'high', pending: [] };
  assert.deepEqual(pendingRequests, [defaultReview, defaultReview, defaultReview]);
  await page.click('#reviewAI');
  await page.waitForFunction(() => document.querySelectorAll('.proposal').length === 3);
  assert.deepEqual(pendingRequests, [
    defaultReview, defaultReview, defaultReview,
    { instruction: 'Find one more cut.', useDefaults: false, effort: 'high',
      pending: [{ start: 3, end: 4 }, { start: 5, end: 6 }] }
  ]);
  assert.equal(await page.$eval('.proposal:nth-child(2) input', node => node.checked), false);
  assert.equal(await page.$$eval('.proposalRange', items => items.length), 2);
  assert.equal(await page.$eval('#selectAllCuts', node => node.indeterminate), true);
  await page.click('#selectAllCuts');
  assert.equal(await page.$$eval('.proposal input:checked', items => items.length), 3);
  await page.click('#selectAllCuts');
  assert.equal(await page.$$eval('.proposal input:checked', items => items.length), 0);
  assert.equal(await page.$eval('#approve', node => node.disabled), true);
  await page.click('#selectAllCuts');
  await page.click('.proposal:nth-child(2) input');
  assert.equal(await page.$eval('#selectAllCuts', node => node.indeterminate), true);
  await page.click('#previewCuts');
  assert.equal(await page.$$eval('.range.cut', items => items.length), 1);
  const approvalProgress = await page.evaluate(() => {
    const scrubber = document.querySelector('#scrubber');
    scrubber.value = '3';
    scrubber.dispatchEvent(new Event('input'));
    document.querySelector('#approve').click();
    return {
      visible: !document.querySelector('#progressOverlay').hidden,
      title: document.querySelector('#progressTitle').textContent,
      phase: document.querySelector('#progressPhase').textContent
    };
  });
  assert.deepEqual(approvalProgress, { visible: true, title: 'Applying 2 cuts', phase: 'Updating the timeline…' });
  await page.waitForFunction(() => document.querySelector('#status').textContent === '2 cuts applied. Preview ready.' &&
    !document.querySelector('#export').disabled);
  assert.equal(await page.$eval('#progressOverlay', node => node.hidden), true);
  assert.match(await page.$eval('#frame', node => node.textContent), /^Frame 5 /);
  assert.equal(await page.$$eval('.range.cut', items => items.length), 3);
  assert.equal(await page.$$eval('.proposal', items => items.length), 1);
  assert.equal(await page.$$eval('.proposalRange', items => items.length), 0);

  await seekFrame(15);
  await menuAction('mark');
  await seekFrame(17);
  await menuAction('mark');
  await menuAction('addCut');
  assert.equal(await page.$$eval('.range.cut', items => items.length), 4);
  assert.equal(await page.$eval('#cutCount', node => node.textContent), '4 applied');
  await page.$eval('#captions', node => { node.checked = false; });
  const exportMultiple = async () => {
    await page.click('#export');
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Exported · '), { timeout: 60000 });
    const file = (await page.$eval('#status', node => node.textContent)).slice('Exported · '.length);
    const { streams } = await inspect(file);
    const keptFrames = count - 7;
    assert.equal(Number(streams[0].nb_frames), keptFrames);
    assert.equal(Number(streams[0].start_time), 0);
    assert.ok(Math.abs(Number(streams[0].duration) - keptFrames / fps) < .001);
    assert.ok(Math.abs(Number(streams[1].duration) - keptFrames / fps) < .001);
    return file;
  };
  const fullVolume = await exportMultiple();
  await page.$eval('#volume', node => { node.value = '25'; node.dispatchEvent(new Event('input')); });
  assert.equal(await page.$eval('#video', node => node.volume), .25);
  assert.equal(await page.$eval('#volumeValue', node => node.textContent), '25%');
  const reducedVolume = await exportMultiple();
  assert.notEqual(reducedVolume, fullVolume);
  const tools = join(setup, 'tools', 'ffmpeg');
  const [build] = await readdir(tools);
  const ffmpeg = join(tools, build, 'bin', 'ffmpeg.exe');
  const captionFolder = join(temp, 'caption render');
  await mkdir(captionFolder);
  const black = join(captionFolder, 'black.mp4');
  const blackSource = spawnSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=black:s=320x180:r=10:d=12',
    '-c:v', 'libx264', black], { windowsHide: true, encoding: 'utf8' });
  assert.equal(blackSource.status, 0, blackSource.stderr);
  const captioned = await render({ video: black, fps: 10, frames: 30, width: 320, height: 180, tracks: [] },
    captionFolder, retained([{ start: 5, end: 15 }], 30), { x: 0, y: 0, width: 320, height: 180 },
    [{ start: 2, end: 2.8, text: 'Player subtitle' }], 100, null, undefined, '#ff0000');
  assert.match(await readFile(join(captionFolder, 'captions.srt'), 'utf8'), /00:00:01,000 --> 00:00:01,800/);
  const hasRedSubtitle = time => {
    const result = spawnSync(ffmpeg, ['-loglevel', 'error', '-ss', time, '-i', captioned, '-frames:v', '1',
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { windowsHide: true });
    assert.equal(result.status, 0, result.stderr.toString());
    assert.equal(result.stdout.length, 320 * 180 * 3);
    return result.stdout.some((value, i, rgb) => i % 3 === 0 && value > 150 && rgb[i + 1] < 60 && rgb[i + 2] < 60);
  };
  assert.equal(hasRedSubtitle('0.2'), false);
  assert.equal(hasRedSubtitle('1.2'), true);
  const meanVolume = file => {
    const result = spawnSync(ffmpeg, ['-hide_banner', '-i', file, '-vn', '-af', 'volumedetect', '-f', 'null', 'NUL'],
      { encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0);
    return Number(result.stderr.match(/mean_volume: (-?[\d.]+) dB/)[1]);
  };
  const reduction = meanVolume(fullVolume) - meanVolume(reducedVolume);
  assert.ok(reduction > 10 && reduction < 14, `Expected 25% volume to reduce the audio by about 12 dB, got ${reduction} dB.`);
  assert.equal(await page.$$eval('.proposal', items => items.length), 1);
  await page.click('.proposal input');
  await page.click('#approve');
  await page.waitForFunction(() => document.querySelector('#status').textContent === '1 cut applied. Preview ready.' &&
    !document.querySelector('#next').disabled);
  assert.equal(await page.$$eval('.range.cut', items => items.length), 5);
  assert.equal(await page.$$eval('.proposal', items => items.length), 0);
  await page.click('#next');
  await menuAction('mark');
  await page.$eval('#zoom', node => { node.value = '10'; node.dispatchEvent(new Event('input')); });
  await page.click('#resetTimeline');
  assert.equal(await page.$$eval('.range', items => items.length), 0);
  assert.match(await page.$eval('#frame', node => node.textContent), /^Frame 1 /);
  assert.equal(await page.$eval('#zoom', node => node.value), '1');
  assert.equal(await page.$eval('#width', node => Number(node.value)), width - 32);
  await menuAction('undo');
  assert.equal(await page.$$eval('.range.cut', items => items.length), 5);
  failReview = true;
  await page.click('#reviewAI');
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'Test review error.' &&
    !document.querySelector('#export').disabled);
  assert.equal(await page.$eval('#reviewAI', node => node.disabled), false);
  await page.click('#reviewAI');
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'No cuts were proposed.');

  const musicFile = join(temp, 'Background test.wav');
  const generated = spawnSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=1900:duration=0.25', musicFile],
    { windowsHide: true, encoding: 'utf8' });
  assert.equal(generated.status, 0, generated.stderr);
  await page.click('#openSettings');
  await page.waitForSelector('#settingsDialog[open]', { visible: true });
  const setNumber = (id, value) => page.$eval('#' + id, (node, next) => { node.value = next; }, value);
  await setNumber('speechBuffer', '3');
  await setNumber('settingsVolume', '0');
  await setNumber('musicVolume', '35');
  await page.$eval('#captionColor', node => { node.value = '#ff0000'; });
  const musicPicker = await page.$('#musicFile');
  await musicPicker.uploadFile(musicFile);
  await page.waitForFunction(() => document.querySelector('#musicName').textContent === 'Background test.wav' &&
    !document.querySelector('#saveSettings').disabled);
  await page.click('#saveSettings');
  await page.waitForFunction(() => !document.querySelector('#settingsDialog').open && !document.querySelector('#export').disabled);
  assert.equal(await page.$eval('#video', node => node.volume), 0);
  const stored = new Accounts(join(temp, 'accounts'));
  await stored.load();
  assert.equal(stored.data.editorSettings.speechBuffer, 3);
  assert.equal(stored.data.editorSettings.musicVolume, 35);
  assert.equal(stored.data.editorSettings.captionColor, '#ff0000');
  assert.equal(await page.$eval('#subtitlePreview', node => getComputedStyle(node).color), 'rgb(255, 0, 0)');
  assert.equal(stored.data.editorSettings.volume, 0);
  assert.equal(stored.data.editorSettings.model, 'gpt-6.2-sol');
  assert.equal(stored.data.editorSettings.effort, 'high');
  await page.click('#export');
  await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Exported · '), { timeout: 60000 });
  const withMusic = (await page.$eval('#status', node => node.textContent)).slice('Exported · '.length);
  const musicOutput = (await inspect(withMusic)).streams;
  assert.equal(musicOutput.filter(stream => stream.codec_type === 'audio').length, 1);
  assert.ok(Number(musicOutput[1].duration) > .5);
  assert.ok(meanVolume(withMusic) > -40);
  await page.click('#openSettings');
  await page.click('#removeMusic');
  await page.waitForFunction(() => document.querySelector('#musicName').textContent === 'No music added' &&
    !document.querySelector('#saveSettings').disabled);
  await page.click('#saveSettings');
  await page.waitForFunction(() => !document.querySelector('#settingsDialog').open);

  async function colorClip(color) {
    const file = join(temp, color + '.mp4');
    const result = spawnSync(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i',
      'color=' + color + ':s=320x180:r=10:d=12', '-c:v', 'libx264', file], { windowsHide: true });
    assert.equal(result.status, 0, result.stderr.toString());
    return (await readFile(file)).toString('base64');
  }
  await page.evaluate((encoded, blue) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(encoded), c => c.charCodeAt(0))], 'Preview jumps.mp4', { type: 'video/mp4' }));
    data.items.add(new File([Uint8Array.from(atob(blue), c => c.charCodeAt(0))], 'Third.mp4', { type: 'video/mp4' }));
    document.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  }, await colorClip('red'), await colorClip('blue'));
  await page.waitForFunction(() => document.querySelector('#projectName').textContent === 'Preview jumps.mp4' &&
    document.querySelector('#video').readyState >= 2 && !document.querySelector('#forwardFive').disabled);
  const previewFrame = () => page.$eval('#scrubber', node => Number(node.value));
  await seekFrame(15);
  await page.click('#forwardFive');
  assert.equal(await previewFrame(), 65);
  await page.click('#backFive');
  assert.equal(await previewFrame(), 15);
  await page.click('#backFive');
  assert.equal(await previewFrame(), 0);
  await seekFrame(100);
  await page.click('#forwardFive');
  assert.equal(await previewFrame(), 119);
  assert.equal(await page.$eval('#video', node => node.paused), true);
  await seekFrame(15);
  await page.click('#play');
  await page.waitForFunction(() => !document.querySelector('#video').paused);
  await page.click('#forwardFive');
  await page.waitForFunction(() => {
    const video = document.querySelector('#video');
    return !video.paused && !video.seeking && video.currentTime >= 6.5;
  });
  await page.click('#backFive');
  await page.waitForFunction(() => {
    const video = document.querySelector('#video');
    return !video.paused && !video.seeking && video.currentTime < 4;
  });
  await page.click('#play');

  const keys = await page.$$eval('#timelineStack .tracks', rows => rows.map(row => row.dataset.key));
  assert.equal(keys.length, 3);
  const selectTimeline = index => page.click('#timelineStack .tracks:nth-child(' + (index + 1) + ') button');
  assert.equal(await page.$$eval('.tracks .filmstrip', strips => strips.every(strip => strip.querySelector('img') && strip.clientHeight > 0)), true);
  await page.click('.tracks:nth-child(3) .lane');
  assert.equal(await page.$eval('#video', node => node.dataset.source), keys[2]);
  await page.click('.tracks:nth-child(2) .lane', { button: 'right' });
  await page.waitForSelector('#timelineMenu', { visible: true });
  assert.equal(await page.$eval('#video', node => node.dataset.source), keys[1]);
  await page.keyboard.press('Escape');
  await seekFrame(10);
  await menuAction('mark');
  await seekFrame(19);
  await menuAction('mark');
  await menuAction('copyRange');
  await selectTimeline(0);
  await page.click('#resetTimeline');
  await menuAction('pasteRange');
  assert.equal(await page.$eval('#video', node => node.dataset.source), keys[1]);
  await page.waitForFunction(() => document.querySelector('#video').readyState >= 2);
  await page.click('#play');
  await page.waitForFunction(key => {
    const v = document.querySelector('#video');
    return v.dataset.source === key && !v.paused && v.currentTime > .05;
  }, { timeout: 6000 }, keys[0]);
  await page.$eval('#video', node => node.pause());
  await seekFrame(Math.round(fps) + 1);
  assert.equal(await page.$eval('#video', node => node.dataset.source), keys[0]);
  await selectTimeline(1);
  assert.equal(await previewFrame(), 19);
  const exportMain = async () => {
    await page.click('#export');
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Exported · '), { timeout: 60000 });
    const file = await page.$eval('#status', n => n.textContent.slice('Exported · '.length));
    return (await inspect(file)).streams;
  };
  assert.equal(uploadRequests.length, 0);
  assert.equal(await page.$eval('#uploadPrivate', node => node.textContent), 'Upload privately');
  await page.click('#uploadPrivate');
  await page.waitForFunction(() => document.querySelector('#progressPhase').textContent === 'Creating the title, description, and thumbnail…');
  assert.equal(await page.$eval('#progressTitle', node => node.textContent), 'Exporting and uploading privately');
  exportProgress = { phase: 'Uploading privately to YouTube…', fraction: .62 };
  await page.waitForFunction(() => document.querySelector('#progressPhase').textContent === 'Uploading privately to YouTube…' &&
    document.querySelector('#progressPercent').textContent === '62%');
  releaseUpload();
  await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Test upload interrupted.') &&
    !document.querySelector('#export').disabled);
  assert.equal(await page.$eval('#uploadPrivate', node => node.disabled), false);
  await page.click('#uploadPrivate');
  await page.waitForFunction(() => document.querySelector('#progressPhase').textContent === 'Creating the title, description, and thumbnail…');
  releaseUpload();
  await page.waitForFunction(() => document.querySelector('#status').textContent === 'Uploaded privately · Private upload test');
  assert.equal(await page.$eval('#progressOverlay', node => node.hidden), true);
  assert.equal(uploadRequests.length, 2);
  assert.deepEqual(uploadRequests[0], uploadRequests[1]);
  assert.equal(uploadRequests[0].key, keys[0]);
  assert.ok(uploadRequests[0].clips.some(clip => clip.sourceKey === keys[1]));
  await selectTimeline(1);
  const joined = await exportMain();
  assert.equal(Number(joined[0].nb_frames), count + Math.round(fps));
  assert.equal(joined[1].codec_type, 'audio');
  await menuAction('undo');
  await menuAction('copyAll');
  await selectTimeline(1);
  await page.click('#makeMain');
  await page.waitForFunction(() => document.querySelector('#makeMain').hidden && !document.querySelector('#export').disabled);
  await seekFrame(0);
  await menuAction('pasteRange');
  const reversed = await exportMain();
  assert.equal(Number(reversed[0].nb_frames), 120 + Math.round(count * 10 / fps));
  assert.equal(reversed[1].codec_type, 'audio');

  // Insert half a second of blue inside red and check both boundaries.
  await menuAction('undo');
  await selectTimeline(2);
  await seekFrame(10);
  await menuAction('mark');
  await seekFrame(14);
  await menuAction('mark');
  await menuAction('copyRange');
  await selectTimeline(1);
  await seekFrame(5);
  await menuAction('pasteRange');
  await seekFrame(0);
  await page.waitForFunction(() => [...document.querySelectorAll('#picture video')].every(v => v.readyState >= 2 && !v.seeking));
  const colors = await page.evaluate(async () => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const sequence = [];
    document.querySelector('#play').click();
    const start = performance.now();
    while (performance.now() - start < 2000) {
      await new Promise(requestAnimationFrame);
      const visible = [...document.querySelectorAll('#picture video')].filter(v => getComputedStyle(v).opacity === '1');
      ctx.clearRect(0, 0, 1, 1);
      if (visible.length === 1) ctx.drawImage(visible[0], 0, 0, 1, 1);
      const [r, , b] = ctx.getImageData(0, 0, 1, 1).data;
      const color = r > 160 ? 'red' : b > 160 ? 'blue' : 'blank';
      if (sequence.at(-1) !== color) sequence.push(color);
    }
    document.querySelector('#video').pause();
    return sequence;
  });
  assert.deepEqual(colors, ['red', 'blue', 'red']);
  await exportMain();
  const colorFile = await page.$eval('#status', n => n.textContent.slice('Exported · '.length));
  const pixels = spawnSync(ffmpeg, ['-loglevel', 'error', '-i', colorFile, '-vf', 'scale=1:1',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { windowsHide: true });
  assert.equal(pixels.status, 0, pixels.stderr.toString());
  assert.equal(pixels.stdout.length, 125 * 3);
  for (let i = 0; i < 125; i++) assert.ok(pixels.stdout[i * 3 + (i >= 5 && i < 10 ? 2 : 0)] > 160, 'frame ' + i);

  await page.setCacheEnabled(false);
  await selectTimeline(0);
  await page.waitForFunction(() => document.querySelector('#video').style.opacity === '1');
  delayedSource = keys[2];
  await selectTimeline(2);
  await Promise.race([requested, new Promise((_, reject) => setTimeout(() => reject(new Error('Missing media request')), 5000).unref())]);
  assert.equal(await page.$eval('#video', v => v.readyState), 0);
  assert.equal(await page.$eval('#picture video:not(#video)', v => v.style.opacity === '1' && v.readyState >= 2), true);
  delayedSource = null;
  releaseSource();
  await page.waitForFunction(() => document.querySelector('#video').style.opacity === '1');

  const auth = new Accounts(join(temp, 'vault'));
  await auth.load();
  const setupResult = await auth.begin('youtube', new URL(url).origin, undefined, address => {
    assert.equal(address, 'https://console.cloud.google.com/apis/credentials');
  });
  assert.deepEqual(setupResult, { setup: true });
  assert.equal(auth.status().youtubePending, false);
  assert.match(auth.data.host, /^urn:uuid:[0-9a-f-]{36}$/);
  const legacyHost = auth.data.host.slice('urn:uuid:'.length);
  auth.data.host = legacyHost;
  await auth.configureGoogle({ installed: { client_id: 'test.apps.googleusercontent.com', client_secret: 'test-secret' } });
  assert.doesNotMatch(await readFile(join(temp, 'vault', 'accounts.dpapi'), 'utf8'), /test-secret/);
  const reopened = new Accounts(join(temp, 'vault'));
  await reopened.load();
  assert.equal(reopened.status().googleConfigured, true);
  await reopened.begin('youtube', new URL(url).origin, undefined, address => {
    const authorize = new URL(address);
    assert.equal(authorize.origin, 'https://accounts.google.com');
    assert.equal(authorize.searchParams.get('scope'), 'https://www.googleapis.com/auth/youtube.upload');
  });
  await reopened.begin('openai', new URL(url).origin, undefined, address => {
    assert.equal(new URL(address).searchParams.get('ext_agent_host_id'), `urn:uuid:${legacyHost}`);
  });
  const relaunch = new Accounts(join(temp, 'vault'));
  await relaunch.load();
  assert.equal(relaunch.data.host, `urn:uuid:${legacyHost}`);

  const originalFetch = globalThis.fetch;
  const sse = (...events) => new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join(''),
    { headers: { 'content-type': 'text/event-stream' } });
  try {
    const scope = 'chatgpt.tokens.use.direct';
    relaunch.data.active = 'mock-client';
    relaunch.data.openai = [{ client: 'mock-client', access_token: 'expired', refresh_token: 'test-refresh',
      scope, expires: Date.now() - 1000 }];
    let renewals = 0;
    globalThis.fetch = async (url, options) => {
      if (url.endsWith('/oauth/token')) {
        renewals++;
        return Response.json({ access_token: 'renewed-test-token', expires_in: 3600 });
      }
      assert.match(url, /\/v1\/models$/);
      assert.equal(options.headers.authorization, 'Bearer renewed-test-token');
      return Response.json({ models: [
        { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol', visibility: 'list' },
        { slug: 'gpt-6.2-astra', display_name: 'GPT-6.2 Astra', visibility: 'list' },
        { slug: 'hidden-test', visibility: 'hidden' }
      ] });
    };
    const [available, renewed] = await Promise.all([relaunch.models(), relaunch.token('openai')]);
    assert.deepEqual(available.map(model => model.slug), ['gpt-6.2-sol', 'gpt-6.2-astra']);
    assert.equal(renewed, 'renewed-test-token');
    assert.equal(renewals, 1);
    await relaunch.recordChat('mock-client', 'Saved question', 'Saved answer');
    const savedChat = new Accounts(join(temp, 'vault'));
    await savedChat.load();
    assert.deepEqual(savedChat.chatHistory(), [{ question: 'Saved question', answer: 'Saved answer' }]);
    savedChat.data.active = 'other-client';
    assert.deepEqual(savedChat.chatHistory(), []);

    globalThis.fetch = async (url, options) => {
      const input = JSON.parse(options.body);
      assert.equal(input.stream, true);
      assert.deepEqual(input.reasoning, { effort: 'xhigh' });
      return sse({ type: 'response.completed', response: {
        usage: { total_tokens: 123 },
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'An ordinary reply.' }] }]
      } });
    };
    assert.equal(await chatText('test', 'gpt-6.2-sol', 'Answer normally.', [], 'xhigh'), 'An ordinary reply.');
    await assert.rejects(chatText('test', 'test-model', 'Answer normally.', [], 'high'), /supported by the selected model/);
    globalThis.fetch = async () => sse(
      { type: 'response.output_text.delta', delta: '{"message":' },
      { type: 'response.output_text.delta', delta: '"Cut ready","cuts":[]}' },
      { type: 'response.completed' });
    assert.deepEqual(await chat('test', 'test-model', 'Return edit JSON.', []), { message: 'Cut ready', cuts: [] });
  } finally { globalThis.fetch = originalFetch; }
  let inserted = 0, custom = 0;
  globalThis.fetch = async (url, options) => {
    if (url.includes('/videos?') && options.method === 'POST') {
      inserted++;
      assert.equal(JSON.parse(options.body).status.privacyStatus, 'private');
      return new Response(null, { headers: { location: 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=test' } });
    }
    if (url.includes('upload_id=test')) return Response.json({ id: 'TEST_VIDEO' });
    assert.match(url, /thumbnails\/set/);
    custom++;
    return custom === 1 ? Response.json({ error: { message: 'Test failure' } }, { status: 403 }) : Response.json({});
  };
  try {
    const job = { export: output, thumbnail: image, title: 'Test', description: 'Test private upload' };
    await assert.rejects(uploadPrivate('test', job, () => {}), /video is private/);
    assert.match(await uploadPrivate('test', job, () => {}), /TEST_VIDEO/);
    assert.equal(inserted, 1);
    assert.equal(custom, 2);
  } finally { globalThis.fetch = originalFetch; }
  await page.close();
  const stopped = once(app, 'exit', { signal: AbortSignal.timeout(18000) });
  app.stdin.end();
  assert.deepEqual(await stopped, [0, null]);
  console.log('Passed: multi-video copy, playback and main export, chat reply and visible errors, drag-to-scrub, multiple-cut approval and frame-exact MP4 export, preview and export volume, crop, sign-in setup, private YouTube upload and thumbnail retry, desktop shutdown.');
} finally {
  if (browser) await browser.close();
  if (app.exitCode === null && app.signalCode === null) {
    const exited = once(app, 'exit');
    app.kill();
    await exited.catch(() => {});
  }
  await rm(temp, { force: true, recursive: true, maxRetries: 5 });
}
