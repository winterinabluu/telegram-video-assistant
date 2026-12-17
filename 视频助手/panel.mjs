import { fromRequest, VideoList } from './media.mjs';
import { inspectPlayer } from './player.mjs';
import { createCachePanel } from './cache-panel.mjs';
import { saveMedia, SaveError } from './save-destination.mjs';

const network = chrome.devtools.network;
const inspectedWindow = chrome.devtools.inspectedWindow;
const name = document.querySelector('#selected-name');
const info = document.querySelector('#selected-info');
const preview = document.querySelector('#preview');
const placeholder = document.querySelector('#placeholder');
const notice = document.querySelector('#notice');
const openLink = document.querySelector('#open');
const list = document.querySelector('#videos');
const empty = document.querySelector('#empty');
const playbackStatus = document.querySelector('#playback-status');
const playedOnly = document.querySelector('#played-only');
const follow = document.querySelector('#follow');
const play = document.querySelector('#play');
const save = document.querySelector('#save');
const cachePanel = createCachePanel(inspectedWindow);
const version = chrome.runtime.getManifest?.().version;
if (version) document.querySelector('#version').textContent = `v${version}`;

let videos = new VideoList();
let supported = false;
let generation = 0;
let scanning = false;
let selectedKey = null;
let pendingSave = false;
let renderedList = '';
let previewKey = null;

function formatInfo(file) {
  const dimensions = file.width && file.height ? `${file.width} × ${file.height}` : '';
  const seconds = Math.floor(file.duration);
  const duration = seconds > 0 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '';
  return [dimensions, duration].filter(Boolean).join(' · ');
}

function statusFor(file) {
  if (file.key === videos.current) return videos.buffering ? '正在缓冲' : '正在播放';
  return file.playedAt ? '播放过' : '媒体候选';
}

function render() {
  const files = videos.sorted().filter(file => !playedOnly.checked || file.playedAt);
  const visible = JSON.stringify(files.map(file => [file.key, statusFor(file), formatInfo(file), file.key === selectedKey]));
  const file = videos.files.get(selectedKey);
  name.textContent = file?.filename ?? '还未选择视频';
  name.title = name.textContent;
  info.textContent = file ? [file.host, formatInfo(file)].filter(Boolean).join(' · ') : '';
  play.disabled = !file;
  save.disabled = !file || pendingSave;
  if (playbackStatus.textContent !== videos.playbackStatus) playbackStatus.textContent = videos.playbackStatus;
  playbackStatus.hidden = !videos.playbackStatus;
  empty.hidden = Boolean(files.length);
  empty.textContent = !supported ? '请在 Telegram Web 标签页使用这个面板。'
    : playedOnly.checked ? '尚未识别到正在播放的直链视频。可取消筛选查看媒体候选。'
    : '在小程序里播放视频后，这里会显示媒体请求。';

  if (visible === renderedList) return;
  renderedList = visible;
  const focused = document.activeElement?.dataset.key;
  const items = files.map(file => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const filename = document.createElement('span');
    const status = document.createElement('span');
    button.type = 'button';
    button.dataset.key = file.key;
    button.className = 'video-row';
    button.setAttribute('aria-pressed', String(file.key === selectedKey));
    filename.className = 'filename';
    filename.textContent = file.filename;
    filename.title = file.filename;
    status.className = file.key === videos.current ? 'tag active' : 'tag';
    status.textContent = statusFor(file);
    button.append(filename, status);
    item.append(button);
    return item;
  });
  list.replaceChildren(...items);
  if (focused) [...list.querySelectorAll('button')].find(button => button.dataset.key === focused)?.focus({ preventScroll: true });
}

function showNotice(message, retryUrl, linkText = '在新标签页打开') {
  notice.textContent = message;
  notice.hidden = !message;
  openLink.hidden = !retryUrl;
  openLink.textContent = linkText;
  if (retryUrl) openLink.href = retryUrl;
  else openLink.removeAttribute('href');
}

function stopPreview() {
  if (previewKey === null) return;
  previewKey = null;
  preview.pause();
  preview.removeAttribute('src');
  preview.load();
  preview.hidden = true;
  placeholder.hidden = false;
}

function startPreview(file) {
  showNotice('');
  previewKey = file.key;
  placeholder.hidden = true;
  preview.hidden = false;
  preview.src = file.url;
  preview.play().catch(() => {});
}

function ingest(entry) {
  const file = fromRequest(entry);
  if (!file) return false;
  videos.remember(file, Date.parse(entry.startedDateTime) || Date.now());
  return true;
}

function importRequests(epoch) {
  network.getHAR(log => {
    if (epoch !== generation || !supported) return;
    for (const entry of log.entries) ingest(entry);
    render();
  });
}

function followPlayback() {
  if (!follow.checked || selectedKey === videos.current) return;
  if (!videos.current && !videos.playbackStatus) return;
  stopPreview();
  selectedKey = videos.current;
  showNotice('');
}

async function scan() {
  if (scanning) return;
  const epoch = generation;
  scanning = true;
  try {
    const result = await inspectPlayer(inspectedWindow);
    if (epoch !== generation) return;
    const connected = result.supported && !supported;
    supported = result.supported;
    videos.observe(result.playback, Date.now());
    void cachePanel.update(result.playback);
    followPlayback();
    if (connected) importRequests(epoch);
    render();
  } finally {
    scanning = false;
  }
}

function clear() {
  generation++;
  videos = new VideoList();
  selectedKey = null;
  stopPreview();
  showNotice('');
  render();
}

network.onRequestFinished.addListener(entry => {
  if (!supported || !ingest(entry)) return;
  if (!videos.current) void scan();
  render();
});

network.onNavigated.addListener(() => {
  supported = false;
  cachePanel.reset();
  clear();
  void scan();
});

document.querySelector('#clear').addEventListener('click', clear);
playedOnly.addEventListener('change', render);
follow.addEventListener('change', () => {
  followPlayback();
  render();
});
list.addEventListener('click', event => {
  const button = event.target.closest('button[data-key]');
  const file = videos.files.get(button?.dataset.key);
  if (!file) return;
  selectedKey = file.key;
  follow.checked = false;
  render();
  startPreview(file);
});

play.addEventListener('click', () => {
  const file = videos.files.get(selectedKey);
  if (!file) return;
  follow.checked = false;
  startPreview(file);
});

preview.addEventListener('error', () => {
  const file = videos.files.get(previewKey);
  if (!file) return;
  showNotice('面板无法播放这条链接。可以在原标签页重播，或试试在新标签页打开。', file.url);
});

save.addEventListener('click', async () => {
  const file = videos.files.get(selectedKey);
  if (!file || pendingSave) return;
  pendingSave = true;
  const epoch = generation;
  showNotice('正在保存视频…');
  render();
  try {
    const message = await saveMedia(file);
    if (epoch === generation && selectedKey === file.key) showNotice(message);
  } catch (error) {
    if (epoch === generation && selectedKey === file.key) {
      const message = error instanceof SaveError ? error.message : '无法读取保存设置。';
      showNotice(message, error?.settingsLink, '打开保存设置');
    }
  } finally {
    pendingSave = false;
    render();
  }
});

preview.muted = true;
void scan();
setInterval(scan, 750);
