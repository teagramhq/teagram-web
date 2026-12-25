import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import ChatRecording from '@components/chat/recording/chatRecording';
import NativeVoiceRecorder from '@helpers/voiceRecorder/nativeVoiceRecorder';

// Modules the recording imports ask the page's server for resources; there is none here.
vi.hoisted(() => {
  globalThis.fetch = () => new Promise<Response>(() => {});
});

// The composer brings the whole app with it, which these tests have no use for.
vi.mock('@components/chat/input', () => ({POSTING_NOT_ALLOWED_MAP: {}}));
vi.mock('@components/popups/peer', () => ({default: vi.fn()}));
vi.mock('@components/toast', () => ({toast: vi.fn(), toastNew: vi.fn()}));
vi.mock('@components/appMediaPlaybackController', () => ({default: {}}));
vi.mock('@components/wrappers/peerTitle', () => ({default: vi.fn()}));
vi.mock('@components/chat/paidMessagesInterceptor', () => ({PAYMENT_REJECTED: {}}));
vi.mock('@components/chat/voiceRecording/voiceRecordingPanel', () => ({default: class {}}));
vi.mock('@components/chat/recording/videoRecordingPanel', () => ({createVideoRecordingPanel: vi.fn()}));

const track = {stop: vi.fn()};
const getUserMedia = vi.fn(() => Promise.resolve({getTracks: () => [track]}));
let loadWorklet: () => void;
const addModule = vi.fn(() => new Promise<void>((resolve) => loadWorklet = resolve));

class FakeAudioContext {
  public audioWorklet = {addModule};
  public close = () => Promise.resolve();

  public createMediaStreamSource() {
    return {connect: vi.fn(), disconnect: vi.fn()};
  }
}

// Only what starting and tearing down a voice recording reads of the chat.
function createRecording() {
  const recording: any = Object.create(ChatRecording.prototype);
  return Object.assign(recording, {
    active: false,
    destroyed: false,
    isStartingRecording: false,
    recorder: new NativeVoiceRecorder(),
    input: {
      chat: {
        peerId: {isAnyChat: () => true},
        getMessageSendingParams: () => ({}),
        canSend: () => Promise.resolve(true)
      },
      chatInput: document.createElement('div'),
      verifyEphemeralCommand: () => true,
      isEphemeralComposerMode: () => false,
      showSlowModeTooltipIfNeeded: () => Promise.resolve(false)
    }
  });
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('ChatRecording while the recorder is starting', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('navigator', {mediaDevices: {getUserMedia}});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('teardown lets the microphone go without waiting for the worklet', async() => {
    const recording = createRecording();
    recording.startRecordingNow('voice');
    await vi.waitFor(() => expect(addModule).toHaveBeenCalled());

    recording.destroy();
    expect(track.stop).toHaveBeenCalled();

    loadWorklet();
    await settle();
    expect(recording.recorder.state).toBe('inactive');
  });

  test('a second activation while the worklet loads asks for no second microphone', async() => {
    const recording = createRecording();
    recording.startRecordingNow('voice');
    await vi.waitFor(() => expect(addModule).toHaveBeenCalled());
    await settle();

    recording.startRecordingNow('voice');
    await settle();
    expect(getUserMedia).toHaveBeenCalledOnce();

    recording.destroy();
    loadWorklet();
    await settle();
  });
});
