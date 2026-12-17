# Telegram Video Assistant / Telegram 视频助手

A Chrome DevTools extension for previewing and saving videos played in Telegram Web Mini Apps. It follows the active player, can save direct media files, and can merge captured audio and video tracks locally.

一个 Chrome 开发者工具扩展，用来预览和保存 Telegram Web 小程序里播放的视频。支持跟随当前播放、保存直链视频，以及在本地合并捕捉到的音轨和视频轨。

[English](#english) · [简体中文](#简体中文)

## English

### Install

1. Download this repository as a ZIP and extract it, or clone it.
2. In Chrome 126 or newer, open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the `视频助手` folder containing `manifest.json`.
4. Open Telegram Web, open DevTools, and select **视频助手** (Video Assistant). Check the **»** menu if the panel is hidden. Reopen DevTools if it was already open during installation.

### Save a video

- For a direct MP4 or WebM, play it in the Mini App, preview it in the panel, then click **保存视频** (Save video).
- If the player uses a `blob:` URL, click **捕捉缓存** (Capture cache). If prompted, reopen the video in the same Mini App and click **锁定当前视频** (Lock current video) once playback starts. Let it play from the beginning to the end at the same quality without seeking.
- When both tracks are available and the player has finished supplying segments, click **合并并保存** (Merge and save). The output is MP4 or WebM depending on the codecs. If merging fails, the panel may still let you save each captured track separately.
- By default, files go through Chrome Downloads. Use **保存位置** (Save location) to choose a folder. Direct downloads into that folder may require permission to read the media host.

### Scope and limitations

Media is processed locally. The extension monitors player state and media requests in the Telegram Web tab. Previewing and saving are user initiated. Use it only for media you have permission to save.

Capture supports ordinary MP4/WebM Blob files and standard MediaSource segments, with a 384 MiB capture limit. Capture stops when the player reports encrypted media. Players that assemble media in a background worker, unavailable initialization data, and incompatible codecs or timelines can prevent export. Keep DevTools open until saving finishes.

## 简体中文

### 安装

1. 下载仓库 ZIP 并解压，或克隆仓库。
2. 使用 Chrome 126 或更新版本，打开 `chrome://extensions`，开启「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择包含 `manifest.json` 的 `视频助手` 文件夹。
4. 打开 Telegram Web 和开发者工具，选择「视频助手」面板。标签栏放不下时，从「»」菜单打开。安装时开发者工具已打开的话，关闭后重开。

### 保存视频

- **直链视频**。在小程序播放 MP4 或 WebM，在面板预览后点「保存视频」。
- **缓存视频**。如果播放器使用 `blob:` 地址，点「捕捉缓存」。按提示在同一个小程序浮窗重新打开目标视频，开始播放后点「锁定当前视频」，保持画质并从头播到尾，避免拖动进度条。
- **合并分轨**。播放器结束分段输入且面板显示音轨和视频轨后，点「合并并保存」。扩展按编码选择 MP4 或 WebM。合并失败时，可以尝试分别保存已捕捉的轨道。
- **保存位置**。默认使用 Chrome 下载。点击「保存位置」可指定文件夹。将直链视频写入指定文件夹时，可能需要授权读取媒体来源。

### 范围和限制

媒体在本地处理。扩展在 Telegram Web 标签页读取播放器状态和媒体请求，预览及保存由用户发起。请保存你有权保存的内容。

缓存支持普通 MP4/WebM Blob 文件和标准 MediaSource 分段，上限为 384 MiB。播放器报告加密媒体时会停止捕捉。后台线程处理媒体、缺少初始化分段、编码不兼容或时间轴异常都可能导致导出失败。保存完成前请保持开发者工具打开。

更多细节见[中文使用说明](视频助手/使用说明.md)。

## Tests / 测试

Run the cache-to-merge regression tests with Node.js 22 or newer. No dependency installation is required. 使用 Node.js 22 或更新版本运行缓存与合并回归测试，无需安装依赖。

```sh
node --test
```

## License / 许可证

Project code is licensed under the [MIT License](LICENSE). The bundled [Mediabunny](视频助手/vendor/README.md) library is distributed under the [Mozilla Public License 2.0](视频助手/vendor/mediabunny-LICENSE.txt).

项目代码采用 [MIT 许可证](LICENSE)。随附的 [Mediabunny](视频助手/vendor/README.md) 库采用 [Mozilla Public License 2.0](视频助手/vendor/mediabunny-LICENSE.txt)。
