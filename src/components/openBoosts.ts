import showFeatureUnavailableToast from '@components/featureUnavailableToast';
import type SidebarSlider from '@components/slider';
import {FormatterArguments, LangPackKey} from '@lib/langPack';
import type {AppManagers, TabManagers} from '@lib/managers';

/**
 * Why the user was sent to boosting — a feature is locked behind a level. Without it the
 * boost popup falls back to its generic "enable stories" copy, which is wrong wherever the
 * level is needed for something else.
 */
export type BoostReason = {
  titleLangKey: LangPackKey,
  descriptionLangKey: LangPackKey,
  descriptionArgs?: FormatterArguments
};

/**
 * Every entry into boosting goes through here: the level gates that offer boosting as the way
 * past them. The server has no boosts, so it says so.
 */
export default async function openBoosts({onClose}: {
  peerId: PeerId,
  slider: SidebarSlider,
  reason?: BoostReason,
  // * the opener's, bound to its account session
  managers?: AppManagers | TabManagers,
  // * what waits for the way into boosting to be over
  onClose?: () => void
}) {
  showFeatureUnavailableToast();
  onClose?.();
}
