import { evaluateInFrame } from './player.mjs';

// This function runs inside the player frame. Its state lasts for one capture.
function cacheCommand(command, source) {
  const key = '__telegramVideoAssistantCapture';
  if (command !== 'start') return globalThis[key]?.command(command, source) ?? null;
  globalThis[key]?.command('cancel');

  const limit = 384 * 1024 * 1024;
  const createURL = URL.createObjectURL;
  const revokeURL = URL.revokeObjectURL;
  const mediaPrototype = globalThis.MediaSource?.prototype;
  const bufferPrototype = globalThis.SourceBuffer?.prototype;
  const addBuffer = mediaPrototype?.addSourceBuffer;
  const append = bufferPrototype?.appendBuffer;
  const streams = new Map();
  const buffers = new WeakMap();
  const media = new WeakMap();
  const urls = new Map();
  let selected = null;
  let bytes = 0;
  let expiry = Date.now() + 30_000;
  let ordinary = null;
  let ordinaryLoading = false;
  let blobRead;
  let checkedSource = '';
  let protectedSource = false;
  let disposed = false;
  let timer;

  function create(object) {
    const address = Reflect.apply(createURL, this, [object]);
    if (!disposed && !protectedSource && !ordinary && mediaPrototype?.isPrototypeOf(object) && !selected && streams.size < 8) {
      const stream = { object, address, tracks: [], truncated: false };
      streams.set(address, stream);
      media.set(object, stream);
    }
    return address;
  }

  function add(type) {
    const buffer = Reflect.apply(addBuffer, this, [type]);
    const stream = media.get(this);
    if (stream && !disposed && !protectedSource && !ordinary && (!selected || stream === selected)) {
      const track = {
        type: type.toLowerCase(), stream, buffer, chunks: [], fragments: new Map(),
        size: 0, offset: 0, timelineChanged: false,
      };
      stream.tracks.push(track);
      buffers.set(buffer, track);
    }
    return buffer;
  }

  function appendData(data) {
    const result = Reflect.apply(append, this, [data]);
    const track = buffers.get(this);
    if (!track || disposed || protectedSource || ordinary || track.stream.truncated || (selected && selected !== track.stream)) return result;
    if (!/^(video|audio)\/(mp4|webm)(;|$)/.test(track.type)) return result;
    observeBufferedRange(track);
    const view = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data);
    const offset = this.timestampOffset || 0;
    if (!track.size) track.offset = offset;
    if (this.mode === 'sequence' || Math.abs(offset - track.offset) > 0.001) track.timelineChanged = true;
    const fragment = !track.timelineChanged && offset === track.offset && /^(video|audio)\/mp4(;|$)/.test(track.type)
      ? mp4FragmentKey(view) : null;
    const previous = fragment === null ? null : track.fragments.get(fragment);
    if (previous?.some(chunk => chunk.every((byte, index) => byte === view[index]))) return result;
    if (bytes + view.byteLength > limit) {
      track.stream.truncated = true;
      return result;
    }
    const chunk = view.slice();
    if (fragment === null) track.fragments.clear();
    else if (previous) previous.push(chunk);
    else track.fragments.set(fragment, [chunk]);
    track.chunks.push(chunk);
    track.size += view.byteLength;
    bytes += view.byteLength;
    return result;
  }

  function mp4FragmentKey(bytes) {
    // Only deduplicate complete media appends, never initialization data or partial boxes.
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let hasMedia = false;
    let awaitingData = false;
    for (let position = 0; position < bytes.length;) {
      if (position + 8 > bytes.length) return null;
      const length = data.getUint32(position);
      if (length < 8 || position + length > bytes.length) return null;
      const type = data.getUint32(position + 4);
      if (type === 0x6d6f6f66 && !awaitingData) awaitingData = true; // moof
      else if (type === 0x6d646174 && awaitingData) { // mdat
        hasMedia = true;
        awaitingData = false;
      } else if (type !== 0x73747970 && type !== 0x73696478) return null; // styp, sidx
      position += length;
    }
    if (!hasMedia || awaitingData) return null;
    // The key selects candidates only. Byte comparison decides whether to omit the append.
    let hash = 0;
    for (let index = 0; index < Math.min(bytes.length, 128); index++) hash = Math.imul(hash, 31) + bytes[index] | 0;
    return `${bytes.length}:${hash}`;
  }

  function observeBufferedRange(track) {
    try {
      const ranges = track.buffer.buffered;
      if (!ranges?.length) return;
      track.bufferedStart = Math.min(track.bufferedStart ?? Infinity, ranges.start(0));
      track.bufferedEnd = Math.max(track.bufferedEnd ?? -Infinity, ranges.end(ranges.length - 1));
    } catch {
      // A detached SourceBuffer can no longer report ranges. Keep the last observed range.
    }
  }

  function playerFor(address) {
    return [...document.querySelectorAll('video')].find(video => (video.currentSrc || video.src) === address);
  }

  function dispose() {
    disposed = true;
    clearInterval(timer);
    if (URL.createObjectURL === create) URL.createObjectURL = createURL;
    if (mediaPrototype?.addSourceBuffer === add) mediaPrototype.addSourceBuffer = addBuffer;
    if (bufferPrototype?.appendBuffer === appendData) bufferPrototype.appendBuffer = append;
    document.removeEventListener('encrypted', onEncrypted, true);
    removeEventListener('pagehide', dispose);
    clearMedia();
    if (globalThis[key] === api) delete globalThis[key];
  }

  function onEncrypted(event) {
    if (event.target?.tagName !== 'VIDEO') return;
    protectedSource = true;
    clearMedia();
  }

  function clearMedia() {
    for (const stream of streams.values()) {
      for (const track of stream.tracks) {
        track.chunks.length = 0;
        track.fragments.clear();
      }
      stream.tracks.length = 0;
    }
    for (const { address } of urls.values()) revokeURL.call(URL, address);
    urls.clear();
    streams.clear();
    selected = ordinary = null;
    blobRead = null;
    bytes = 0;
  }

  function match(address) {
    const player = playerFor(selected?.address || address);
    if (player?.mediaKeys) onEncrypted({ target: player });
    if (!player || protectedSource || selected || ordinary || !address.startsWith('blob:')) return;

    const stream = streams.get(address);
    if (stream) {
      selected = stream;
      for (const [otherAddress, other] of streams) {
        if (other === stream) continue;
        for (const track of other.tracks) {
          bytes -= track.size;
          track.chunks.length = 0;
          track.fragments.clear();
        }
        streams.delete(otherAddress);
      }
      return;
    }

    if (ordinaryLoading || checkedSource === address || URL.parse(address)?.origin !== location.origin) return;
    checkedSource = address;
    ordinaryLoading = true;
    fetch(address).then(response => {
      const type = response.headers.get('content-type') ?? '';
      const length = Number(response.headers.get('content-length'));
      if (!response.ok || !/^video\/(mp4|webm)(;|$)/i.test(type) || !length || length + bytes > limit) return null;
      return response.blob();
    }).then(blob => {
      if (blob?.size && blob.size + bytes <= limit && !protectedSource && globalThis[key] === api && !selected) {
        clearMedia();
        ordinary = blob;
      }
    }).catch(() => {}).finally(() => { ordinaryLoading = false; });
  }

  function status(address) {
    match(address);
    const captured = selected?.tracks ?? [];
    for (const track of captured) observeBufferedRange(track);
    const tracks = ordinary ? [{ size: ordinary.size, type: ordinary.type, index: 0 }]
      : captured.flatMap((track, index) => track.size ? [{
        size: track.size, type: track.type, index, offset: track.offset, timelineChanged: track.timelineChanged,
        bufferedStart: track.bufferedStart ?? null, bufferedEnd: track.bufferedEnd ?? null,
      }] : []);
    return {
      state: protectedSource ? 'protected' : ordinary ? 'complete' : selected ? 'stream' : 'waiting',
      tracks,
      complete: Boolean(ordinary || (selected && !selected.truncated && selected.object.readyState === 'ended')),
      truncated: Boolean(selected?.truncated),
    };
  }

  function readTrack({ index, start, end }) {
    const track = selected?.tracks[index];
    const size = ordinary && index === 0 ? ordinary.size : track?.size;
    if (!size || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
      || start < 0 || end > size || end <= start || end - start > 512 * 1024) return null;

    if (ordinary) {
      if (blobRead?.start === start && blobRead.end === end) return blobRead.result;
      const operation = { start, end, result: { pending: true } };
      blobRead = operation;
      ordinary.slice(start, end).arrayBuffer().then(buffer => {
        operation.result = btoa(binaryText(new Uint8Array(buffer)));
      }).catch(() => { operation.result = null; });
      return operation.result;
    }

    let position = 0;
    let binary = '';
    for (const chunk of track.chunks) {
      const from = Math.max(start - position, 0);
      const to = Math.min(end - position, chunk.length);
      if (from < to) binary += binaryText(chunk.subarray(from, to));
      position += chunk.length;
      if (position >= end) break;
    }
    return btoa(binary);
  }

  function binaryText(bytes) {
    let text = '';
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return text;
  }

  const api = {
    command(action, value) {
      expiry = Date.now() + 30_000;
      if (action === 'cancel') { dispose(); return true; }
      if (action === 'bind') return status(value || '');
      if (action === 'status') return status('');
      if (action === 'read' && !protectedSource && !playerFor(selected?.address)?.mediaKeys) return readTrack(value);
      if (action === 'file' && !protectedSource) {
        if (playerFor(selected?.address)?.mediaKeys) return null;
        const track = selected?.tracks[value];
        const size = ordinary?.size ?? track?.size;
        if (!size) return null;
        const previous = urls.get(value);
        if (previous?.size === size) return previous.address;
        const blob = ordinary ?? (track?.size ? new Blob(track.chunks, { type: track.type.split(';')[0] }) : null);
        if (!blob) return null;
        const address = createURL.call(URL, blob);
        if (previous) revokeURL.call(URL, previous.address);
        urls.set(value, { address, size });
        return address;
      }
      return null;
    },
  };

  URL.createObjectURL = create;
  if (mediaPrototype) mediaPrototype.addSourceBuffer = add;
  if (bufferPrototype) bufferPrototype.appendBuffer = appendData;
  document.addEventListener('encrypted', onEncrypted, true);
  addEventListener('pagehide', dispose, { once: true });
  timer = setInterval(() => { if (Date.now() > expiry) dispose(); }, 5_000);
  globalThis[key] = api;
  return status(source || '');
}

export function cacheInFrame(inspectedWindow, frameURL, command, value) {
  const expression = `(${cacheCommand.toString()})(${JSON.stringify(command)}, ${JSON.stringify(value ?? null)})`;
  return evaluateInFrame(inspectedWindow, expression, frameURL);
}

export function cacheTrackStream(inspectedWindow, frameURL, track) {
  let start = 0;
  return new ReadableStream({
    async pull(controller) {
      const end = Math.min(start + 512 * 1024, track.size);
      const read = () => cacheInFrame(inspectedWindow, frameURL, 'read', { index: track.index, start, end });
      let data = await read();
      const cutoff = Date.now() + 5_000;
      while (data?.pending && Date.now() < cutoff) {
        await new Promise(resolve => setTimeout(resolve, 30));
        data = await read();
      }
      const piece = typeof data === 'string' ? atob(data) : '';
      if (piece.length !== end - start) throw new Error('Incomplete capture');
      controller.enqueue(Uint8Array.from(piece, character => character.charCodeAt(0)));
      start = end;
      if (start === track.size) controller.close();
    },
  }, { highWaterMark: 0 });
}
