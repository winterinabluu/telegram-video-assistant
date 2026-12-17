import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cacheInFrame } from '../视频助手/cache.mjs';
import { mergeCachedTracks } from '../视频助手/merge.mjs';
import {
  BlobSource, BufferTarget, EncodedAudioPacketSource, EncodedPacket, EncodedPacketSink,
  EncodedVideoPacketSource, Input, MP4, Mp4OutputFormat, Output,
} from '../视频助手/vendor/mediabunny.mjs';

const hex = value => new Uint8Array(Buffer.from(value, 'hex'));

async function makeTrack(video) {
  const source = video ? new EncodedVideoPacketSource('avc') : new EncodedAudioPacketSource('aac');
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 0.5 }),
    target: new BufferTarget(),
  });
  if (video) output.addVideoTrack(source);
  else output.addAudioTrack(source);
  const decoderConfig = video
    ? { codec: 'avc1.42001e', codedWidth: 16, codedHeight: 16, description: hex('0142001effe100096742001ef4f200000001000468ce3c80') }
    : { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, description: hex('1190') };
  const data = hex(video ? '000000026588' : '211004608c1c');
  await output.start();
  for (let index = 0; index < 8; index++) {
    await source.add(new EncodedPacket(data, 'key', index / 4, 0.25), index === 0 ? { decoderConfig } : undefined);
  }
  source.close();
  await output.finalize();

  const bytes = Buffer.from(output.target.buffer);
  const segments = [];
  let start = 0;
  for (let position = 0; position < bytes.length;) {
    const end = position + bytes.readUInt32BE(position);
    const type = bytes.toString('ascii', position + 4, position + 8);
    if (type === 'moov' || type === 'mdat') {
      segments.push(bytes.subarray(start, end));
      start = end;
    }
    position = end;
  }
  return segments;
}

test('capture and merge fragmented MP4', async context => {
  const [video, audio] = await Promise.all([makeTrack(true), makeTrack(false)]);
  const repeated = video[1];
  assert.ok(repeated);
  const videoSize = Buffer.concat(video).length;
  const player = {};
  globalThis.SourceBuffer = class {
    mode = 'segments';
    timestampOffset = 0;
    appendBuffer() {}
  };
  globalThis.MediaSource = class extends Blob {
    readyState = 'open';
    addSourceBuffer() { return new SourceBuffer(); }
  };
  globalThis.document = { querySelectorAll: () => [player], addEventListener() {}, removeEventListener() {} };
  globalThis.addEventListener = globalThis.removeEventListener = () => {};
  const inspectedWindow = {
    eval(expression, options, callback) {
      callback(eval(expression));
    },
  };
  const command = (action, value) => cacheInFrame(inspectedWindow, null, action, value);

  async function capture(appendAgain, check) {
    await command('start');
    const stream = new MediaSource();
    player.src = URL.createObjectURL(stream);
    try {
      const videoBuffer = stream.addSourceBuffer('video/mp4');
      const audioBuffer = stream.addSourceBuffer('audio/mp4');
      for (const segment of video) videoBuffer.appendBuffer(segment);
      for (const segment of audio) audioBuffer.appendBuffer(segment);
      await command('bind', player.src);
      appendAgain(videoBuffer);
      stream.readyState = 'ended';
      await check(await command('status'));
    } finally {
      await command('cancel');
      URL.revokeObjectURL(player.src);
    }
  }

  await context.test('reproduces timestamp failure with an unfiltered repeat', async () => {
    const inputs = [Buffer.concat([...video, repeated]), Buffer.concat(audio)];
    const tracks = inputs.map((input, index) => ({ index, size: input.length }));
    const read = async ({ index, start, end }) => inputs[index].subarray(start, end).toString('base64');
    await assert.rejects(mergeCachedTracks({ video: tracks[0], audio: tracks[1] }, read), /Timestamps cannot be smaller/);
  });

  await context.test('exports both tracks after dropping an identical fragment', () =>
    capture(buffer => buffer.appendBuffer(repeated), async status => {
      assert.equal(status.complete, true);
      assert.equal(status.tracks[0].size, videoSize);
      const [videoTrack, audioTrack] = status.tracks;
      const result = await mergeCachedTracks({ video: videoTrack, audio: audioTrack }, range => command('read', range));
      assert.equal(result.type, 'video/mp4');
      const input = new Input({ formats: [MP4], source: new BlobSource(result) });
      try {
        const tracks = await input.getTracks();
        assert.deepEqual(tracks.map(track => track.type).sort(), ['audio', 'video']);
        for (const track of tracks) {
          let count = 0;
          for await (const packet of new EncodedPacketSink(track).packets()) count++;
          assert.equal(count, 8);
        }
      } finally {
        input.dispose();
      }
    }));

  await context.test('retains data when the player shifts the timeline', () =>
    capture(buffer => {
      buffer.timestampOffset = 2;
      buffer.appendBuffer(repeated);
    }, status => {
      assert.equal(status.tracks[0].timelineChanged, true);
      assert.equal(status.tracks[0].size, videoSize + repeated.length);
    }));

  await context.test('retains a partial append', () =>
    capture(buffer => buffer.appendBuffer(repeated.subarray(0, -1)), status => {
      assert.equal(status.tracks[0].size, videoSize + repeated.length - 1);
    }));
});
