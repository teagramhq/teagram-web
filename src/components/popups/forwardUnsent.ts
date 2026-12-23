/**
 * What the forward popup still has to send after a try that did not queue all of it. Loaded on the first
 * such failure: the popup is part of the app's startup bytes. It imports types alone, so that loading it
 * adds no preload list to them.
 */
import type {InputMedia} from '@layer';
import type {LocalTextWithOptionalEntities} from '@types';
import type InputFieldAnimated from '@components/inputFieldAnimated';
import type AppSelectPeers from '@components/appSelectPeers';

type Unsent = {
  /** none once the field was edited: it is what goes then */
  text: LocalTextWithOptionalEntities,
  /** the story and the forwarded messages */
  attached: {media?: InputMedia, forwarding?: {[fromPeerId: PeerId]: number[]}}
};

export default class ForwardUnsent {
  // * by chat: the rest is in the chat already, and does not go again
  private chats: Map<string, Unsent> = new Map();
  private restored: string;
  /** whether the try under way left anything unsent */
  public failed: boolean;

  constructor(private getField: () => InputFieldAnimated) {}

  private readField() {
    // * none yet while "Copy Link" has stood in for it since the popup opened
    return this.getField()?.input.innerHTML;
  }

  /** what a chat still waiting is sent instead of the field and all that was forwarded or shared */
  public retryOptions(key: string) {
    const unsent = this.chats.get(key);
    return unsent && {
      ...(unsent.text && {inputField: undefined as InputFieldAnimated, text: unsent.text}),
      forwarding: undefined as undefined,
      media: undefined as undefined,
      ...unsent.attached
    };
  }

  /** how a try to a chat went: one that failed keeps what of it reached no message */
  public set(key: string, failed: boolean, text: LocalTextWithOptionalEntities, attached: Unsent['attached']) {
    if(failed) {
      this.failed = true;
      this.chats.set(key, {text: text ?? {text: '', entities: []}, attached});
    } else {
      this.chats.delete(key);
    }
  }

  /** called as a try starts. An edited field is what every chat gets: the leftovers are of what it held before */
  public startTry() {
    this.failed = false;
    if(this.readField() !== this.restored) {
      this.chats.forEach((unsent) => unsent.text = undefined);
    }
  }

  /** puts in the field what the first chat still waiting did not get of the text, and returns its length */
  public restore(chosen: {key: string}[], selector: AppSelectPeers) {
    // * a single pick has no button to try again with. It comes first: an emptied field would give way to
    // * "Copy Link" otherwise
    selector.setMultiSelectMode('enabled');

    const {text, entities} = chosen.map(({key}) => this.chats.get(key)?.text).find((text) => text?.text) ??
      {text: '', entities: []};
    this.getField().setValueSilently({text, entities});
    this.restored = this.readField();
    return text.length;
  }
}
