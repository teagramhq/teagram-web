import {createFragmentLink, encodeFragmentLink as encodeValidatedFragmentLink, type FragmentLinkInput} from '@/lib/fragmentLink';

export const encodeFragmentLink = (link: FragmentLinkInput) => encodeValidatedFragmentLink(createFragmentLink(link));
