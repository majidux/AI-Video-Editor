import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readdirSync } from 'node:fs';
import { copyFile, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { visibleRanges } from './timeline.mjs';

const root = dirname(fileURLToPath(import.meta.url));
export const setup = resolve(process.env.VIDEO_EDITOR_TOOLS || join(root, '..', 'AI Video Editor'));
const ffmpegRoot = join(setup, 'tools', 'ffmpeg');
const bundled = existsSync(ffmpegRoot)
  ? readdirSync(ffmpegRoot).map(folder => join(ffmpegRoot, folder, 'bin')).find(bin => existsSync(join(bin, 'ffmpeg.exe')))
  : null;
const ffmpeg = process.env.FFMPEG_PATH || (bundled ? join(bundled, 'ffmpeg.exe') : 'ffmpeg');
const ffprobe = process.env.FFPROBE_PATH || (bundled ? join(bundled, 'ffprobe.exe') : 'ffprobe');

export async function inspect(file) {
  const { stdout } = await promisify(execFile)(ffprobe, [
    '-v', 'error', '-show_streams', '-show_format', '-of', 'json', file
  ], { windowsHide: true });
  return JSON.parse(stdout);
}

function run(program, args, { onLine, ...options } = {}) {
  return new Promise((resolve, reject) => {
    const process = spawn(program, args, { windowsHide: true, stdio: ['ignore', onLine ? 'pipe' : 'ignore', 'pipe'], ...options });
    let diagnostic = '';
    process.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-6000); });
    if (onLine) createInterface({ input: process.stdout }).on('line', onLine);
    process.on('error', reject);
    process.on('close', code => code === 0 ? resolve() : reject(new Error(diagnostic.trim() || `Process exited with code ${code}`)));
  });
}

const encode = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p'];
const ff = (args, options) => run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args], options);
const audio = ['-c:a', 'aac', '-b:a', '192k'];
const progressArgs = ['-progress', 'pipe:1', '-nostats'];

function ffmpegProgress(duration, report) {
  return line => {
    if (line === 'progress=end') report(1);
    else if (line.startsWith('out_time_us=') && duration > 0) {
      const time = Number(line.slice('out_time_us='.length));
      if (Number.isFinite(time)) report(Math.max(0, Math.min(.99, time / (duration * 1e6))));
    }
  };
}

export async function prepare(file, folder, progress = () => {}) {
  const original = await inspect(file);
  const source = original.streams.find(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  if (!source) throw new Error('Choose a file containing video.');
  const rate = [source.avg_frame_rate, source.r_frame_rate, '30/1'].find(value => {
    const [n, d] = (value || '').split('/').map(Number);
    return n / d >= 1 && n / d <= 240;
  });
  const [numerator, denominator] = rate.split('/').map(Number);
  const filters = [`fps=${rate}`, 'scale=trunc(iw/2)*2:trunc(ih/2)*2', 'setsar=1'];
  if (['smpte2084', 'arib-std-b67'].includes(source.color_transfer)) {
    filters.unshift('zscale=t=linear:npl=100', 'format=gbrpf32le', 'zscale=p=bt709', 'tonemap=hable', 'zscale=t=bt709:m=bt709:r=tv');
  }
  const video = join(folder, 'timeline.mp4');
  const duration = Number(source.duration) || Number(original.format.duration);
  const audioTracks = original.streams.filter(stream => stream.codec_type === 'audio');
  const previewAudio = audioTracks.flatMap((track, i) => track.codec_name === 'aac'
    ? [`-c:a:${i}`, 'copy'] : [`-c:a:${i}`, 'aac', `-b:a:${i}`, '192k']);
  await ff([...progressArgs, '-i', file, '-map', `0:${source.index}`, '-map', '0:a?', '-map_chapters', '-1',
    '-vf', filters.join(','), ...encode, ...previewAudio, '-movflags', '+faststart', video],
  { onLine: ffmpegProgress(duration, progress) });
  const { streams } = await inspect(video);
  const main = streams[0];
  const frames = Number(main.nb_frames);
  if (!Number.isSafeInteger(frames) || frames < 1) throw new Error('The video contains no editable frames.');
  return {
    folder, video, frames, rate, fps: numerator / denominator,
    width: main.width, height: main.height,
    obsTrackTwo: audioTracks[0]?.tags?.name === 'simple_aac_recording0' &&
      audioTracks[1]?.tags?.name === 'simple_aac_recording1',
    tracks: audioTracks.map((track, i) =>
      [track.tags?.title, track.tags?.name, track.tags?.handler_name].find(name =>
        name && !/^(?:soundhandler|simple_aac_recording\d+)$/i.test(name)) || `Audio ${i + 1}`)
  };
}

export function isMicrophoneTrack(name = '') {
  return /\b(?:mic|microphone)\b/i.test(name) && !/\b(?:mix|mixed|game|desktop|combined|all)\b/i.test(name);
}

export function ranges(items, length) {
  const sorted = items.map(({ start, end }) => {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > length || end <= start) {
      throw new Error('A cut is outside the timeline or has no duration.');
    }
    return { start, end };
  }).sort((a, b) => a.start - b.start);
  const merged = [];
  for (const cut of sorted) {
    const last = merged.at(-1);
    if (last && last.end >= cut.start) last.end = Math.max(last.end, cut.end);
    else merged.push(cut);
  }
  return merged;
}

export function retained(cuts, frames) {
  const result = visibleRanges(0, frames, ranges(cuts, frames));
  if (!result.length) throw new Error('Keep at least one frame in the edit.');
  return result;
}

export function renderSequence(cuts, frames, clips, sources = new Map(), fps) {
  if (clips === undefined) return retained(cuts, frames);
  if (!Array.isArray(clips)) throw new Error('Invalid timeline clips.');
  let originalEnd = 0;
  for (const clip of clips) {
    let limit = frames;
    if (clip?.sourceKey !== undefined) {
      const source = sources.get(clip.sourceKey);
      if (!source || clip.original) throw new Error('Invalid timeline source.');
      limit = Math.max(1, Math.round(source.frames * fps / source.fps));
    }
    if (!clip || typeof clip.original !== 'boolean' || !Number.isInteger(clip.start) ||
      !Number.isInteger(clip.end) || clip.start < 0 || clip.end > limit || clip.start >= clip.end ||
      (clip.original && clip.start !== originalEnd)) throw new Error('Invalid timeline clip.');
    if (clip.original) originalEnd = clip.end;
  }
  if (originalEnd !== frames) throw new Error('The original timeline is incomplete.');
  const sequence = clips.flatMap(({ start, end, original, sourceKey }) =>
    original ? visibleRanges(start, end, cuts) : [sourceKey ? { start, end, sourceKey } : { start, end }]);
  if (!sequence.length) throw new Error('Keep at least one frame in the edit.');
  return sequence;
}
export function protect(cut, speech, fps, buffer = 2) {
  return !speech.some(part => cut.end > Math.floor((part.start - buffer) * fps) && cut.start < Math.ceil((part.end + buffer) * fps));
}

export async function savedReview(file, name, project, progress = () => {}) {
  const empty = { cuts: [], subtitles: [] };
  const stem = basename(name, extname(name));
  if (name !== basename(name) || !stem || stem === '.' || stem === '..') return empty;
  const reference = join(setup, 'raw', name);
  const folder = join(setup, 'analysis', stem);
  const read = async filename => JSON.parse((await readFile(join(folder, filename), 'utf8')).replace(/^\uFEFF/, ''));
  try {
    const edl = await read('edl.json');
    const probe = await read('source-probe.json');
    if (typeof edl.source !== 'string' || resolve(edl.source).toLowerCase() !== reference.toLowerCase() ||
      !Number.isFinite(edl.source_duration) ||
      Math.abs(edl.source_duration - project.frames / project.fps) > 2 / project.fps ||
      Number(probe.format?.size) !== (await stat(file)).size) return empty;
    let original = reference;
    if (!existsSync(original)) {
      original = join(setup, '..', 'Recording', 'OBS', name);
      if (!existsSync(original)) return empty;
      const actual = await inspect(original);
      const { filename: _saved, ...savedFormat } = probe.format;
      const { filename: _actual, ...actualFormat } = actual.format;
      if (!isDeepStrictEqual(actualFormat, savedFormat) || !isDeepStrictEqual(actual.streams, probe.streams)) return empty;
    }
    if (Number(probe.format.size) !== (await stat(original)).size) return empty;
    if (resolve(file).toLowerCase() !== original.toLowerCase()) {
      progress('Matching this video to its saved review…');
      const digest = async path => {
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(path)) hash.update(chunk);
        return hash.digest('hex');
      };
      if (await digest(file) !== await digest(original)) return empty;
    }
    const savedCues = await read('caption-cues.json').catch(() => null);
    const subtitles = Array.isArray(savedCues) ? savedCues.flatMap(cue => {
      const { source_start: start, source_end: end, text } = cue || {};
      return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start &&
        end <= edl.source_duration + .001 && typeof text === 'string' && text.trim()
        ? [{ start, end, text: text.trim() }] : [];
    }) : [];
    let cursor = 0;
    const cuts = [];
    if (edl.buffer_seconds !== 2 || !Array.isArray(edl.cuts)) return { ...empty, subtitles };
    for (const { source_start: start, source_end: end } of edl.cuts) {
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < cursor || end <= start || end > edl.source_duration + .001) return { ...empty, subtitles };
      cuts.push({ start: Math.ceil(cursor * project.fps - 1e-6), end: Math.min(project.frames, Math.floor(start * project.fps + 1e-6)) });
      cursor = end;
    }
    if (!cursor) return { ...empty, subtitles };
    cuts.push({ start: Math.ceil(cursor * project.fps - 1e-6), end: project.frames });
    return { cuts: cuts.filter(cut => cut.end > cut.start).map(cut => ({ ...cut, reason: 'Previously reviewed cut' })), subtitles };
  } catch {
    return empty;
  }
}

export function silenceCuts(speech, { fps, frames }, buffer = 2) {
  const protectedRanges = ranges(speech.flatMap(({ start, end }) => {
    const left = Math.max(0, Math.floor((start - buffer) * fps));
    const right = Math.min(frames, Math.ceil((end + buffer) * fps));
    return right > left ? [{ start: left, end: right }] : [];
  }), frames);
  return protectedRanges.slice(1).flatMap(({ start: end }, index) => {
    const start = protectedRanges[index].end;
    if (end - start <= .75 * fps) return [];
    return [{ start, end, reason: 'Gap in detected speech. Check the game audio and footage.', needsReview: true }];
  });
}

export function remainingCuts(candidates, excluded, frames) {
  const occupied = ranges(excluded, frames);
  return candidates.flatMap(candidate => {
    const parts = [];
    let start = candidate.start;
    for (const removed of occupied) {
      if (removed.end <= start) continue;
      if (removed.start >= candidate.end) break;
      if (removed.start > start) parts.push({ ...candidate, start, end: removed.start });
      start = removed.end;
    }
    if (start < candidate.end) parts.push({ ...candidate, start });
    return parts;
  });
}

export function cropRect(crop, project) {
  const { x, y, width, height } = crop;
  if (![x, y, width, height].every(n => Number.isInteger(n) && n % 2 === 0) ||
      x < 0 || y < 0 || width < 2 || height < 2 ||
      x + width > project.width || y + height > project.height) throw new Error('Crop must fit inside the video.');
  return `crop=${width}:${height}:${x}:${y}`;
}

const seconds = (frames, fps) => (frames / fps).toFixed(9);

export async function snapshot(project, frame, output, filter = 'scale=640:-2') {
  const seek = Math.max(0, frame / project.fps - 0.000002).toFixed(9);
  await ff(['-ss', seek, '-i', project.video, '-map', '0:v:0',
    '-vf', filter, '-frames:v', '1', '-q:v', '3', output]);
}

export async function thumbnail(project, folder, frame, crop, text) {
  const fit = 'scale=1280:720:force_original_aspect_ratio=increase:force_divisible_by=2,crop=1280:720';
  const filters = [cropRect(crop, project), fit];
  if (text) {
    await copyFile(process.platform === 'darwin' ? '/System/Library/Fonts/Supplemental/Arial Bold.ttf' : join(process.env.WINDIR || 'C:/Windows', 'Fonts', 'arialbd.ttf'), join(folder, 'thumbnail.ttf'));
    await writeFile(join(folder, 'thumbnail.txt'), text);
    filters.push('drawtext=fontfile=thumbnail.ttf:textfile=thumbnail.txt:expansion=none:fontsize=82:fontcolor=white:borderw=4:bordercolor=black:box=1:boxcolor=black@0.60:boxborderw=18:x=60:y=h-th-80');
  }
  const image = join(folder, 'thumbnail.jpg');
  await ff(['-ss', seconds(frame, project.fps), '-i', project.video, '-map', '0:v:0',
    '-vf', filters.join(','), '-frames:v', '1', '-q:v', '3', image], { cwd: folder });
  return image;
}

function stamp(value) {
  const ms = Math.max(0, Math.round(value * 1000));
  const fields = [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60];
  return fields.map(field => String(field).padStart(2, '0')).join(':') + ',' + String(ms % 1000).padStart(3, '0');
}

export function englishSubtitleCues(batch, translations) {
  if (!Array.isArray(translations) || translations.length !== batch.length ||
    translations.some(line => line !== null && (typeof line !== 'string' || !line.trim()))) {
    throw new Error('ChatGPT returned incomplete subtitles. Try again.');
  }
  return batch.flatMap((cue, index) => {
    const text = translations[index];
    return text === null ? [] : [{ ...cue, text: text.trim() }];
  });
}

export async function prepareMusic(source, destination) {
  const { streams } = await inspect(source);
  if (!streams.some(stream => stream.codec_type === 'audio')) throw new Error('Choose a file containing audio.');
  await ff(['-i', source, '-map', '0:a:0', '-vn', '-ac', '2', '-ar', '48000', ...audio, destination]);
}

export async function render(project, folder, keep, crop, subtitles = [], volume = 100, music = null, progress = () => {}, captionColor = '#ffffff', sources = new Map()) {
  const mixed = keep.some(part => part.sourceKey);
  const audioCount = keep.reduce((n, part) => Math.max(n, part.sourceKey ? sources.get(part.sourceKey).tracks.length : 0), project.tracks.length);
  const keptFrames = keep.reduce((count, range) => count + range.end - range.start, 0);
  const totalDuration = keptFrames / project.fps;
  const cropFilter = cropRect(crop, project);
  const cues = [];
  const files = [];
  let offset = 0;
  const renderPhase = 'Rendering the edited video…';
  progress(renderPhase, 0);
  for (const [i, part] of keep.entries()) {
    const { fps } = project;
    const start = part.start / fps;
    const end = part.end / fps;
    const duration = seconds(part.end - part.start, fps);
    const name = `segment-${i}.nut`;
    // Independent segments need increasing video timestamps and audio without AAC encoder delay.
    const source = part.sourceKey ? sources.get(part.sourceKey) : project;
    const sourceFrame = Math.min(source.frames - 1, Math.floor(start * source.fps + 1e-6));
    const seek = part.sourceKey ? seconds(sourceFrame, source.fps) : seconds(part.start, fps);
    const inputs = ['-ss', seek, '-i', source.video];
    const maps = ['-map', '0:v:0'];
    if (mixed && audioCount) {
      if (source.tracks.length < audioCount) inputs.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
      for (let a = 0; a < audioCount; a++) maps.push('-map', a < source.tracks.length ? '0:a:' + a : '1:a:0');
      maps.push('-ar', '48000', '-ac', '2', '-af', 'apad');
    } else maps.push('-map', '0:a?');
    const size = project.width + ':' + project.height;
    const filters = part.sourceKey ? [
      'scale=' + size + ':force_original_aspect_ratio=decrease:force_divisible_by=2',
      'pad=' + size + ':(ow-iw)/2:(oh-ih)/2', 'setsar=1',
      'tpad=stop_mode=clone:stop_duration=1', 'fps=' + (project.rate || fps), cropFilter
    ] : [cropFilter];
    await ff([...progressArgs, ...inputs, '-t', duration, ...maps,
      '-vf', filters.join(','), ...encode, '-bf', '0', '-c:a', 'pcm_s16le', join(folder, name)],
    { onLine: ffmpegProgress(end - start, fraction => progress(renderPhase, Math.min(1, (offset + (end - start) * fraction) / totalDuration))) });
    files.push(`file '${name}'\nduration ${duration}`);
    for (const cue of part.sourceKey ? [] : subtitles) {
      const from = Math.max(start, cue.start);
      const to = Math.min(end, cue.end);
      if (from >= to) continue;
      cues.push(`${cues.length + 1}\n${stamp(from - start + offset)} --> ${stamp(to - start + offset)}\n${cue.text.replace(/[\r\n]/g, ' ')}\n`);
    }
    offset += end - start;
  }
  await writeFile(join(folder, 'segments.txt'), files.join('\n') + '\n');
  const output = join(folder, 'edit.mp4');
  const base = ['-f', 'concat', '-safe', '1', '-i', 'segments.txt'];
  if (music?.volume > 0) {
    const duration = seconds(keptFrames, project.fps);
    base.push('-stream_loop', '-1', '-i', music.file, '-map', '0:v:0');
    let mix = `[1:a:0]volume=${music.volume / 100},atrim=duration=${duration}[bed]`;
    if (audioCount) {
      mix += `;[0:a:0]volume=${volume / 100}[source];[source][bed]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.98:level=false:latency=true,atrim=duration=${duration}[mixed]`;
      base.push('-filter_complex', mix, '-map', '[mixed]');
      for (let i = 1; i < audioCount; i++) {
        base.push('-map', `0:a:${i}`);
        if (volume !== 100) base.push(`-filter:a:${i}`, `volume=${volume / 100}`);
      }
    } else base.push('-filter_complex', mix, '-map', '[bed]');
    base.push('-t', duration);
  } else {
    base.push('-map', '0:v:0', '-map', '0:a?');
    if (volume !== 100 && audioCount) base.push('-af', `volume=${volume / 100}`);
  }
  let video = ['-c:v', 'copy'];
  if (cues.length) {
    await writeFile(join(folder, 'captions.srt'), cues.join('\n'));
    const rgb = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(captionColor);
    const color = rgb ? rgb[3] + rgb[2] + rgb[1] : 'ffffff';
    video = ['-vf', `subtitles=captions.srt:force_style='PrimaryColour=&H00${color}'`, ...encode];
  }
  const finalPhase = 'Assembling the MP4…';
  progress(finalPhase, 0);
  await ff([...progressArgs, ...base, ...audio, ...video, '-movflags', '+faststart', output], {
    cwd: folder,
    onLine: ffmpegProgress(totalDuration, fraction => progress(finalPhase, fraction))
  });
  return output;
}

export async function makeSamples(project, progress = () => {}) {
  const frames = Array.from({ length: Math.min(7, project.frames) }, (_, i) =>
    Math.floor(i * (project.frames - 1) / Math.max(1, Math.min(7, project.frames) - 1)));
  for (const [index, frame] of frames.entries()) {
    const output = join(project.folder, `sample-${frame}.jpg`);
    if (!existsSync(output)) await snapshot(project, frame, output);
    progress((index + 1) / frames.length);
  }
  return frames;
}

export async function analyze(project, track, progress = () => {}, speechOnly = false, framesOnly = false) {
  const images = [];
  if (!speechOnly) {
    progress('Preparing timeline frames for review…');
    for (const frame of project.samples || await makeSamples(project)) {
      const output = join(project.folder, `sample-${frame}.jpg`);
      images.push({ frame, image: `data:image/jpeg;base64,${(await readFile(output)).toString('base64')}` });
    }
  }
  if (framesOnly) return { images, segments: [], language: '' };
  return { images, ...await transcribe(project, track, progress, speechOnly ? 'activity' : 'transcript') };
}

export async function transcribe(project, track, progress, mode) {
  if (!project.tracks.length) return { language: '', segments: [] };
  const speechOnly = mode === 'activity';
  const wav = join(project.folder, `speech-${track}.wav`);
  const output = join(project.folder, `${mode}-speech-${track}.json`);
  if (!existsSync(output)) {
    progress('Extracting audio from the selected track…');
    await ff(['-i', project.video, '-map', `0:a:${track}`, '-ar', '16000', '-ac', '1', wav]);
    progress(speechOnly ? 'Detecting speech locally…' : 'Transcribing speech locally…');
    await run(process.env.VIDEO_EDITOR_PYTHON || (process.platform === 'darwin'
      ? join(setup, '.venv', 'bin', 'python') : join(setup, '.venv', 'Scripts', 'python.exe')), [
      join(root, 'transcribe.py'), join(setup, 'tools', 'faster-whisper'), wav, output,
      ...(speechOnly ? ['--speech-only'] : mode === 'subtitles' ? ['--subtitles'] : [])
    ]);
  }
  progress(speechOnly ? 'Finding gaps between speech regions…' : 'Reading the speech transcript…');
  return JSON.parse(await readFile(output, 'utf8'));
}
