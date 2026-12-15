export function placeClips(clips) {
  let offset = 0;
  return clips.map(clip => {
    const placed = { ...clip, offset };
    offset += clip.end - clip.start;
    return placed;
  });
}

export function sliceClip(clip, start, end) {
  const left = Math.max(start, clip.offset);
  const right = Math.min(end, clip.offset + clip.end - clip.start);
  if (left >= right) return [];
  return [{ start: clip.start + left - clip.offset, end: clip.start + right - clip.offset, original: clip.original, ...(clip.sourceKey ? { sourceKey: clip.sourceKey } : {}) }];
}

export function timelineCutRanges(clips, cuts) {
  const result = [];
  for (const clip of clips) {
    if (!clip.original) continue;
    for (const cut of cuts) {
      const start = Math.max(clip.start, cut.start);
      const end = Math.min(clip.end, cut.end);
      if (start < end) result.push({ ...cut, start: clip.offset + start - clip.start, end: clip.offset + end - clip.start });
    }
  }
  return result;
}

export function visibleRanges(start, end, cuts) {
  const result = [];
  for (const cut of cuts) {
    if (cut.end <= start) continue;
    if (cut.start >= end) break;
    if (cut.start > start) result.push({ start, end: cut.start });
    start = cut.end;
  }
  if (start < end) result.push({ start, end });
  return result;
}
