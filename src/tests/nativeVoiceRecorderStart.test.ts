import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import NativeVoiceRecorder from '@helpers/voiceRecorder/nativeVoiceRecorder';

const track = {stop: vi.fn()};
const close = vi.fn(() => Promise.resolve());
const addModule = vi.fn<(url: string) => Promise<void>>();

class FakeAudioContext {
  public state = 'running';
  public audioWorklet = {addModule};
  public close = close;

  public createMediaStreamSource() {
    return {connect: vi.fn(), disconnect: vi.fn()};
  }
}

describe('NativeVoiceRecorder start', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('navigator', {mediaDevices: {getUserMedia: () => Promise.resolve({getTracks: () => [track]})}});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('loads its worklet as a script of the app, not from a blob: address', async() => {
    addModule.mockRejectedValue(new Error('stop here'));
    await expect(new NativeVoiceRecorder().start()).rejects.toThrow('stop here');
    expect(addModule).toHaveBeenCalledWith(expect.stringMatching(/voiceCapture\.worklet/));
  });

  test('lets the microphone go when the worklet does not load', async() => {
    const error = new DOMException('Failed to load worklet module script', 'AbortError');
    addModule.mockRejectedValue(error);
    const recorder = new NativeVoiceRecorder();
    const onstart = vi.fn();
    recorder.onstart = onstart;

    await expect(recorder.start()).rejects.toBe(error);

    expect(track.stop).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(onstart).not.toHaveBeenCalled();
    expect(recorder.state).toBe('inactive');
  });

  test('logs a context that does not close and still rejects with the start error', async() => {
    const error = new Error('no worklet');
    const closeError = new Error('no close');
    addModule.mockRejectedValue(error);
    close.mockRejectedValueOnce(closeError);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(new NativeVoiceRecorder().start()).rejects.toBe(error);

    expect(log).toHaveBeenCalledWith('[NativeVoiceRecorder] close error:', closeError);
    log.mockRestore();
  });

  test('lets a microphone granted after the start was called off go at once', async() => {
    let grant: () => void;
    vi.stubGlobal('navigator', {mediaDevices: {getUserMedia: () => new Promise((resolve) => {
      grant = () => resolve({getTracks: () => [track]});
    })}});
    const recorder = new NativeVoiceRecorder();
    const started = recorder.start();

    await recorder.stop();
    grant();
    await started;

    expect(track.stop).toHaveBeenCalledOnce();
    expect(addModule).not.toHaveBeenCalled();
    expect(recorder.state).toBe('inactive');
  });

  test('says nothing of a worklet that fails after the start was called off', async() => {
    let fail: (error: Error) => void;
    addModule.mockImplementation(() => new Promise((resolve, reject) => fail = reject));
    const recorder = new NativeVoiceRecorder();
    const started = recorder.start();
    await vi.waitFor(() => expect(addModule).toHaveBeenCalled());

    await recorder.stop();
    fail(new DOMException('closed', 'AbortError'));

    await expect(started).resolves.toBeUndefined();
    expect(close).toHaveBeenCalledOnce();
  });
});
