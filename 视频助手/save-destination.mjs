const directoryKey = 'directory';
const readWrite = { mode: 'readwrite' };

async function directoryStorage(mode, operation) {
  const database = await new Promise((resolve, reject) => {
    const request = indexedDB.open('telegram-video-save', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('settings');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction('settings', mode);
      const request = operation(transaction.objectStore('settings'));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? request.error);
    });
  } finally {
    database.close();
  }
}

export function getSaveDirectory() {
  return directoryStorage('readonly', store => store.get(directoryKey));
}

export function setSaveDirectory(directory) {
  return directoryStorage('readwrite', store => directory ? store.put(directory, directoryKey) : store.delete(directoryKey));
}

export function settingsUrl(origin) {
  const url = new URL('./save-settings.html', import.meta.url);
  if (origin) url.searchParams.set('source', origin);
  return url.href;
}

export function sourcePermission(address) {
  const source = URL.parse(address);
  return source?.protocol === 'https:' ? `https://${source.hostname}/*` : null;
}

export class SaveError extends Error {
  constructor(message, settingsLink) {
    super(message);
    this.settingsLink = settingsLink;
  }
}

async function remoteStream(address) {
  const source = URL.parse(address);
  const permission = sourcePermission(address);
  if (!permission) throw new SaveError('这个视频链接无法直接写入文件夹。');
  const granted = await chrome.permissions.contains({ origins: [permission] });
  if (!granted) throw new SaveError(`首次保存这个来源时，需要允许读取 ${source.hostname}。`, settingsUrl(source.origin));

  const response = await fetch(address, { credentials: 'include', referrerPolicy: 'no-referrer' });
  const type = response.headers.get('content-type') ?? '';
  const range = /^bytes 0-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
  const complete = response.status === 200 || (response.status === 206 && range && Number(range[1]) + 1 === Number(range[2]));
  if (!complete || !response.body || /^(text\/|application\/(json|xml)(;|$))/i.test(type)) {
    await response.body?.cancel();
    throw new SaveError(`媒体地址未返回完整视频（HTTP ${response.status}）。请重新播放视频后再保存。`);
  }
  return response.body;
}

async function reserveFile(directory, filename) {
  const dot = filename.lastIndexOf('.');
  for (let number = 0; ; number++) {
    const name = number ? `${filename.slice(0, dot)} (${number})${filename.slice(dot)}` : filename;
    try {
      await directory.getFileHandle(name);
    } catch (error) {
      if (error.name === 'NotFoundError') return { name, handle: await directory.getFileHandle(name, { create: true }) };
      if (error.name !== 'TypeMismatchError') throw error;
    }
  }
}

async function writeMedia(directory, filename, openStream) {
  const readable = await openStream();
  let file;
  try {
    file = await reserveFile(directory, filename);
    const writable = await file.handle.createWritable();
    await readable.pipeTo(writable);
    return `已保存到「${directory.name}」 · ${file.name}`;
  } catch (error) {
    if (!readable.locked) await readable.cancel().catch(() => {});
    if (file) {
      try {
        const entry = await directory.getFileHandle(file.name);
        if (await entry.isSameEntry(file.handle) && !(await entry.getFile()).size) await directory.removeEntry(file.name);
      } catch {
        // The newly reserved file may already be gone or the directory may be inaccessible.
      }
    }
    throw error;
  }
}

export async function saveMedia({ filename, url, openStream, getDownloadUrl }) {
  const directory = await getSaveDirectory();
  if (!directory) {
    const address = getDownloadUrl ? await getDownloadUrl() : url;
    const started = await new Promise(resolve => {
      chrome.downloads.download({ url: address, filename, conflictAction: 'uniquify' }, id => {
        resolve(!chrome.runtime.lastError && id != null);
      });
    });
    if (!started) throw new SaveError('Chrome 未能开始下载。请重新播放视频后再试。');
    return '下载已开始。按 Ctrl+J 查看进度。';
  }

  if (await directory.queryPermission(readWrite) !== 'granted') {
    throw new SaveError(`需要重新授权保存文件夹「${directory.name}」。`, settingsUrl());
  }

  try {
    return await navigator.locks.request('telegram-video-write', () =>
      writeMedia(directory, filename, openStream ?? (() => remoteStream(url))));
  } catch (error) {
    if (error instanceof SaveError) throw error;
    if (error?.name === 'NotFoundError' || error?.name === 'NotAllowedError') {
      throw new SaveError(`无法写入「${directory.name}」。请检查文件夹或重新授权。`, settingsUrl());
    }
    throw new SaveError(`保存到「${directory.name}」失败。请检查文件夹、剩余空间或视频链接。`, settingsUrl());
  }
}
