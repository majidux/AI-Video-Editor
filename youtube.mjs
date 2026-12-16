import { open, readFile, stat } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';

const endpoint = 'https://www.googleapis.com/upload/youtube/v3';
const chunkSize = 8 * 1024 * 1024;
const headersFor = token => ({ authorization: `Bearer ${token}` });

async function failure(response, operation) {
  const { error } = await response.json().catch(() => ({}));
  return new Error(`${operation} (${response.status})${error?.message ? ': ' + error.message : ''}`);
}

function request(url, options) {
  return fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(120000) });
}

export async function uploadPrivate(token, job, progress) {
  const { size } = await stat(job.export);
  const auth = headersFor(token);
  if (!job.videoId && !job.session) {
    const response = await request(endpoint + '/videos?uploadType=resumable&part=snippet,status', {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json', 'x-upload-content-type': 'video/mp4', 'x-upload-content-length': String(size) },
      body: JSON.stringify({
        snippet: { title: job.title, description: job.description, categoryId: '20' },
        status: { privacyStatus: 'private' }
      })
    });
    if (!response.ok) throw await failure(response, 'YouTube could not start the private upload');
    const location = new URL(response.headers.get('location') ?? '', endpoint);
    if (location.protocol !== 'https:' || !['www.googleapis.com', 'youtube.googleapis.com'].includes(location.hostname) ||
        location.username || location.password || !location.searchParams.has('upload_id')) {
      throw new Error('YouTube returned an invalid upload session.');
    }
    job.session = location.href;
    job.position = 0;
  }
  if (!job.videoId) {
    const file = await open(job.export, 'r');
    let recoveries = 0;
    try {
      while (!job.videoId) {
        let response;
        const probe = job.position === null || job.position >= size;
        try {
          if (probe) {
            response = await request(job.session, {
              method: 'PUT', headers: { ...auth, 'content-length': '0', 'content-range': `bytes */${size}` }
            });
          } else {
            const length = Math.min(chunkSize, size - job.position);
            const chunk = Buffer.allocUnsafe(length);
            const { bytesRead } = await file.read(chunk, 0, length, job.position);
            if (bytesRead !== length) throw new Error('The rendered video changed during upload.');
            response = await request(job.session, {
              method: 'PUT', body: chunk,
              headers: { ...auth, 'content-type': 'video/mp4', 'content-length': String(length),
                'content-range': `bytes ${job.position}-${job.position + length - 1}/${size}` }
            });
          }
        } catch (error) {
          job.position = null;
          if (++recoveries > 4) throw error;
          await wait(750 * 2 ** recoveries);
          continue;
        }
        if (response.status === 308) {
          const end = response.headers.get('range')?.match(/^bytes=0-(\d+)$/);
          const next = end ? Number(end[1]) + 1 : 0;
          if (next > size || (next <= job.position && !probe && ++recoveries > 4)) throw new Error('The YouTube upload has stalled.');
          if (next > job.position) recoveries = 0;
          job.position = next;
          progress('Uploading privately to YouTube…', next / size);
        } else if (response.ok) {
          job.videoId = (await response.json()).id;
          if (!job.videoId) {
            job.position = null;
            throw new Error('YouTube returned no video ID. Check YouTube Studio before uploading another copy.');
          }
        } else if (response.status >= 500) {
          job.position = null;
          if (++recoveries > 4) throw await failure(response, 'YouTube upload interrupted');
          await wait(750 * 2 ** recoveries);
        } else if ([404, 410].includes(response.status)) {
          delete job.session;
          delete job.position;
          throw new Error('The upload session expired. Check YouTube Studio before clicking Upload privately again.');
        } else throw await failure(response, 'YouTube upload failed');
      }
    } finally { await file.close(); }
  }
  if (!job.thumbnailSet) {
    progress('Setting the custom thumbnail…');
    const result = await request(endpoint + '/thumbnails/set?uploadType=media&videoId=' + encodeURIComponent(job.videoId), {
      method: 'POST', headers: { ...auth, 'content-type': 'image/jpeg' }, body: await readFile(job.thumbnail)
    });
    if (!result.ok) throw new Error(`The video is private on YouTube. ${(await failure(result, 'The thumbnail could not be set')).message}`);
    job.thumbnailSet = true;
  }
  return `https://studio.youtube.com/video/${encodeURIComponent(job.videoId)}/edit`;
}
