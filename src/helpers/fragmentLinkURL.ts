import {loadFragmentLinks} from '@helpers/loadFragmentLinks';
import type {FragmentLink} from '@lib/fragmentLink';

// Link builders run on a click or a popup open, never on the startup path, so the link code loads on demand.
export function buildFragmentLinkURL(link: FragmentLink) {
  return loadFragmentLinks().then(({createFragmentLinkURL}) => createFragmentLinkURL(link));
}
