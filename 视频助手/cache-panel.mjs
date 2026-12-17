import { cacheInFrame, cacheTrackStream } from './cache.mjs';
import { saveMedia, SaveError } from './save-destination.mjs';

function mergePair(capture) {
  if (!capture?.complete || capture.tracks.length !== 2) return null;
  const video = capture.tracks.find(track => track.type.startsWith('video/'));
  const audio = capture.tracks.find(track => track.type.startsWith('audio/'));
  return video && audio ? { video, audio } : null;
}

const mergeErrors = {
  'Playback timeline changed': '缓存里的分段与播放器时间轴不一致，无法可靠地合并。',
  'Unsupported codecs': '当前音视频编码组合无法封装到同一个 MP4 或 WebM 文件。',
  'Capture is unavailable': '合并时读不到播放器缓存。请重新捕捉。',
  'Incomplete capture': '缓存分段不完整。请从视频开头重新捕捉。',
  'Missing track': '缓存里缺少可读取的音轨或视频轨。',
  'Missing codec or packets': '缓存里缺少编码信息或有效的媒体数据。',
  'First packet must be a key packet.': '缓存从视频中途开始，缺少起始关键帧。请从开头重新捕捉。',
};

function mergeFailure(error) {
  const detail = error?.message ?? '';
  if (Object.hasOwn(mergeErrors, detail)) return mergeErrors[detail];
  if (detail.startsWith('Timestamps cannot be smaller')) {
    return '缓存分段的时间戳发生回退。请重新捕捉，播放期间保持同一画质并避免拖动进度。';
  }
  if (error?.name === 'UnsupportedInputFormatError') {
    return '至少一条缓存轨道缺少可识别的 MP4 或 WebM 文件头。请从视频开头重新捕捉。';
  }
  return '合并音视频失败。可在视频助手面板的控制台查看具体错误。';
}

export function createCachePanel(inspectedWindow) {
  const start = document.querySelector('#capture-start');
  const bind = document.querySelector('#capture-bind');
  const cancel = document.querySelector('#capture-cancel');
  const status = document.querySelector('#capture-status');
  const files = document.querySelector('#capture-files');
  const feedback = document.querySelector('#capture-feedback');
  const settings = document.querySelector('#capture-settings');
  let playback = null;
  let session = null;
  let busy = false;
  let polling = false;
  let shownFiles = '';

  function message(text, settingsLink) {
    feedback.hidden = !text;
    feedback.textContent = text;
    settings.hidden = !settingsLink;
    if (settingsLink) settings.href = settingsLink;
    else settings.removeAttribute('href');
  }

  function render() {
    const current = session?.status;
    const waiting = current?.state === 'waiting';
    start.hidden = Boolean(session);
    start.disabled = busy || !playback?.src?.startsWith('blob:');
    bind.hidden = !waiting;
    bind.disabled = busy || !playback?.src?.startsWith('blob:') || (playback?.frameURL ?? null) !== session?.frameURL;
    cancel.hidden = !session;
    cancel.disabled = busy;
    status.hidden = !current;
    let summary = '';
    if (waiting) summary = '在同一个小程序浮窗里重新打开目标视频，开始播放后点「锁定当前视频」。';
    if (current?.state === 'protected') summary = '播放器报告了加密媒体，缓存捕捉已停止。';
    if (current?.state === 'complete') summary = '已读取播放器里的完整视频文件。';
    if (current?.state === 'stream') {
      const size = current.tracks.reduce((sum, track) => sum + track.size, 0) / (1024 * 1024);
      summary = current.truncated ? '达到 384 MiB 缓存上限，可保存已捕捉的片段。'
        : current.complete ? `播放器已结束分段输入 · ${size.toFixed(1)} MiB`
        : `已捕捉 ${size.toFixed(1)} MiB · 播放到结尾后再保存，可获得更多片段。`;
    }
    if (status.textContent !== summary) status.textContent = summary;

    const tracks = current?.tracks ?? [];
    const pair = mergePair(current);
    const signature = JSON.stringify([current?.complete, Boolean(pair), busy, tracks.map(({ type, index }) => [type, index])]);
    if (shownFiles === signature) return;
    shownFiles = signature;
    const buttons = tracks.map(track => {
      const button = document.createElement('button');
      const label = tracks.length === 1 && !track.type.startsWith('audio/') ? '视频' : track.type.startsWith('audio/') ? '音轨' : '视频轨';
      button.type = 'button';
      button.className = pair ? 'quiet' : 'primary';
      button.disabled = busy;
      button.textContent = `保存${current.complete ? '' : '已捕捉的'}${label}`;
      button.addEventListener('click', () => { void save(track); });
      return button;
    });
    if (pair) {
      const merge = document.createElement('button');
      merge.type = 'button';
      merge.className = 'primary';
      merge.textContent = '合并并保存';
      merge.disabled = busy;
      merge.addEventListener('click', () => { void mergeAndSave(); });
      buttons.unshift(merge);
    }
    files.replaceChildren(...buttons);
  }

  async function update(player) {
    playback = player;
    if (busy || polling || !session) { render(); return; }
    const active = session;
    polling = true;
    try {
      const result = await cacheInFrame(inspectedWindow, active.frameURL, 'status');
      if (session !== active || busy) return;
      if (result) active.status = result;
      else {
        releaseMergedFile();
        session = null;
        message('小程序页面已切换，缓存已释放。请在目标视频重新开始时再捕捉。');
      }
    } finally {
      polling = false;
      render();
    }
  }

  async function save(track) {
    if (!session || busy) return;
    const active = session;
    busy = true;
    message('正在保存缓存…');
    render();
    try {
      const extension = /^(?:video|audio)\/(mp4|webm)(?:;|$)/i.exec(track.type)?.[1];
      if (!extension) return;
      const suffix = track.type.startsWith('audio/') ? '音轨' : '视频';
      const filename = `Telegram-${active.stamp}-${suffix}-${track.index + 1}.${extension}`;
      const saved = await saveMedia({
        filename,
        openStream: () => cacheTrackStream(inspectedWindow, active.frameURL, track),
        async getDownloadUrl() {
          const address = await cacheInFrame(inspectedWindow, active.frameURL, 'file', track.index);
          const url = URL.parse(address);
          if (session !== active || url?.protocol !== 'blob:' || url.origin !== active.origin
            || !/^https:\/\/.+\/[\da-f-]{36}$/i.test(url.pathname)) {
            throw new SaveError('当前缓存无法保存。请回到目标视频重新捕捉。');
          }
          return url.href;
        },
      });
      if (session === active) message(saved);
    } catch (error) {
      if (session === active) message(error instanceof SaveError ? error.message : '无法读取保存设置。', error?.settingsLink);
    } finally {
      busy = false;
      render();
    }
  }

  function releaseMergedFile() {
    if (session?.mergedUrl) URL.revokeObjectURL(session.mergedUrl);
  }

  async function mergeAndSave() {
    if (!session || busy) return;
    const active = session;
    const pair = mergePair(active.status);
    if (!pair) return;
    busy = true;
    message('正在本地合并音视频，请保持面板打开。');
    render();
    try {
      if (!active.merged) {
        const { mergeCachedTracks } = await import('./merge.mjs');
        const merged = await mergeCachedTracks(pair, range => {
          if (session !== active) throw new Error('Capture changed');
          return cacheInFrame(inspectedWindow, active.frameURL, 'read', range);
        });
        if (session !== active) return;
        active.merged = merged;
      }
      const extension = active.merged.type.split('/')[1];
      const saved = await saveMedia({
        filename: `Telegram-${active.stamp}.${extension}`,
        openStream: () => active.merged.stream(),
        getDownloadUrl: () => active.mergedUrl ??= URL.createObjectURL(active.merged),
      });
      if (session === active) message(`合并完成。${saved}`);
    } catch (error) {
      console.error(active.merged ? '合并文件保存失败' : '缓存音视频合并失败', error);
      if (session === active) {
        if (error instanceof SaveError) message(error.message, error.settingsLink);
        else if (active.merged) message('音视频已合并，但写入失败。请检查保存位置后重试。');
        else message(`${mergeFailure(error)} 可以分别保存音轨和视频轨。`);
      }
    } finally {
      busy = false;
      render();
    }
  }

  start.addEventListener('click', async () => {
    if (start.disabled) return;
    const source = playback.src;
    const frameURL = playback.frameURL ?? null;
    const origin = frameURL ? URL.parse(frameURL)?.origin : 'https://web.telegram.org';
    if (URL.parse(source)?.origin !== origin) return;
    const active = { frameURL, origin, stamp: new Date().toISOString().slice(0, 19).replaceAll(':', '-'), status: null };
    session = active;
    busy = true;
    message('');
    render();
    try {
      const result = await cacheInFrame(inspectedWindow, frameURL, 'start', source);
      if (session !== active) return;
      if (result) active.status = result;
      else { session = null; message('无法在小程序浮窗启动捕捉。'); }
    } finally {
      busy = false;
      render();
    }
  });

  bind.addEventListener('click', async () => {
    if (!session || bind.disabled) return;
    const active = session;
    busy = true;
    render();
    try {
      const result = await cacheInFrame(inspectedWindow, active.frameURL, 'bind', playback.src);
      if (session !== active || !result) return;
      active.status = result;
      message(result.state === 'waiting' ? '仍未读到新的分段。请在浮窗里重新打开目标视频后再锁定。' : '');
    } finally {
      busy = false;
      render();
    }
  });

  cancel.addEventListener('click', async () => {
    if (!session || busy) return;
    const active = session;
    busy = true;
    try { await cacheInFrame(inspectedWindow, active.frameURL, 'cancel'); }
    finally { releaseMergedFile(); session = null; busy = false; message(''); render(); }
  });

  return { update, reset() { releaseMergedFile(); session = playback = null; message(''); render(); } };
}
