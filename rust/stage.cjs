const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, 'src-tauri');
const host = execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/^host: (\S+)/m)[1];
const ext = process.platform === 'win32' ? '.exe' : '';
const bin = path.join(root, 'binaries');
const engine = path.join(root, 'engine');
fs.mkdirSync(bin, { recursive: true });
fs.mkdirSync(engine, { recursive: true });
for (const name of ['app.mjs', 'youtube.mjs', 'accounts.mjs', 'custom-settings.mjs', 'media.mjs', 'timeline.mjs',
  'editor.js', 'index.html', 'style.css', 'transcribe.py']) {
  fs.copyFileSync(path.join(__dirname, '..', name), path.join(engine, name));
}
for (const [name, file] of Object.entries({node: process.execPath, ffmpeg: require('ffmpeg-static'),
  ffprobe: require('@ffprobe-installer/ffprobe').path})) {
  const staged = path.join(bin, name + '-' + host + ext);
  fs.copyFileSync(file, staged);
  fs.chmodSync(staged, 0o755);
  execFileSync(staged, [name === 'node' ? '--version' : '-version'], {stdio: 'inherit'});
}
