/**
 * What the forward popup still has to send to the chats that did not get all of it. A module of its own,
 * loaded as the popup opens, before anything is sent: the popup is part of the app's startup bytes. It
 * imports types alone, so that loading it adds no preload list to them.
 */
import type {InputMedia} from '@layer';
import type {LocalTextWithOptionalEntities} from '@types';
import type InputFieldAnimated from '@components/inputFieldAnimated';
import type AppSelectPeers from '@components/appSelectPeers';
import type ChatInput from '@components/chat/input';
import type showPickUserPopup from '@components/popups/pickUser';
import type getRichValueWithCaret from '@helpers/dom/getRichValueWithCaret';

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

  constructor(
    private getField: () => InputFieldAnimated,
    private readValue: typeof getRichValueWithCaret,
    private splitText: (text: string, maxLength: number) => string[]
  ) {}

  private readField() {
    // * none yet while "Copy Link" has stood in for it since the popup opened
    return this.getField()?.input.innerHTML;
  }

  private isEdited() {
    return this.readField() !== this.restored;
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
    finish: (batch: T[], succeeded: T[]) => Promise<void>
  ) {
    // * the picker keeps changing its own list
    const batch = chosen.slice(), succeeded: T[] = [];
    const selectors = picker.selectors;
    this.tapped = selectors[selectors.length - 1].multiSelect === 'hidden';
    this.startTry();
    this.hold(selectors, true);
    try {
      for(const item of batch) {
        try {
          if(await send(item)) succeeded.push(item);
        } catch(error) {
          // * nothing went to this one. The ones that got everything must still come off what is picked
          console.error(error);
          this.threw = true;
        }
      }

      await finish(batch, succeeded);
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
    let text: LocalTextWithOptionalEntities;
    const result = await send({
      sendTextParams: {settleOnQueued: true},
      onUnsent: (unsent) => text = unsent,
      // * instead of the field and all that was forwarded or shared
      ...(unsent?.text && {inputField: undefined, text: unsent.text}),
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

  /** how many messages the chat still has to get, `fieldCount` of them being the field's; none if it has all of them */
  public count(key: string, fieldCount: number, maxLength: number) {
    const unsent = this.chats.get(key);
    if(!unsent) return;

    const {text, attached} = unsent;
    let count = attached?.media ? 1 : 0;
    for(const fromPeerId in attached?.forwarding) count += attached.forwarding[fromPeerId as any as PeerId].length;
    return count + (text && !this.isEdited() ? this.countText(text.text, maxLength) : fieldCount);
  }

  /**
   * Deselects the chats that got everything. With anything left unsent, the field gets the text the first
   * of the others is still waiting for, and resolves with its length
   */
  public deselect(picker: Picker, chosen: Chosen[], succeeded: Chosen[], attached: Attached) {
    const waiting = chosen.filter((item) => !succeeded.includes(item));
    // * a tap that reached nothing has nothing to try again with, and left picked it would go with the next tap
    const dropped = this.tapped && !waiting.some(({key}) => this.chats.has(key));
    // * the list, and over it the topics of a forum while they show
    const selectors = picker.selectors;
    selectors.forEach((selector) => {
      // * the selector holds a chat by its number, a topic by its key
      const keys = (dropped ? chosen : succeeded)
      .map(({key, peerId}) => key.isPeerId() ? peerId : key)
      .filter((key) => selector.selected.has(key));
      if(!keys.length) return;
      // * it takes nothing off outside multi-select, which it leaves by itself once nothing is picked
      if(dropped) selector.setMultiSelectMode('enabled');
      selector.removeBatch(keys);
    });
    if(dropped || !this.chats.size) return;

    // * a single pick has no button to try again with. It comes first: an emptied field would give way to
    // * "Copy Link" otherwise
    selectors[selectors.length - 1].setMultiSelectMode('enabled');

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
