import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import ChatInput from '@components/chat/input';
import {ChatType} from '@components/chat/chatType';
import {mountChatInputEditor} from '@/tests/helpers/chatInputEditor';
import {toastNew} from '@components/toast';
import {showReplyPickerPopup} from '@components/popups/pickUser';
import {setCurrentAccount} from '@lib/accounts/getCurrentAccount';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import rootScope from '@lib/rootScope';

vi.mock('@components/popups/pickUser', async(importOriginal) => ({
  ...await importOriginal<typeof import('@components/popups/pickUser')>(),
  showReplyPickerPopup: vi.fn()
}));
vi.mock('@lib/appImManager', () => ({AppImManager: class {}, APP_TABS: {}, default: {}}));
vi.mock('@components/toast', () => ({toast: vi.fn(), toastNew: vi.fn()}));
vi.mock('@components/peerTitle', () => ({default: class {
  public element = document.createElement('span');
}}));
vi.mock('@components/wrappers/messageForReply', () => ({default: async() => document.createTextNode('')}));

/**
 * Messages sent from the field in quick succession. The rule, written before the code, as Android has it: the
 * field is read as it is pressed and let go of whole as the message goes, once the checks before the send (slow
 * mode, payment) are through, with its reply and effect; one the checks stop stays in the field as it was. A
 * press while a message is on its way out of the field does nothing. Send Without Sound and Schedule Message act
 * on their press at once and are no mode.
 */

let mounted: ReturnType<typeof mountChatInputEditor>;
afterEach(() => {
  mounted?.editor.destroy();
  mounted?.input.remove();
  vi.restoreAllMocks();
});

type Sent = {text: string, replyToMsgId: number, silent: boolean, scheduleDate: number};

function setup() {
  mounted = mountChatInputEditor();
  const {editor, input} = mounted;
  const sent: Sent[] = [];
  /** the messages whose checks before the send have begun */
  const checking: string[] = [];
  /** what the checks before a send come to: sent, or not (`false`), or thrown */
  let check: () => Promise<boolean> = async() => true;
  /** what goes after the field was let go (a forwarded message looked up) */
  let afterSending: () => Promise<void> = async() => {};
  vi.spyOn(ChatInput, 'sendMessageWithForward').mockImplementation(async({sendingParams, forwarding, onSending}) => {
    const {replyToMsgId, silent, scheduleDate} = sendingParams;
    const {value} = editor.getRichValue(false, false); // read off the field first, as the real one does
    checking.push(value);
    if(!await check()) return false;
    const messageCount = (value ? 1 : 0) + (forwarding ? 1 : 0);
    if(messageCount) {
      onSending?.(value ? 1 : 0);
      sent.push({text: value, replyToMsgId, silent, scheduleDate});
      await afterSending();
    }
    return {value, messageCount, queued: Promise.resolve(true), unqueued: Promise.resolve(undefined)};
  });

  let chatGeneration = 0;
  let effect: DocId;
  const host = Object.assign(Object.create(ChatInput.prototype), {
    chat: {
      type: ChatType.Chat,
      peerId: 42,
      bubbles: {readAllHistory: vi.fn()},
      getMessageSendingParams: () => ({
        peerId: 42,
        replyToMsgId: host.replyToMsgId,
        silent: host.sendSilent,
        scheduleDate: host.scheduleDate,
        effect: host.effect()
      })
    },
    messageInput: input,
    richMessageInput: {editor, field: {input}, cancelMedia: vi.fn()},
    inputValueGeneration: 0,
    ownSends: [],
    managers: {
      appMessagesManager: {editMessage: vi.fn(async() => {})},
      appEmojiManager: {pushRecentEmoji: vi.fn()}
    },
    // the chat's: one taken in the next chat is that chat's, and alive
    getMiddleware: () => {
      const generation = chatGeneration;
      return () => generation === chatGeneration;
    },
    effect: () => effect,
    setEffect: (value: DocId) => effect = value,
    verifyEphemeralCommand: vi.fn(() => true),
    getDefaultParamsForSlowModeTooltip: (): undefined => undefined,
    isDroppingCaptions: () => false,
    clearInput: vi.fn((_canSetDraft?: boolean, _fireEvent?: boolean, value: string | {text: string, entities: any[]} = '') => {
      ++host.inputValueGeneration;
      effect = undefined;
      if(typeof(value) === 'string') editor.setTextWithEntities(value);
      else editor.setTextWithEntities(value.text, value.entities);
    }),
    clearHelper: vi.fn(() => host.replyToMsgId = host.forwarding = undefined),
    onMessageInput: vi.fn(),
    setMessageInputExpanded: vi.fn(),
    updateSendBtn: vi.fn()
  }) as any;

  const type = (text: string) => {
    editor.focusAtEnd();
    editor.replaceSelection(text);
  };

  return {
    host,
    editor,
    sent,
    checking,
    type,
    /** the field is taken to another chat (`cleanup`) */
    leaveChat() {
      ++chatGeneration;
      host.cleanup();
    },
    /** sends whose checks wait until released, to be sent or not */
    holdSends() {
      const held: Array<(sent: boolean) => void> = [];
      check = () => new Promise<boolean>((resolve) => held.push(resolve));
      return (sent = true) => held.splice(0).forEach((resolve) => resolve(sent));
    },
    /** the rest of a send, after the field was let go, waits until released */
    holdAfterSending() {
      const held: Array<() => void> = [];
      afterSending = () => new Promise<void>((resolve) => held.push(resolve));
      return () => held.splice(0).forEach((resolve) => resolve());
    },
    failSends(how: 'refused' | 'thrown') {
      check = async() => {
        if(how === 'thrown') throw new Error('the slow mode check failed');
        return false;
      };
    },
    field() {
      return editor.getRichValue(false, false).value;
    }
  };
}

test('keeps a message in the field while it is checked, and takes it off as it goes', async() => {
  const {host, sent, checking, type, field, holdSends} = setup();
  const release = holdSends();
  type('first');
  const sending = host.sendMessage();

  await vi.waitFor(() => expect(checking).toEqual(['first']));
  expect(field()).toBe('first');
  release();
  await sending;

  expect(sent.map(({text}) => text)).toEqual(['first']);
  expect(field()).toBe('');
});

test('sends nothing a second time when Enter is pressed again while it is checked', async() => {
  const {host, sent, checking, type, holdSends} = setup();
  const release = holdSends();
  type('once');
  const first = host.sendMessage();
  const second = host.sendMessage(); // while the first is on its way out of the field
  await vi.waitFor(() => expect(checking).toHaveLength(1));
  release();
  await Promise.all([first, second]);

  expect(sent.map(({text}) => text)).toEqual(['once']);
  expect(checking).toEqual(['once']);
});

test('sends the next message pressed once the field was let go, while the rest of the one before still goes', async() => {
  const {host, sent, type, field, holdAfterSending} = setup();
  const release = holdAfterSending();
  type('a');
  const first = host.sendMessage();
  await vi.waitFor(() => expect(field()).toBe(''));
  type('b');
  host.sendSilent = true;
  const second = host.sendMessage();
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  release();
  await Promise.all([first, second]);

  expect(sent.map(({text, silent}) => [text, silent])).toEqual([['a', undefined], ['b', true]]);
});

test('gives a reply, Send Without Sound and Schedule Message to the message they were chosen for only', async() => {
  const {host, sent, type} = setup();
  const press = async(text: string, choose?: () => boolean) => {
    type(text);
    await host.sendMessage(!!choose?.());
  };

  await press('a', () => (host.replyToMsgId = 7, host.sendSilent = true, false));
  await press('b');
  await press('c', () => (host.scheduleDate = 1e10, true));
  await press('d');

  expect(sent.map(({text, replyToMsgId, silent, scheduleDate}) => [text, replyToMsgId, silent, scheduleDate])).toEqual([
    ['a', 7, true, undefined],
    ['b', undefined, undefined, undefined],
    ['c', undefined, undefined, 1e10],
    ['d', undefined, undefined, undefined]
  ]);
});

describe('a message the checks stop', () => {
  test.each(['refused', 'thrown'] as const)('stays in the field as it was when its send is %s', async(how) => {
    const {host, type, field, failSends} = setup();
    failSends(how);
    host.replyToMsgId = 7;
    host.setEffect('5');
    type('stays');

    await host.sendMessage().catch(() => {});

    expect(field()).toBe('stays');
    expect(host.replyToMsgId).toBe(7);
    expect(host.effect()).toBe('5');
    expect(host.clearInput).not.toHaveBeenCalled();
    expect(host.clearHelper).not.toHaveBeenCalled();
  });

  test.each(['sends nothing', 'is refused'] as const)(
    'leaves no Send Without Sound behind for the next message when a press %s',
    async(outcome) => {
      const {host, sent, type, failSends} = setup();
      if(outcome === 'is refused') {
        failSends('refused');
        type('a');
      }
      host.sendSilent = true;
      await host.sendMessage();

      expect(host.sendSilent).toBeUndefined();
      expect(sent).toEqual([]);
    }
  );
});

test('lets the whole field go as a message goes, with what was typed and chosen while it was checked', async() => {
  const {host, sent, type, field, holdSends} = setup();
  const release = holdSends();
  host.replyToMsgId = 7;
  type('a');
  const sending = host.sendMessage();
  await vi.waitFor(() => expect(ChatInput.sendMessageWithForward).toHaveBeenCalledOnce());
  type(' b');
  host.replyToMsgId = 9;
  host.setEffect('6');
  release();
  await sending;

  expect(sent.map(({text, replyToMsgId}) => [text, replyToMsgId])).toEqual([['a', 7]]);
  expect(field()).toBe('');
  expect(host.replyToMsgId).toBeUndefined();
  expect(host.effect()).toBeUndefined();
});

test('sends a message whose chat is left while it is checked, and leaves the next chat\'s field alone', async() => {
  const {host, sent, checking, type, field, holdSends, leaveChat} = setup();
  const release = holdSends();
  type('a');
  const first = host.sendMessage();
  const second = host.sendMessage(); // pressed again in that chat
  await vi.waitFor(() => expect(checking).toEqual(['a']));

  leaveChat();
  type('in the next chat');
  release();
  await Promise.all([first, second]);

  expect(sent.map(({text}) => text)).toEqual(['a']);
  expect(checking).toEqual(['a']);
  expect(field()).toBe('in the next chat');
  expect(host.verifyEphemeralCommand).toHaveBeenCalledOnce(); // the second press did nothing
});

test('saves an edit on its own, without waiting for a send under way', async() => {
  const {host, type, holdSends} = setup();
  const release = holdSends();
  type('a');
  const first = host.sendMessage();
  await vi.waitFor(() => expect(ChatInput.sendMessageWithForward).toHaveBeenCalledOnce());

  host.editMsgId = 5;
  host.editMessage = {_: 'message', mid: 5, peerId: 42, message: 'old', pFlags: {}};
  type('edited');
  await host.sendMessage();

  expect(host.managers.appMessagesManager.editMessage).toHaveBeenCalledOnce();
  release();
  await first;
});

test('takes Send Without Sound in a scheduled chat on to the time picked for it', async() => {
  const {host, sent, type} = setup();
  host.chat.type = ChatType.Scheduled;
  host.scheduleSending = vi.fn();
  type('later');
  host.sendSilent = true;
  await host.sendMessage();

  expect(host.scheduleSending).toHaveBeenCalledOnce();
  expect(host.sendSilent).toBeUndefined(); // nothing left behind while the picker is open

  // a time picked (`setScheduleTimestamp`)
  host.scheduleDate = 1e10;
  host.scheduleSending.mock.calls[0][0]();
  await vi.waitFor(() => expect(sent).toHaveLength(1));

  expect(sent).toEqual([{text: 'later', replyToMsgId: undefined, silent: true, scheduleDate: 1e10}]);
});

test('says a story reply was sent once, after the field let go of it', async() => {
  const {host, type} = setup();
  host.chat.type = ChatType.Stories;
  host.onMessageSent2 = vi.fn();
  type('nice');
  await host.sendMessage();

  expect(host.onMessageSent2).toHaveBeenCalledOnce();
  expect(host.clearInput.mock.invocationCallOrder[0]).toBeLessThan(host.onMessageSent2.mock.invocationCallOrder[0]);
});

describe('the draft of a chat while a message that left its field is on its way', () => {
  function field(chat: {threadId?: number, monoforumThreadId?: PeerId, isMonoforum?: boolean}, clears = 1) {
    return Object.assign(Object.create(ChatInput.prototype), {
      chat: {peerId: 42, ...chat},
      ownSends: [{clears, until: Date.now() + 1e4}]
    }) as any;
  }

  test('is cleared by its send once for each message its text goes as', async() => {
    const {host, type} = setup();
    vi.mocked(ChatInput.sendMessageWithForward).mockImplementationOnce(async({onSending}) => {
      onSending(2);
      return {value: 'long', messageCount: 2, queued: Promise.resolve(true), unqueued: Promise.resolve(undefined)};
    });
    type('long');
    await host.sendMessage();

    expect(host.takeOwnDraftUpdate(42, undefined, undefined, false, true)).toBe(true);
    expect(host.takeOwnDraftUpdate(42, undefined, undefined, false, true)).toBe(true);
    expect(host.takeOwnDraftUpdate(42, undefined, undefined, false, true)).toBe(false); // someone else's
  });

  test('saved before it went does not come back into the field, nor clear the next message', async() => {
    const {host, type, holdSends} = setup();
    const release = holdSends();
    type('sent');
    const sending = host.sendMessage();
    await vi.waitFor(() => expect(ChatInput.sendMessageWithForward).toHaveBeenCalledOnce());
    // still in the field while it is checked: drafts go their usual way
    expect(host.takeOwnDraftUpdate(42, undefined, undefined, true, false)).toBe(false);
    release();
    await sending;

    expect(host.takeOwnDraftUpdate(42, undefined, undefined, true, false)).toBe(true);
    expect(host.takeOwnDraftUpdate(42, undefined, undefined, false, false)).toBe(true);
    // one that fills the field on purpose (a link) still does
    expect(host.takeOwnDraftUpdate(42, undefined, undefined, true, true)).toBe(false);
    expect(host.takeOwnDraftUpdate(42, undefined, undefined, false, true)).toBe(true); // its clear
    expect(host.takeOwnDraftUpdate(42, undefined, undefined, true, false)).toBe(false);
  });

  test('is let through after a message without text', async() => {
    const {host} = setup();
    host.forwarding = {[42]: [5]};
    await host.sendMessage();

    expect(ChatInput.sendMessageWithForward).toHaveBeenCalledOnce();
    expect(host.takeOwnDraftUpdate(42, undefined, undefined, true, false)).toBe(false);
  });

  test('is that of its own topic only', () => {
    const topic1 = field({threadId: 1});
    const topic2 = field({threadId: 2});

    expect(topic2.takeOwnDraftUpdate(42, 1, undefined, false, true)).toBe(false);
    expect(topic1.takeOwnDraftUpdate(42, 1, undefined, false, true)).toBe(true);
    expect(topic1.takeOwnDraftUpdate(42, 1, undefined, false, true)).toBe(false); // one was waited for
  });

  test('of a monoforum thread is that of the global monoforum chat that sent into it', () => {
    expect(field({isMonoforum: true}).takeOwnDraftUpdate(42, undefined, 7, false, true)).toBe(true);
  });

  test('is not held past its time, nor by a field that sent nothing', () => {
    const late = field({});
    late.ownSends[0].until = Date.now() - 1;

    expect(late.takeOwnDraftUpdate(42, undefined, undefined, false, true)).toBe(false);
    expect(late.takeOwnDraftUpdate(42, undefined, undefined, true, false)).toBe(false);
    expect(field({}, 0).takeOwnDraftUpdate(42, undefined, undefined, false, true)).toBe(false);
  });
});

/** the composer over the real send, with a forward from two chats of which the first is refused once */
function setupRefusedForward() {
  const composer = setup();
  vi.restoreAllMocks();
  vi.mocked(toastNew).mockClear();
  vi.spyOn(ChatInput, 'showSlowModeTooltipIfNeeded').mockResolvedValue(false);

  const sendText = vi.fn(async(_options: {text: string}) => {});
  const forwardMessages = vi.fn(async(_options: {fromPeerId: PeerId, mids: number[]}) => {});
  forwardMessages.mockRejectedValueOnce({type: 'OFFLINE'});
  const managers = {
    appMessagesManager: {sendText, forwardMessages, getMessageByPeer: async() => ({pFlags: {}})},
    apiManager: {getConfig: async() => ({message_length_max: 4096})}
  };
  const {host} = composer;
  Object.assign(host, {
    getDefaultParamsForSlowModeTooltip: () => ({peerId: 42, managers}),
    paidMessageInterceptor: {prepareStarsForPayment: async(): Promise<undefined> => undefined},
    forwarding: {[51]: [11], [52]: [12]},
    initMessagesForward: vi.fn(async(forwarding: typeof host.forwarding) => {
      host.forwarding = forwarding;
      return true;
    })
  });

  return {
    ...composer,
    sendText,
    forwardMessages,
    forwards: () => forwardMessages.mock.calls.map(([{fromPeerId, mids}]) => [fromPeerId, mids])
  };
}

test('keeps what of a forward reached no message, to go again without the comment', async() => {
  const {host, type, field, sendText, forwards} = setupRefusedForward();
  type('look');

  await host.sendMessage();
  await vi.waitFor(() => expect(host.initMessagesForward).toHaveBeenCalledExactlyOnceWith({[51]: [11]}, expect.any(Function)));
  expect(toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
  expect(field()).toBe('');

  await host.sendMessage();

  expect(sendText.mock.calls.map(([{text}]) => text)).toEqual(['look']);
  expect(forwards()).toEqual([[51, [11]], [52, [12]], [51, [11]]]);
});

test('only says a forward was refused once its chat is no longer open', async() => {
  const {host, forwardMessages} = setupRefusedForward();
  forwardMessages.mockReset().mockImplementationOnce(async() => {
    // * another chat is opened while the forward is on its way
    host.chat.peerId = 43;
    throw {type: 'OFFLINE'};
  });

  await host.sendMessage();

  await vi.waitFor(() => expect(toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'}));
  expect(host.initMessagesForward).not.toHaveBeenCalled();
});

/** holds the first forward back until it is refused */
function setupPendingForward() {
  const composer = setupRefusedForward();
  let refuse: () => void;
  composer.forwardMessages.mockReset().mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
    refuse = () => reject({type: 'OFFLINE'});
  }));
  return {
    ...composer,
    async refuse() {
      await vi.waitFor(() => expect(refuse).toBeTruthy());
      refuse();
      await vi.waitFor(() => expect(toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'}));
    }
  };
}

test('keeps a refused forward off the text typed while it was on its way', async() => {
  const {host, type, refuse, sendText, forwards} = setupPendingForward();
  await host.sendMessage();
  type('next');
  await refuse();

  await host.sendMessage();

  expect(host.initMessagesForward).not.toHaveBeenCalled();
  expect(sendText.mock.calls.map(([{text}]) => text)).toEqual(['next']);
  expect(forwards()).toEqual([[51, [11]], [52, [12]]]);
});

test('puts a refused forward back along with its own refused comment', async() => {
  const {host, editor, type, field, sendText} = setupRefusedForward();
  host.richMessageInput.field.setValueSilently = ({text, entities}: {text: string, entities: any[]}) => editor.setTextWithEntities(text, entities);
  sendText.mockRejectedValueOnce({type: 'OFFLINE', unsent: {text: 'look', entities: [], messages: 1}});
  type('look');

  await host.sendMessage();

  await vi.waitFor(() => expect(host.initMessagesForward).toHaveBeenCalledOnce());
  expect(field()).toBe('look');
  expect(host.forwarding).toEqual({[51]: [11]});
});

/** the composer's own forward preview, over source messages that `lookUp` returns */
function withForwardPreview(host: any, lookUp: () => Promise<object>) {
  // * the two caption choices share a form, as in the composer
  const captions = document.createElement('form');
  const checkbox = (form = document.createElement('form')) => {
    const label = form.appendChild(document.createElement('label'));
    return {checkboxField: {label, checked: false, setValueSilently: vi.fn()}};
  };
  delete host.initMessagesForward;
  Object.assign(host, {
    forwardElements: {showSender: checkbox(), hideSender: checkbox(), showCaption: checkbox(captions), hideCaption: checkbox(captions), modifyArgs: []},
    setTopInfo: vi.fn((_options: {callerFunc: () => unknown}) => document.createElement('div')),
    setCurrentHover: vi.fn(),
    seq: 0
  });
  host.managers.appMessagesManager.getMessageByPeer = lookUp;
}

test('keeps a refused forward off the text typed while its preview loads again', async() => {
  const {host, type, refuse, sendText, forwards} = setupPendingForward();
  let load: () => void;
  const loaded = new Promise<void>((resolve) => load = resolve);
  const lookUp = vi.fn(async() => {
    await loaded;
    return {fromId: rootScope.myId, pFlags: {}};
  });
  await host.sendMessage();
  withForwardPreview(host, lookUp);
  await refuse();
  await vi.waitFor(() => expect(lookUp).toHaveBeenCalled());

  type('next');
  load();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await host.sendMessage();

  expect(host.setTopInfo).not.toHaveBeenCalled();
  expect(sendText.mock.calls.map(([{text}]) => text)).toEqual(['next']);
  expect(forwards()).toEqual([[51, [11]], [52, [12]]]);
});

test('says so when the forward preview cannot be loaded again', async() => {
  const {host} = setup();
  vi.mocked(toastNew).mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  let fail = false;
  Object.assign(host, {managers: {appMessagesManager: {}}});
  withForwardPreview(host, async() => {
    if(fail) throw new Error('lookup failed');
    return {fromId: rootScope.myId, pFlags: {}};
  });
  await host.initMessagesForward({[51]: [11], [52]: [12]});
  const [{callerFunc}] = host.setTopInfo.mock.calls[0];

  fail = true;
  await callerFunc();

  expect(toastNew).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Error.AnError'});
});

test('a delayed preview of a refused forward does not undo Hide Caption of a newer one', async() => {
  const {host, refuse, forwardMessages} = setupPendingForward();
  let load: () => void;
  const loaded = new Promise<void>((resolve) => load = resolve);
  const lookUp = vi.fn(async(fromPeerId?: PeerId) => {
    if(fromPeerId === 61 as PeerId) return {fromId: rootScope.myId, pFlags: {}, message: 'caption', media: {_: 'messageMediaPhoto'}};
    await loaded;
    return {fromId: rootScope.myId, pFlags: {}};
  });
  await host.sendMessage();
  withForwardPreview(host, lookUp as () => Promise<object>);
  delete host.isDroppingCaptions;
  host.setTopInfo.mockImplementation(() => {
    host.helperType = 'forward';
    return document.createElement('div');
  });
  await refuse();
  await vi.waitFor(() => expect(lookUp).toHaveBeenCalled());

  await host.initMessagesForward({[61]: [21]});
  host.forwardElements.hideCaption.checkboxField.checked = true;
  load();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await host.sendMessage();

  expect(forwardMessages.mock.calls.slice(-1)[0][0]).toEqual(expect.objectContaining({fromPeerId: 61, dropCaptions: true}));
});

test('a forward preview that loads late leaves alone an edit begun meanwhile', async() => {
  const {host} = setup();
  let load: () => void;
  const loaded = new Promise<void>((resolve) => load = resolve);
  Object.assign(host, {managers: {appMessagesManager: {}}, messageEditingGeneration: 0, restoreInputLock: undefined, attachChoice: {clean: vi.fn()}});
  withForwardPreview(host, async() => {
    await loaded;
    return {fromId: rootScope.myId, pFlags: {}};
  });
  host.chat.getMessage = () => ({_: 'message', mid: 5, peerId: 42, message: 'old', pFlags: {}});
  host.getPlaceholderParams = async(): Promise<undefined> => undefined;
  host.setTopInfo.mockImplementation(({type}: {type: string}) => {
    host.helperType = type;
    return document.createElement('div');
  });

  const attaching = host.initMessagesForward({[51]: [11], [52]: [12]});
  host.initMessageEditing(5);
  await vi.waitFor(() => expect(host.editMsgId).toBe(5));
  load();

  await expect(attaching).resolves.toBe(false);
  expect(host.setTopInfo.mock.calls.map(([{type}]: [{type: string}]) => type)).toEqual(['edit']);
  expect(host.editMsgId).toBe(5);
});

test('sends only the forward attached last when the one before it loads after it', async() => {
  const {host, forwardMessages, forwards} = setupRefusedForward();
  forwardMessages.mockReset();
  let load: () => void;
  const loaded = new Promise<void>((resolve) => load = resolve);
  Object.assign(host, {managers: {appMessagesManager: {}}, forwarding: undefined});
  withForwardPreview(host, (async(fromPeerId: PeerId) => {
    if(fromPeerId === 51 as PeerId) await loaded;
    return {fromId: rootScope.myId, pFlags: {}};
  }) as () => Promise<object>);

  const first = host.initMessagesForward({[51]: [11]});
  await host.initMessagesForward({[61]: [21]});
  load();
  await expect(first).resolves.toBe(false);
  await host.sendMessage();

  expect(forwards()).toEqual([[61, [21]]]);
});

test.each([
  ['a reply was chosen', (host: any) => host.helperType = 'reply'],
  ['the account was switched', () => setCurrentAccount(2)]
])('does not restore the forward of a cancelled change of recipient once %s while it reloaded', async(_name, change) => {
  const {host} = setup();
  let load: () => void;
  const held = new Promise<void>((resolve) => load = resolve);
  // * the preview loads at once until it is restored
  let restoring = false;
  const lookUp = vi.fn(async() => {
    if(restoring) await held;
    return {fromId: rootScope.myId, pFlags: {}};
  });
  Object.assign(host, {managers: {appMessagesManager: {}}, clearHelper: vi.fn(() => host.helperType = host.helperFunc = undefined)});
  withForwardPreview(host, lookUp);
  host.setTopInfo.mockImplementation(({type, callerFunc}: {type: string, callerFunc: () => void}) => {
    host.helperType = type;
    host.helperFunc = callerFunc;
    return document.createElement('div');
  });
  const originalPopup = hotReloadGuard.showForwardPopup;
  let close: () => void;
  hotReloadGuard.showForwardPopup = vi.fn((_forwarding, _onSelect, _noTopics, onClose) => close = onClose) as any;
  await host.initMessagesForward({[51]: [11], [52]: [12]});
  host.forwarding = {[51]: [11], [52]: [12]};
  host.changeForwardRecipient();

  restoring = true;
  lookUp.mockClear();
  close();
  await vi.waitFor(() => expect(lookUp).toHaveBeenCalled());
  change(host);
  const helperType = host.helperType;
  load();
  await new Promise((resolve) => setTimeout(resolve, 50));

  expect(host.setTopInfo).toHaveBeenCalledOnce();
  expect(host.helperType).toBe(helperType);
  hotReloadGuard.showForwardPopup = originalPopup;
  setCurrentAccount(1);
});


/** the composer's own forward preview and reply plate, over messages that `lookUp` returns by their id */
function withPlates(host: any, lookUp: (mid: number) => Promise<void>) {
  Object.assign(host, {managers: {appMessagesManager: {}}, savedReplyToPollOption: undefined});
  withForwardPreview(host, (async(_peerId: PeerId, mid: number) => {
    await lookUp(mid);
    return {_: 'message', mid, fromId: rootScope.myId, pFlags: {}};
  }) as () => Promise<object>);
  const element = () => ({element: document.createElement('div')});
  Object.assign(host, {
    replyElements: {replyInAnother: element(), doNotReply: element(), doNotQuote: element()},
    setReplyTo: ({replyToMsgId}: {replyToMsgId: number}) => host.replyToMsgId = replyToMsgId
  });
  host.chat.bubbles.canForward = () => true;
  host.setTopInfo.mockImplementation(({type}: {type: string}) => {
    host.helperType = type;
    return document.createElement('div');
  });
  return {plates: () => host.setTopInfo.mock.calls.map(([{type}]: [{type: string}]) => type)};
}

/** holds back the look-up of message `mid` until released */
function holdMessage(mid: number) {
  let release: () => void;
  const held = new Promise<void>((resolve) => release = resolve);
  return {lookUp: async(asked: number) => {
    if(asked === mid) await held;
  }, release: () => release()};
}

test('a forward preview that loads late leaves alone a reply chosen meanwhile', async() => {
  const {host} = setup();
  const {lookUp, release} = holdMessage(11);
  const {plates} = withPlates(host, lookUp);

  const attaching = host.initMessagesForward({[51]: [11], [52]: [12]});
  await host.initMessageReply({replyToMsgId: 7});
  release();

  await expect(attaching).resolves.toBe(false);
  expect(plates()).toEqual(['reply']);
  expect(host.helperType).toBe('reply');
});

test('a reply that loads late leaves alone a forward attached meanwhile', async() => {
  const {host} = setup();
  const {lookUp, release} = holdMessage(7);
  const {plates} = withPlates(host, lookUp);

  const replying = host.initMessageReply({replyToMsgId: 7});
  await expect(host.initMessagesForward({[51]: [11], [52]: [12]})).resolves.toBe(true);
  release();
  await replying;

  expect(plates()).toEqual(['forward']);
  expect(host.helperType).toBe('forward');
});

/** the composer's own `clearHelper`, with what it resets */
function withOwnClearHelper(host: any) {
  delete host.clearHelper;
  host.richMessageInput.requireRich = vi.fn();
  Object.assign(host, {
    btnSuggestPost: {classList: {toggle: vi.fn()}},
    canShowSuggestPostButton: () => false,
    inputState: {set: vi.fn()},
    saveDraftDebounced: vi.fn(),
    restoreInputLock: undefined,
    setReplyTo: (replyTo?: {replyToMsgId: number}) => host.replyToMsgId = replyTo?.replyToMsgId
  });
}

test.each([
  ['reply', (host: any) => host.initMessageReply({replyToMsgId: 7})],
  ['forward', (host: any) => host.initMessagesForward({[51]: [7], [52]: [12]})]
])('cancelling the helper shown also cancels the %s still loading', async(_name, ask) => {
  const {host} = setup();
  const {lookUp, release} = holdMessage(7);
  const {plates} = withPlates(host, lookUp);
  withOwnClearHelper(host);
  await host.initMessageReply({replyToMsgId: 5});

  const pending = ask(host);
  host.clearHelper();
  release();
  await pending;

  expect(plates()).toEqual(['reply']);
  expect(host.helperType).toBeUndefined();
});

test('a reply still loading survives a clearing with no helper shown', async() => {
  const {host} = setup();
  const {lookUp, release} = holdMessage(7);
  const {plates} = withPlates(host, lookUp);
  withOwnClearHelper(host);

  const replying = host.initMessageReply({replyToMsgId: 7});
  // * as the link preview does on its way out
  host.clearHelper();
  release();
  await replying;

  expect(plates()).toEqual(['reply']);
});

test.each([
  ['chat', (chat: any) => chat.peerId = 43],
  ['thread', (chat: any) => chat.threadId = 9]
])('a reply that loads after the composer moved to another %s is not attached there', async(_name, move) => {
  const {host} = setup();
  const {lookUp, release} = holdMessage(7);
  const {plates} = withPlates(host, lookUp);

  const replying = host.initMessageReply({replyToMsgId: 7});
  move(host.chat);
  release();
  await replying;

  expect(plates()).toEqual([]);
});

/** the composer of the chat a "reply in another chat" goes to */
function replyDestination(host: any) {
  const picked = {chat: {peerId: 0, threadId: undefined as number}, messageInput: host.messageInput, initMessageReply: vi.fn()};
  host.appImManager = {
    chat: {input: picked},
    setInnerPeer: vi.fn(async({peerId}: {peerId: PeerId}) => {
      picked.chat.peerId = peerId;
    })
  };
  return picked;
}

test.each([
  ['the chosen chat', () => {}, true],
  ['another chat that took its place', (picked: any) => picked.chat.peerId = 44, false],
  ['the chat of another account', () => setCurrentAccount(2), false]
])('a reply picked for another chat is attached to the chosen one only (shown: %s)', async(_name, change, attached) => {
  const {host} = setup();
  const picked = replyDestination(host);
  const navigate = host.appImManager.setInnerPeer;
  host.appImManager.setInnerPeer = async(options: {peerId: PeerId}) => {
    await navigate(options);
    change(picked);
  };
  vi.mocked(showReplyPickerPopup).mockResolvedValueOnce({peerId: 43 as PeerId} as any);

  await host.createReplyPicker({replyToMsgId: 7, replyToPeerId: 42});
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(picked.initMessageReply).toHaveBeenCalledTimes(attached ? 1 : 0);
  setCurrentAccount(1);
});

test.each([
  ['its chat', () => {}, true],
  ['another chat', (host: any) => host.chat.peerId = 43, false]
])('a cancelled change of reply recipient puts the reply back into %s only', async(_name, move, restored) => {
  const {host} = setup();
  const helperFunc = vi.fn();
  Object.assign(host, {helperFunc, replyToMsgId: 7});
  vi.mocked(showReplyPickerPopup).mockImplementationOnce(async() => {
    move(host);
    throw new Error('closed');
  });

  await host.changeReplyRecipient();

  expect(helperFunc).toHaveBeenCalledTimes(restored ? 1 : 0);
});

test.each([
  ['another reply', (host: any) => host.initMessageReply({replyToMsgId: 7})],
  ['a forward', (host: any) => host.initMessagesForward({[51]: [7], [52]: [12]})],
  ['an edit', (host: any) => host.initMessageEditing(5)]
])('choosing the reply shown again keeps it over %s still loading', async(_name, ask) => {
  const {host} = setup();
  const {lookUp, release} = holdMessage(7);
  const {plates} = withPlates(host, lookUp);
  // * an edit waits for the placeholder it unlocks the field with
  Object.assign(host, {messageEditingGeneration: 0, getPlaceholderParams: () => lookUp(7).then((): undefined => undefined)});
  host.chat.getMessage = () => ({_: 'message', mid: 5, peerId: 42, message: 'old', pFlags: {}});
  await host.initMessageReply({replyToMsgId: 5});

  const pending = ask(host);
  await host.initMessageReply({replyToMsgId: 5});
  release();
  await pending;

  expect(plates()).toEqual(['reply']);
  expect(host.replyToMsgId).toBe(5);
});
