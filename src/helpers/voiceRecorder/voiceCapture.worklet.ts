/**
 * The AudioWorklet half of the voice recorder (nativeVoiceRecorder.ts): hands
 * the first channel's PCM to the page in blocks of the asked size.
 *
 * A file of the app's own origin rather than a `blob:` one, which the page's
 * Content-Security-Policy refuses as a script.
 */
import {VOICE_CAPTURE_PROCESSOR} from '@helpers/voiceRecorder/voiceCaptureProtocol';

// AudioWorkletGlobalScope, which TypeScript's DOM library does not describe.
declare class AudioWorkletProcessor {
  public readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processor: new (options: AudioWorkletNodeOptions) => AudioWorkletProcessor
): void;

class VoiceCaptureProcessor extends AudioWorkletProcessor {
  private bufferSize: number;
  private buffer: Float32Array;
  private bufferIndex: number;

  constructor(options: AudioWorkletNodeOptions) {
    super();
    this.bufferSize = options?.processorOptions?.bufferSize || 2048;
    this.buffer = new Float32Array(this.bufferSize);
    this.bufferIndex = 0;
  }

  public process(inputs: Float32Array[][]) {
    const channel = inputs[0]?.[0];
    if(!channel?.length) return true;

    let i = 0;
    while(i < channel.length) {
      const toCopy = Math.min(this.bufferSize - this.bufferIndex, channel.length - i);
      this.buffer.set(channel.subarray(i, i + toCopy), this.bufferIndex);
      this.bufferIndex += toCopy;
      i += toCopy;
      if(this.bufferIndex === this.bufferSize) {
        this.port.postMessage(this.buffer.slice(0));
        this.bufferIndex = 0;
      }
    }

    return true;
  }
}

registerProcessor(VOICE_CAPTURE_PROCESSOR, VoiceCaptureProcessor);
