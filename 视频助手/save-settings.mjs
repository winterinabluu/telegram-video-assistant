import { getSaveDirectory, setSaveDirectory, sourcePermission } from './save-destination.mjs';

const directoryState = document.querySelector('#directory-state');
const showPicker = document.querySelector('#choose-directory');
const grantDirectory = document.querySelector('#grant-directory');
const forget = document.querySelector('#forget-directory');
const sourceSection = document.querySelector('#source-section');
const sourceState = document.querySelector('#source-state');
const grantSource = document.querySelector('#grant-source');
const feedback = document.querySelector('#settings-feedback');
const origin = new URL(location.href).searchParams.get('source');
const pattern = sourcePermission(origin);
const options = { mode: 'readwrite' };
let directory;

async function renderDirectory() {
  directory = await getSaveDirectory();
  const granted = directory && (await directory.queryPermission(options)) === 'granted';
  directoryState.textContent = directory
    ? `「${directory.name}」${granted ? ' · 已授权写入' : ' · 待授权写入'}`
    : '当前使用 Chrome 的下载设置。选择文件夹后，保存会直接写入该文件夹。';
  forget.hidden = !directory;
  grantDirectory.hidden = !directory || granted;
}

async function renderSource() {
  if (!pattern) return;
  sourceSection.hidden = false;
  const granted = await chrome.permissions.contains({ origins: [pattern] });
  sourceState.textContent = `${new URL(origin).hostname} · ${granted ? '已授权读取' : '首次保存此来源的视频需要授权读取'}`;
  grantSource.hidden = granted;
}

showPicker.addEventListener('click', async () => {
  feedback.textContent = '';
  try {
    const selected = await window.showDirectoryPicker({ ...options, id: 'telegram-video-destination', ...(directory && { startIn: directory }) });
    await setSaveDirectory(selected);
    await renderDirectory();
    feedback.textContent = '文件夹已记住。可以回到视频助手继续保存。';
  } catch (error) {
    if (error?.name !== 'AbortError') feedback.textContent = 'Chrome 无法打开文件夹选择器。';
  }
});

grantDirectory.addEventListener('click', async () => {
  try {
    const granted = await directory.requestPermission(options) === 'granted';
    feedback.textContent = granted ? '文件夹已授权。可以回到视频助手继续保存。' : '文件夹仍需授权。';
    await renderDirectory();
  } catch {
    feedback.textContent = '无法重新授权。请重新选择文件夹。';
  }
});

forget.addEventListener('click', async () => {
  try {
    await setSaveDirectory(null);
    await renderDirectory();
    feedback.textContent = '已恢复使用 Chrome 的下载设置。';
  } catch {
    feedback.textContent = '无法更新保存位置。';
  }
});

grantSource.addEventListener('click', async () => {
  try {
    const granted = await chrome.permissions.request({ origins: [pattern] });
    feedback.textContent = granted ? '来源已授权。可以回到视频助手重试保存。' : '此来源仍需授权。';
    await renderSource();
  } catch {
    feedback.textContent = 'Chrome 暂时无法请求此来源的权限。';
  }
});

Promise.all([renderDirectory(), renderSource()]).catch(() => {
  feedback.textContent = '无法读取保存设置。';
});
