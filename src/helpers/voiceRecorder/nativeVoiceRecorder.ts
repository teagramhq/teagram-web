// Native voice recorder built on the standard web platform — no WASM:
//   getUserMedia → AudioContext(48k) → AudioWorklet (PCM tap) →
//     WebCodecs AudioEncoder (opus) → OGG/Opus muxer.
//
// Mirrors the parts of the opus-recorder API that input.ts uses, so the
// caller can swap implementations without conditionals at the use site.

import OggOpusWriter from './oggOpusWriter';
import isNativeVoiceRecorderSupported from './isNativeSupported';
import getStream from '@lib/calls/helpers/getStream';
import {VOICE_CAPTURE_PROCESSOR} from '@helpers/voiceRecorder/voiceCaptureProtocol';
import voiceCaptureWorkletUrl from '@helpers/voiceRecorder/voiceCapture.worklet.ts?worker&url';

export {isNativeVoiceRecorderSupported};

const WORKLET_BUFFER_SIZE = 2048;
const ENCODER_SAMPLE_RATE = 48000;
const DEFAULT_BITRATE = 32000;
const DEFAULT_FRAME_DURATION_US = 20000;
const DEFAULT_OPUS_FRAME_SAMPLES = (DEFAULT_FRAME_DURATION_US * ENCODER_SAMPLE_RATE) / 1_000_000;

export interface NativeVoiceRecorderConfig {
  encoderSampleRate?: number;
  numberOfChannels?: number;
  encoderBitRate?: number;
  mediaTrackConstraints?: boolean | MediaTrackConstraints;
}

type State = 'inactive' | 'recording' | 'paused';

export default class NativeVoiceRecorder {
  public sourceNode: MediaStreamAudioSourceNode;
  public state: State = 'inactive';

  public onstart: () => void = () => {};
  public onstop: () => void = () => {};
  public onpause: () => void = () => {};
  public onresume: () => void = () => {};
  public ondataavailable: (data: Uint8Array) => void = () => {};

  private config: Required<Pick<NativeVoiceRecorderConfig, 'encoderSampleRate' | 'numberOfChannels' | 'encoderBitRate'>> & {
    mediaTrackConstraints: boolean | MediaTrackConstraints
  };

  private stream: MediaStream;
  // A start() under way. stop() calls it off, and what it holds is let go there
  // and then, however long its worklet takes to load.
  private pendingStart: {canceled?: boolean, release?: () => Promise<void>};
  private audioContext: AudioContext;
  private workletNode: AudioWorkletNode;
  private encoder: AudioEncoder;
  private writer: OggOpusWriter;
  private encoderTimestampUs = 0;
  private opusHeadCaptured = false;
  public notifySamples: (samples: Float32Array) => void;

  static isSupported = isNativeVoiceRecorderSupported;

  constructor(config: NativeVoiceRecorderConfig = {}) {
    this.config = {
      encoderSampleRate: config.encoderSampleRate ?? ENCODER_SAMPLE_RATE,
      numberOfChannels: config.numberOfChannels ?? 1,
      encoderBitRate: config.encoderBitRate ?? DEFAULT_BITRATE,
      mediaTrackConstraints: config.mediaTrackConstraints ?? true
    };
  }

  // Choose the microphone to record with (empty/undefined = OS default). The
  // caller passes the user's pick from Settings → Speakers and Camera
  // (appSettings.callDevices.microphoneId), same source as calls. Applied on the
  // next start().
  public setMicrophoneId(microphoneId?: string) {
    this.config.mediaTrackConstraints = microphoneId ? {deviceId: {exact: microphoneId}} : true;
  }

  public async start(): Promise<void> {
    if(this.state !== 'inactive') return;
    const pending: NativeVoiceRecorder['pendingStart'] = this.pendingStart = {};

    // Reuse the call stack's getUserMedia chokepoint: if the selected mic is
    // gone it strips the deviceId, clears the stale appSettings.callDevices.
    // microphoneId and retries on the OS default — same self-healing as calls.
    const stream = await getStream({audio: this.config.mediaTrackConstraints});
    if(pending.canceled) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    this.stream = stream;
    pending.release = () => this.abortStart();

    try {
      this.audioContext = new AudioContext({sampleRate: this.config.encoderSampleRate});
      this.sourceNode = this.audioContext.createMediaStreamSource(this.stream);

      await this.audioContext.audioWorklet.addModule(voiceCaptureWorkletUrl);
      if(pending.canceled) return;

      this.workletNode = new AudioWorkletNode(this.audioContext, VOICE_CAPTURE_PROCESSOR, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [this.config.numberOfChannels],
        processorOptions: {bufferSize: WORKLET_BUFFER_SIZE}
      });

      this.writer = new OggOpusWriter({
        channels: this.config.numberOfChannels,
        inputSampleRate: this.config.encoderSampleRate
      });

      this.encoder = new AudioEncoder({
        output: (chunk, metadata) => this.onEncoderChunk(chunk, metadata),
        error: (err) => console.error('[NativeVoiceRecorder] encoder error:', err)
      });

      this.encoder.configure({
        codec: 'opus',
        sampleRate: this.config.encoderSampleRate,
        numberOfChannels: this.config.numberOfChannels,
        bitrate: this.config.encoderBitRate
      });

      this.workletNode.port.onmessage = (e: MessageEvent<Float32Array>) => this.onWorkletMessage(e.data);

      this.sourceNode.connect(this.workletNode);
      // AudioWorkletNode needs a downstream consumer for process() to be called;
      // outputs are silent (we never write to them).
      this.workletNode.connect(this.audioContext.destination);
    } catch(err) {
      // a called off start has its context closed under it: nothing to report
      if(pending.canceled) return;
      this.pendingStart = undefined;
      await this.abortStart();
      throw err;
    }

    this.pendingStart = undefined;
    this.state = 'recording';
    this.encoderTimestampUs = 0;
    this.opusHeadCaptured = false;
    this.onstart();
  }

  // A recording that could not start holds on to nothing, the microphone first.
  private async abortStart() {
    this.stream.getTracks().forEach((t) => t.stop());
    if(this.encoder && this.encoder.state !== 'closed') {
      this.encoder.close();
    }

    await this.audioContext?.close().catch((err) => console.error('[NativeVoiceRecorder] close error:', err));
  }

  private onWorkletMessage(samples: Float32Array) {
    if(this.state !== 'recording') return;
    if(this.notifySamples) this.notifySamples(samples);
    const numberOfFrames = samples.length / this.config.numberOfChannels;
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate: this.config.encoderSampleRate,
      numberOfFrames,
      numberOfChannels: this.config.numberOfChannels,
      timestamp: this.encoderTimestampUs,
      data: samples.slice()
    });
    this.encoderTimestampUs += (numberOfFrames * 1_000_000) / this.config.encoderSampleRate;
    try {
      this.encoder.encode(audioData);
    } catch(err) {
      console.error('[NativeVoiceRecorder] encode error:', err);
    }
    audioData.close();
  }

  private onEncoderChunk(chunk: EncodedAudioChunk, metadata?: EncodedAudioChunkMetadata) {
    if(!this.opusHeadCaptured && metadata?.decoderConfig?.description) {
      const desc = metadata.decoderConfig.description;
      let bytes: Uint8Array;
      if(desc instanceof ArrayBuffer) {
        bytes = new Uint8Array(desc);
      } else {
        const view = desc as ArrayBufferView;
        bytes = new Uint8Array(view.buffer as ArrayBuffer, view.byteOffset, view.byteLength);
      }
      this.writer.setOpusHead(bytes);
      this.opusHeadCaptured = true;
    }

    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);

    const durationUs = chunk.duration ?? DEFAULT_FRAME_DURATION_US;
    const durationSamples = Math.round((durationUs * ENCODER_SAMPLE_RATE) / 1_000_000) || DEFAULT_OPUS_FRAME_SAMPLES;
    this.writer.writePacket(data, durationSamples);
  }

  // Pause keeps the worklet → encoder pipeline wired up but ignores incoming
  // PCM samples. The encoder is flushed so the OGG snapshot is playable.
  public async pause(): Promise<void> {
    if(this.state !== 'recording') return;
    this.state = 'paused';
    if(this.encoder && this.encoder.state !== 'closed') {
      try {
        await this.encoder.flush();
      } catch(e) {}
    }
    this.onpause();
  }

  public resume(): void {
    if(this.state !== 'paused') return;
    this.state = 'recording';
    this.onresume();
  }

  // Build a playable OGG of everything captured so far without ending the
  // recording. Used to preview the in-progress voice message during pause.
  public getSnapshot(): Uint8Array {
    return this.writer ? this.writer.snapshot() : new Uint8Array(0);
  }

  public async stop(): Promise<void> {
    if(this.state === 'inactive') {
      const pending = this.pendingStart;
      if(pending && !pending.canceled) {
        pending.canceled = true;
        await pending.release?.();
      }

      return;
    }

    this.state = 'inactive';

    try {
      this.sourceNode?.disconnect();
    } catch(e) {}
    if(this.workletNode) {
      try {
        this.workletNode.disconnect();
      } catch(e) {}
      this.workletNode.port.onmessage = null;
    }

    if(this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
    }

    if(this.encoder && this.encoder.state !== 'closed') {
      try {
        await this.encoder.flush();
      } catch(e) {
        console.error('[NativeVoiceRecorder] flush error:', e);
      }
      try {
        this.encoder.close();
      } catch(e) {}
    }

    const ogg = this.writer ? this.writer.finalize() : new Uint8Array(0);

    if(this.audioContext && this.audioContext.state !== 'closed') {
      try {
        await this.audioContext.close();
      } catch(e) {}
    }

    this.ondataavailable(ogg);
    this.onstop();
  }
}
