/**
 * What the forward popup still has to send to the chats that did not get all of it, and what its messages
 * need those chats to allow. A module of its own, loaded as the popup opens, before anything is sent: the
 * popup is part of the app's startup bytes. It imports types alone, so that loading it adds no preload list
 * to them.
 */
import type {InputMedia, Message, User} from '@layer';
import type {LocalTextWithOptionalEntities} from '@types';
import type InputFieldAnimated from '@components/inputFieldAnimated';
import type AppSelectPeers from '@components/appSelectPeers';
import type ChatInput from '@components/chat/input';
import type showPickUserPopup from '@components/popups/pickUser';
import type getRichValueWithCaret from '@helpers/dom/getRichValueWithCaret';
import type {getChatInputEditor} from '@components/chat/inputEditor/registry';
import type getMediaFromMessage from '@appManagers/utils/messages/getMediaFromMessage';
import type {ChatRights} from '@appManagers/appChatsManager';
import type {AppManagers} from '@lib/managers';
import type {AppImManager} from '@lib/appImManager';
import type getServerMessageId from '@appManagers/utils/messageId/getServerMessageId';
import type wrapPeerTitle from '@components/wrappers/peerTitle';
import type {toastNew} from '@components/toast';
import type {i18n as translate, join as joinElements, LangPackKey, FormatterArguments} from '@lib/langPack';

type Attached = {media?: InputMedia, forwarding?: {[fromPeerId: PeerId]: number[]}};
type Unsent = {
  /** none once the field was edited: it is what goes then */
  text: LocalTextWithOptionalEntities,
  /** the story and the forwarded messages */
  attached: Attached
};
type Chosen = {key: string, peerId: PeerId};
type Picker = Pick<ReturnType<typeof showPickUserPopup>, 'selectors'>;
type SendOptions = Partial<Parameters<typeof ChatInput.sendMessageWithForward>[0]>;

export async function resolveChatRightsActions(
  peerIdMids: {[fromPeerId: PeerId]: number[]},
  managers: AppManagers,
  getMedia: typeof getMediaFromMessage
): Promise<ChatRights[]> {
  const messagesPromises = Object.keys(peerIdMids).flatMap((peerId) => {
    const mids = peerIdMids[peerId as any as number];
    return mids.map((mid) => {
      return managers.appMessagesManager.getMessageByPeer(peerId.toPeerId(), mid);
    });
  });

  const messages = await Promise.all(messagesPromises);
  const actions: Set<ChatRights> = new Set();
  messages.forEach((message) => {
    if(!message) {
      return;
    }

    const media = getMedia(message);
    let action: ChatRights;
    if(!media) {
      if((message as Message.message).viaBotId) {
        action = 'send_inline';
      } else {
        action = 'send_plain';
      }
    } else {
      if(media._ === 'webPage') {
        action = 'embed_links';
      } else if(media._ === 'photo') {
        action = 'send_photos';
      } else if(media._ === 'game') {
        action = 'send_games';
      } else {
        switch(media.type) {
          case 'audio':
            action = 'send_audios';
            break;
          case 'gif':
            action = 'send_gifs';
            break;
          case 'round':
            action = 'send_roundvideos';
            break;
          case 'sticker':
            action = 'send_stickers';
            break;
          case 'voice':
            action = 'send_voices';
            break;
          case 'video':
            action = 'send_videos';
            break;
          default:
            action = 'send_docs';
            break;
        }
      }
    }

    if(action) {
      actions.add(action);
    }
  });

  return Array.from(actions);
}

/**
 * What the picker is to send: how many messages, the story as media, whether there is a link to copy, and what
 * takes the source away once all of it has gone
 */
export async function describeShared(
  peerIdMids: Attached['forwarding'],
  story: {peerId: PeerId, id: number, link?: string},
  managers: AppManagers
) {
  let canCopyLink = false, messageCount = 0, storyMedia: InputMedia.inputMediaStory, dropSource: () => unknown;
  if(story) {
    messageCount = 1;
    canCopyLink = !!story.link;
    storyMedia = {
      _: 'inputMediaStory',
      id: story.id,
      peer: await managers.appPeersManager.getInputPeerById(story.peerId)
    };
  } else if(peerIdMids) {
    for(const fromPeerId in peerIdMids) {
      messageCount += peerIdMids[fromPeerId as any as PeerId].length;
    }

    const fromPeerIdStr = Object.keys(peerIdMids)[0];
    const fromPeerId = fromPeerIdStr.toPeerId();
    const mid = peerIdMids[fromPeerIdStr as any as number][0];
    const firstMessage = await managers.appMessagesManager.getMessageByPeer(fromPeerId, mid) as Message.message;
    canCopyLink = !!firstMessage?.pFlags?.post;
    // * a saved track goes from a message made up for it, which every chat picked for it reads
    if(firstMessage?.pFlags?.fakeForSavedMusic) {
      dropSource = () => managers.appMessagesManager.deleteMessageFromHistoryStorage(fromPeerId, mid);
    }
  }

  return {canCopyLink, messageCount, storyMedia, dropSource};
}

/** What "Copy Link" links to for a forwarded channel post */
export async function describePostLink(
  peerIdMids: Attached['forwarding'],
  managers: AppManagers,
  getServerId: typeof getServerMessageId
) {
  const fromPeerIdStr = Object.keys(peerIdMids)[0];
  const fromPeerId = fromPeerIdStr.toPeerId();
  const mid = peerIdMids[fromPeerIdStr as any as number][0];
  const username = await managers.appPeersManager.getPeerUsername(fromPeerId);
  const messageId = BigInt(getServerId(mid));
  return username ?
    {type: 2 as const, username, messageId} :
    {type: 3 as const, channelId: BigInt(fromPeerId.toChatId()), messageId};
}

/** Whose the send menu's choices are, and whether sending there costs Stars */
export function getSendMenuPeer(peerIds: PeerId[], myId: PeerId, prices: Map<PeerId, number>) {
  const allSelf = peerIds.length > 0 && peerIds.every((p) => p === myId);
  const peerId = allSelf ? myId : (peerIds.find((p) => p !== myId) ?? myId);
  const isPaid = prices ? peerIds.some((p) => (prices.get(p) || 0) > 0) : false;
  return {peerId, isPaid};
}

/** Whether "Send When Online" has one user to wait for, whose coming online can be seen */
export async function canWaitForOnline(peerIds: PeerId[], myId: PeerId, managers: AppManagers) {
  if(peerIds.length !== 1) return false;
  const peerId = peerIds[0];
  if(peerId === myId || !peerId.isUser()) return false;
  if(!(await managers.appUsersManager.isUserOnlineVisible(peerId.toUserId()))) {
    return false;
  }
  const user = await managers.appUsersManager.getUser(peerId.toUserId()) as User.user;
  if(user?.pFlags?.bot) return false;
  return user?.status?._ !== 'userStatusOnline';
}

/**
 * Opens the chat tapped and gives its composer the forward, throwing for a chat that did not take it. Says
 * nothing and resolves with `false` once the account is left: the chat shown then is not the one tapped
 */
export async function forwardInto(
  appImManager: AppImManager,
  {peerId, threadId, monoforumThreadId}: {peerId: PeerId, threadId?: number, monoforumThreadId?: PeerId},
  forwarding: Attached['forwarding'],
  isLeft: () => boolean
) {
  // * the navigation puts the peer it goes to here, which is not the one picked for a migrated group
  const target = {peerId, threadId, monoforumThreadId, waitForRender: true};
  await appImManager.setInnerPeer(target);
  if(isLeft()) return false;

  const {chat} = appImManager;
  if(
    chat.peerChangeFailed ||
    chat.peerId !== target.peerId ||
    chat.threadId !== threadId ||
    chat.monoforumThreadId !== monoforumThreadId ||
    await chat.input.initMessagesForward(forwarding, () => !isLeft()) === false
  ) throw new Error('The chosen chat did not take the forward');

  return true;
}

/** says where a try sent to, if anywhere: the chats by name while they are few */
async function saySent(
  sentTo: Set<PeerId>,
  myId: PeerId,
  story: {onSent?: (text: HTMLElement) => void},
  messageCount: number,
  isLeft: () => boolean,
  wrapTitle: typeof wrapPeerTitle,
  i18n: typeof translate,
  join: typeof joinElements,
  toast: typeof toastNew
) {
  if(!sentTo.size) return;

  let langPackKey: LangPackKey, langPackArguments: FormatterArguments;
  if(sentTo.size === 1 && sentTo.has(myId)) {
    langPackKey = story ? 'StorySharedToSavedMessages' : messageCount > 1 ? 'FwdMessagesToSavedMessages' : 'FwdMessageToSavedMessages';
  } else {
    const peerTitles = sentTo.size <= 3 ? await Promise.all(Array.from(sentTo).map((peerId) => {
      return wrapTitle({peerId, dialog: true});
    })) : [];

    const boldPeerTitles = peerTitles.map((element) => {
      const b = document.createElement('b');
      b.append(element);
      return b;
    });
    langPackKey = story ? 'StorySharedTo' : messageCount === 1 ? 'FwdMessageTo' : 'FwdMessagesTo';
    langPackArguments = peerTitles.length ? [join(boldPeerTitles)] : [i18n('FwdMessagesToChats', [sentTo.size])];
  }

  if(isLeft()) return;

  if(story?.onSent) {
    story.onSent(i18n(langPackKey, langPackArguments));
  } else {
    toast({langPackKey, langPackArguments});
  }
}

export default class ForwardUnsent {
  // * by chat: the rest is in the chat already, and does not go again
  private chats: Map<string, Unsent> = new Map();
  private restored: string;
  /** whether the try under way left anything unqueued */
  public failed: boolean;
  /** whether it threw for a chat */
  public threw: boolean;
  /** whether a try is under way */
  public sending: boolean;
  // * whether it was started by a tap on a chat, with no multi-select
  private tapped: boolean;
  private opening: Promise<unknown>;
  // * the field's text as the try under way started, none without a field
  private comment: LocalTextWithOptionalEntities;

  constructor(
    private getField: () => InputFieldAnimated,
    private readValue: typeof getRichValueWithCaret,
    private splitText: (text: string, maxLength: number) => string[],
    private getEditor: typeof getChatInputEditor
  ) {}

  private async readComment() {
    const input = this.getField()?.input;
    if(!input) return;
    const read = () => {
      const {value, entities} = this.readValue(input, true, false);
      return {text: value, entities};
    };
    const comment = read();
    const editor = this.getEditor(input);
    if(!editor) return comment;
    // * a code block typed a moment ago has no language yet
    await editor.resolveAutoCodeLanguages();
    return this.getEditor(input) === editor ? read() : comment;
  }

  private readField() {
    // * none yet while "Copy Link" has stood in for it since the popup opened
    return this.getField()?.input.innerHTML;
  }

  private isEdited() {
    return this.readField() !== this.restored;
  }

  /** A chat that did not take the tap comes off what is picked: left there, it would go with the next one */
  public open(
    picker: Picker,
    chosen: Chosen[],
    open: () => unknown,
    isLeft: () => boolean,
    isClosed: () => boolean,
    toast: typeof toastNew
  ) {
    return this.opening = (async() => {
      try {
        await open();
      } catch(error) {
        console.error(error);
        if(isLeft()) return;
        toast({langPackKey: 'Error.AnError'});
        if(!isClosed()) this.drop(picker, chosen);
        return false as const;
      }
    })();
  }

  /** Calls back once no tapped chat is still opening, which may yet take what was picked for it */
  public afterOpening(callback: () => void) {
    this.opening ? this.opening.finally(callback) : callback();
  }

  /**
   * Says how a press of Send went. With anything left unsent the picker stays, to try again: it resolves with
   * `false` then, `setLength` getting the length of the text the field is given
   */
  public async finish(
    picker: Picker,
    batch: Chosen[],
    succeeded: Chosen[],
    attached: Attached,
    story: {onSent?: (text: HTMLElement) => void},
    messageCount: number,
    myId: PeerId,
    isLeft: () => boolean,
    isClosed: () => boolean,
    setLength: (length: number) => void,
    dropSource: () => unknown,
    wrapTitle: typeof wrapPeerTitle,
    i18n: typeof translate,
    join: typeof joinElements,
    toast: typeof toastNew
  ) {
    const sentTo = new Set(succeeded.map(({peerId}) => peerId));
    // * how the send of an account left behind went is not said over the one shown
    await saySent(sentTo, myId, story, messageCount, isLeft, wrapTitle, i18n, join, toast);
    if(isLeft()) return;

    if(succeeded.length !== batch.length) {
      // * a picker closed meanwhile has nothing to try again from: any failure is said
      if(this.threw || (this.failed && (isClosed() || !sentTo.size))) toast({langPackKey: 'Error.AnError'});
      if(isClosed()) return;

      setLength(this.deselect(picker, batch, succeeded, attached));
      return false as const;
    }

    dropSource?.();
  }

  /**
   * One press of Send: tries the chats picked at that press, one after another, then `finish` gets those that were
   * tried and those that got everything. What is picked and the comment are held still until it is through: a chat
   * picked meanwhile was not sent to, and text written meanwhile was not sent
   */
  public async sendEach<T extends Chosen>(
    picker: Picker,
    chosen: T[],
    send: (item: T) => Promise<boolean>,
    finish: (batch: T[], succeeded: T[]) => Promise<void | false>
  ) {
    // * the picker keeps changing its own list
    const batch = chosen.slice(), succeeded: T[] = [];
    const selectors = picker.selectors;
    this.tapped = selectors[selectors.length - 1].multiSelect === 'hidden';
    this.startTry();
    this.hold(selectors, true);
    try {
      // * the picker can be closed while a chat is sent to, taking the field with it
      this.comment = await this.readComment();
      for(const item of batch) {
        try {
          if(await send(item)) succeeded.push(item);
        } catch(error) {
          // * nothing went to this one. The ones that got everything must still come off what is picked
          console.error(error);
          this.threw = true;
        }
      }

      return await finish(batch, succeeded);
    } finally {
      this.hold(selectors, false);
    }
  }

  private hold(selectors: AppSelectPeers[], sending: boolean) {
    this.sending = sending;
    selectors.forEach((selector) => selector.freezed = sending);
    this.getField()?.input.closest('.popup-forward-footer-content')?.toggleAttribute('inert', sending);
  }

  /** how many messages a text goes as, split the way the send splits it */
  private countText(text: string, maxLength: number) {
    return text.trim() ? this.splitText(text, maxLength).length : 0;
  }

  /** how many messages the field's text goes as */
  public countField(maxLength: number) {
    const field = this.getField();
    return field ? this.countText(this.readValue(field.input, true, false).value, maxLength) : 0;
  }

  /** sends to one chat what it still has to get, and resolves with whether all of it was queued */
  public async send(key: string, send: (options: SendOptions) => ReturnType<typeof ChatInput.sendMessageWithForward>) {
    const unsent = this.chats.get(key);
    const comment = unsent?.text || this.comment;
    let text: LocalTextWithOptionalEntities;
    const result = await send({
      sendTextParams: {settleOnQueued: true},
      onUnsent: (unsent) => text = unsent,
      // * instead of the field and all that was forwarded or shared
      ...(comment && {inputField: undefined, text: comment}),
      ...(unsent && {forwarding: undefined, media: undefined, ...unsent.attached})
    });
    // * stopped before anything was queued: see `deselect`
    if(!result) return false;

    const textQueued = await result.queued, unqueued = await result.unqueued;
    const success = textQueued && !unqueued;
    if(success) {
      this.chats.delete(key);
    } else {
      this.failed = true;
      this.chats.set(key, {text: text ?? {text: '', entities: []}, attached: unqueued});
    }

    return success;
  }

  /** called as a try starts. An edited field is what every chat gets: the leftovers are of what it held before */
  private startTry() {
    this.failed = this.threw = false;
    if(this.isEdited()) {
      this.chats.forEach((unsent) => unsent.text = undefined);
    }
  }

  /** the Stars the chats picked ask for, each for the messages it still has to get */
  public countStars(prices: Map<PeerId, number>, peers: PeerId[], total: number, fieldCount: number, maxLength: number) {
    if(!total || !prices) return 0;
    let sum = 0;
    for(const peerId of peers) {
      sum += (prices.get(peerId) || 0) * (this.count('' + peerId, fieldCount, maxLength) ?? total);
    }
    return sum;
  }

  /** how many messages the chat still has to get, `fieldCount` of them being the field's; none if it has all of them */
  public count(key: string, fieldCount: number, maxLength: number) {
    const unsent = this.chats.get(key);
    if(!unsent) return;

    const {text, attached} = unsent;
    let count = attached?.media ? 1 : 0;
    for(const fromPeerId in attached?.forwarding) count += attached.forwarding[fromPeerId as any as PeerId].length;
    return count + (text && !this.isEdited() ? this.countText(text.text, maxLength) : fieldCount);
  }

  /** Takes off a tap that came to nothing, which would go along with the next one otherwise */
  public drop(picker: Picker, chosen: Chosen[]) {
    // * a copy: the picker's own list shrinks as chats come off it
    this.remove(picker.selectors, chosen.slice(), true);
  }

  // * `selectors` are the list, and over it the topics of a forum while they show
  private remove(selectors: AppSelectPeers[], chats: Chosen[], tapped: boolean) {
    selectors.forEach((selector) => {
      // * the selector holds a chat by its number, a topic by its key
      const keys = chats
      .map(({key, peerId}) => key.isPeerId() ? peerId : key)
      .filter((key) => selector.selected.has(key));
      if(!keys.length) return;
      // * it takes nothing off outside multi-select, which it leaves by itself once nothing is picked
      if(tapped) selector.setMultiSelectMode('enabled');
      selector.removeBatch(keys);
    });
  }

  /**
   * Deselects the chats that got everything. With anything left unsent, the field gets the text the first
   * of the others is still waiting for, and resolves with its length
   */
  public deselect(picker: Picker, chosen: Chosen[], succeeded: Chosen[], attached: Attached) {
    const waiting = chosen.filter((item) => !succeeded.includes(item));
    // * a tap that reached nothing has nothing to try again with, and left picked it would go with the next tap
    const dropped = this.tapped && !waiting.some(({key}) => this.chats.has(key));
    const selectors = picker.selectors;
    this.remove(selectors, dropped ? chosen : succeeded, dropped);
    if(dropped) return;

    // * a single pick has no button to try again with. It comes first: an emptied field would give way to
    // * "Copy Link" otherwise. The footer goes by the selector that changed its mode last, which may be the
    // * list just emptied under the topics
    selectors[selectors.length - 1].setMultiSelectMode('enabled');
    if(!this.chats.size) return;

    // * what the field holds is about to be written over: it stays with each chat that was to get it
    const field = this.getField();
    const {value, entities} = this.readValue(field.input, true, false);
    for(const {key} of waiting) {
      if(!this.chats.has(key)) this.chats.set(key, {text: undefined, attached});
    }
    this.chats.forEach((unsent) => unsent.text ??= {text: value, entities});

    const text = waiting.map(({key}) => this.chats.get(key).text).find((text) => text.text) ?? {text: '', entities: []};
    field.setValueSilently({text: text.text, entities: text.entities});
    this.restored = this.readField();
    return text.text.length;
  }
}
