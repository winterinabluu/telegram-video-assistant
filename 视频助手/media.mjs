const formats = new Map([
  ['video/mp4', 'mp4'],
  ['video/webm', 'webm'],
]);

function parseAddress(address) {
  const url = URL.parse(address);
  if (url?.protocol !== 'https:' || url.username || url.password) return null;
  return url;
}

export function videoFile(address, contentType = '') {
  const url = parseAddress(address);
  if (!url) return null;

  const mime = contentType.split(';')[0].trim().toLowerCase();
  if (mime && mime !== 'application/octet-stream' && !formats.has(mime)) return null;
  const extension = formats.get(mime) ?? url.pathname.match(/\.(mp4|webm)$/i)?.[1].toLowerCase();
  if (!extension) return null;

  const stem = url.pathname.split('/').at(-1).replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return {
    key: url.origin + url.pathname,
    url: url.href,
    host: url.host,
    filename: `${stem || 'video'}.${extension}`,
  };
}

export function fromRequest(entry) {
  if (entry.request.method !== 'GET' || ![200, 206, 304].includes(entry.response.status)) return null;
  const contentType = entry.response.headers?.find(header => header.name.toLowerCase() === 'content-type')?.value
    || entry.response.content?.mimeType;
  return videoFile(entry.request.url, contentType);
}

export class VideoList {
  files = new Map();
  current = null;
  buffering = false;
  playbackStatus = '';
  #playingUrl = null;

  remember(file, seenAt) {
    const previous = this.files.get(file.key);
    if (previous && previous.seenAt > seenAt) return;

    this.files.set(file.key, {
      ...previous,
      ...file,
      seenAt,
      playedAt: previous?.playedAt ?? 0,
    });
  }

  observe(playback, at) {
    const url = playback && parseAddress(playback.src);
    const captured = url && this.files.get(url.origin + url.pathname);
    const file = url && (videoFile(url.href, playback.contentType) ?? (captured && { ...captured, url: url.href }));
    this.current = file?.key ?? null;
    this.buffering = Boolean(file && playback.buffering);
    this.playbackStatus = file || !playback ? '' : missingSourceStatus(playback, url);
    if (file) {
      if (this.#playingUrl !== file.url) this.remember(file, at);
      const record = this.files.get(file.key);
      record.playedAt = at;
      record.duration = playback.duration;
      record.width = playback.width;
      record.height = playback.height;
    }
    this.#playingUrl = file?.url ?? null;
  }

  sorted() {
    return [...this.files.values()].sort((a, b) =>
      Number(b.key === this.current) - Number(a.key === this.current)
      || b.playedAt - a.playedAt || b.seenAt - a.seenAt);
  }
}

function missingSourceStatus(playback, url) {
  if (/^blob:/i.test(playback.src)) return '已识别到播放器，当前使用 blob: 临时地址，暂时没有可保存的直链。';
  if (/\.(m3u8|mpd)$/i.test(url?.pathname ?? '')) return '已识别到流媒体播放列表，当前面板支持保存 MP4 和 WebM 直链。';
  if (!playback.src) return '播放器尚未提供视频地址。';
  return '已识别到视频地址，正在等待确认文件格式。';
}
