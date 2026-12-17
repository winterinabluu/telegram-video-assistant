import {
  BufferTarget, CustomSource, EncodedAudioPacketSource, EncodedPacketSink, EncodedVideoPacketSource,
  Input, MP4, Mp4OutputFormat, Output, WEBM, WebMOutputFormat,
} from './vendor/mediabunny.mjs';

export async function readCachedRange(readChunk, track, start, end) {
  const result = new Uint8Array(end - start);
  const chunkSize = 512 * 1024;
  for (let offset = start; offset < end; offset += chunkSize) {
    const limit = Math.min(offset + chunkSize, end);
    const encoded = await readChunk({ index: track.index, start: offset, end: limit });
    if (typeof encoded !== 'string') throw new Error('Capture is unavailable');
    const data = atob(encoded);
    if (data.length !== limit - offset) throw new Error('Incomplete capture');
    for (let i = 0; i < data.length; i++) result[offset - start + i] = data.charCodeAt(i);
  }
  return result;
}

export async function mergeCachedTracks(pair, readChunk) {
  const openTrack = track => new Input({
    formats: [MP4, WEBM],
    source: new CustomSource({
      getSize: () => track.size,
      read: (start, end) => readCachedRange(readChunk, track, start, end),
      prefetchProfile: 'network',
    }),
  });
  const video = openTrack(pair.video);
  const audio = openTrack(pair.audio);
  let output;

  try {
    const [videoTrack, audioTrack] = await Promise.all([video.getPrimaryVideoTrack(), audio.getPrimaryAudioTrack()]);
    if (!videoTrack || !audioTrack) throw new Error('Missing track');
    const [videoCodec, audioCodec, videoConfig, audioConfig, videoStart, audioStart] = await Promise.all([
      videoTrack.getCodec(), audioTrack.getCodec(), videoTrack.getDecoderConfig(), audioTrack.getDecoderConfig(),
      videoTrack.getFirstTimestampOrNull(), audioTrack.getFirstTimestampOrNull(),
    ]);
    if (!videoCodec || !audioCodec || !videoConfig || !audioConfig || videoStart === null || audioStart === null) {
      throw new Error('Missing codec or packets');
    }

    const mp4 = new Mp4OutputFormat({ fastStart: false });
    const webm = new WebMOutputFormat();
    const candidates = await video.getFormat() === WEBM ? [webm, mp4] : [mp4, webm];
    const format = candidates.find(candidate => candidate.getSupportedVideoCodecs().includes(videoCodec)
      && candidate.getSupportedAudioCodecs().includes(audioCodec));
    if (!format) throw new Error('Unsupported codecs');
    output = new Output({ format, target: new BufferTarget() });

    // Sequence mode can shift the encoded timestamps. Use the starts Chrome actually played.
    const adjusted = pair.video.timelineChanged || pair.audio.timelineChanged;
    const playbackStart = (track, start) => adjusted && Number.isFinite(track.bufferedStart)
      ? track.bufferedStart : start + (track.offset ?? 0);
    const videoTime = playbackStart(pair.video, videoStart);
    const audioTime = playbackStart(pair.audio, audioStart);
    const origin = Math.min(videoTime, audioTime);
    const videoPackets = new EncodedVideoPacketSource(videoCodec);
    const audioPackets = new EncodedAudioPacketSource(audioCodec);
    output.addVideoTrack(videoPackets, { rotation: await videoTrack.getRotation() });
    output.addAudioTrack(audioPackets);
    await output.start();
    const [videoEnd, audioEnd] = await Promise.all([
      copyPackets(videoTrack, videoPackets, videoConfig, videoTime - videoStart - origin),
      copyPackets(audioTrack, audioPackets, audioConfig, audioTime - audioStart - origin),
    ]);
    checkPlaybackSpan(pair.video, videoEnd - videoStart);
    checkPlaybackSpan(pair.audio, audioEnd - audioStart);
    await output.finalize();
    return new Blob([output.target.buffer], { type: `video/${format.fileExtension.slice(1)}` });
  } catch (error) {
    if (output) await output.cancel();
    throw error;
  } finally {
    video.dispose();
    audio.dispose();
  }
}

function checkPlaybackSpan(track, encodedSpan) {
  if (!track.timelineChanged || !Number.isFinite(track.bufferedStart) || !Number.isFinite(track.bufferedEnd)) return;
  const playbackSpan = track.bufferedEnd - track.bufferedStart;
  if (Math.abs(encodedSpan - playbackSpan) > 0.25) throw new Error('Playback timeline changed');
}

async function copyPackets(track, output, decoderConfig, offset) {
  const packets = new EncodedPacketSink(track);
  let first = true;
  let end = -Infinity;
  for await (const packet of packets.packets()) {
    const shifted = offset ? packet.clone({ timestamp: packet.timestamp + offset }) : packet;
    await output.add(shifted, first ? { decoderConfig } : undefined);
    first = false;
    end = Math.max(end, packet.timestamp + packet.duration);
  }
  output.close();
  return end;
}
