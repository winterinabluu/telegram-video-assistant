// DevTools evaluates this self-contained function in the inspected frame.
function snapshot(topFrame) {
  if (topFrame && location.origin !== 'https://web.telegram.org') return null;

  function visibleArea(element) {
    const style = getComputedStyle(element);
    if (style.visibility !== 'visible' || Number(style.opacity) === 0) return 0;
    const rect = element.getBoundingClientRect();
    const width = Math.min(innerWidth, rect.right) - Math.max(0, rect.left);
    const height = Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top);
    return width >= 40 && height >= 40 ? width * height : 0;
  }

  const videos = [];
  for (const video of document.querySelectorAll('video')) {
    const area = visibleArea(video);
    if (!area || video.paused || video.ended || video.error) continue;

    const src = video.currentSrc || video.src;
    const source = [...video.querySelectorAll('source[type]')].find(candidate => candidate.src === src);
    videos.push({
      src,
      contentType: source?.type,
      buffering: video.readyState < 3,
      started: video.currentTime > 0,
      duration: Number.isFinite(video.duration) ? video.duration : null,
      width: video.videoWidth,
      height: video.videoHeight,
      area,
    });
  }

  const frames = [...document.querySelectorAll('iframe[src]')]
    .map(frame => ({ url: frame.src, area: visibleArea(frame) }))
    .filter(frame => frame.area && frame.url.startsWith('https://'))
    .sort((a, b) => b.area - a.area)
    .slice(0, 6);
  return { videos, frames };
}

export function evaluateInFrame(inspectedWindow, expression, frameURL) {
  return new Promise(resolve => {
    inspectedWindow.eval(expression, frameURL ? { frameURL } : {}, (value, exception) => {
      resolve(exception ? null : value);
    });
  });
}

function evaluate(inspectedWindow, frameURL) {
  return evaluateInFrame(inspectedWindow, `(${snapshot.toString()})(${!frameURL})`, frameURL);
}

export async function inspectPlayer(inspectedWindow) {
  const root = await evaluate(inspectedWindow);
  if (!root) return { supported: false, playback: null };

  const visited = new Set();
  const frameVideos = [];
  let frames = root.frames;
  for (let depth = 0; depth < 2 && frames.length; depth++) {
    const children = await Promise.all(frames.slice(0, 6).map(async ({ url, area }) => {
      if (visited.has(url)) return [];
      visited.add(url);
      const noFragment = url.split('#', 1)[0];
      let frameURL = url;
      let frame = await evaluate(inspectedWindow, frameURL);
      if (!frame && noFragment !== url) {
        frameURL = noFragment;
        frame = await evaluate(inspectedWindow, frameURL);
      }
      if (!frame) return [];

      frameVideos.push(...frame.videos.map(video => ({ ...video, frameURL, area: Math.min(video.area, area) })));
      return frame.frames.map(child => ({ ...child, area: Math.min(child.area, area) }));
    }));
    frames = children.flat().sort((a, b) => b.area - a.area);
  }

  const videos = frameVideos.length ? frameVideos : root.videos;
  videos.sort((a, b) => Number(b.started) - Number(a.started)
    || Number(a.buffering) - Number(b.buffering) || b.area - a.area);
  return { supported: true, playback: videos[0] ?? null };
}
