import {DEFAULT_SERVER_HOST, SERVER_CHOICE_KEY, isServerSelectionOrigin, normalizeServerHost} from '@config/serverSelection';
import type {TeagramDeploymentConfig} from '@config/deploymentConfig';
import {logger} from '@lib/logger';

// Keep this guard local to validation so startup does not import the opener's dependency graph.
// Default-server type-5 candidates go through the separate invite capture and validation path.
export const mayLoadFragmentDecoder = (fragment: string) => /^#~(?!(?:[A-P]|[a-z0-9_-]))/.test(fragment);

const log = logger('BOOT');
const loadDecoder = () => import('@lib/fragmentLink');

export async function isDefaultServerV1Invite(fragment: string) {
  if(!/^#~R[Q-Za-f]/.test(fragment)) return false;

  const {decodeV1InviteSecret, FragmentLinkError} = await loadDecoder().catch(loadDecoder);
  try {
    return !!decodeV1InviteSecret(fragment);
  } catch(error) {
    if(error instanceof FragmentLinkError) return false;
    throw error;
  }
}

export async function validateStartupFragment(fragment: string, config: TeagramDeploymentConfig | undefined, pageHost: string) {
  // Captured type-5 invites use a narrow lazy decoder check instead of the generic startup validator.
  if(/^#~R[Q-Za-f]/.test(fragment)) return false;

  let isDefaultServer = true;
  if(config) {
    isDefaultServer = config.server === DEFAULT_SERVER_HOST;
  } else if(isServerSelectionOrigin(pageHost)) {
    let savedChoice = '';
    try {
      savedChoice = localStorage.getItem(SERVER_CHOICE_KEY) || '';
    } catch{}
    if(savedChoice) {
      try {
        isDefaultServer = isServerSelectionOrigin(normalizeServerHost(savedChoice));
      } catch(error) {
        log.error('Could not parse saved server choice for fragment validation', error);
        isDefaultServer = false;
      }
    }
  }

  return validateFragmentLink(fragment, isDefaultServer);
}

export async function clearIfCurrent(fragment: string, validation: Promise<boolean>) {
  if(!await validation && location.hash === fragment) {
    history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  }
}

export async function validateFragmentLink(fragment: string, isDefaultServer: boolean) {
  if(!mayLoadFragmentDecoder(fragment)) return false;
  const {decodeFragmentLink, FragmentLinkError, isDispatchableFragment} = await loadDecoder().catch(loadDecoder);
  let link;
  try {
    link = decodeFragmentLink(fragment);
  } catch(error) {
    if(error instanceof FragmentLinkError) return false;
    throw error;
  }
  if(link.type === 5) return !!link.host && link.host !== DEFAULT_SERVER_HOST;
  if(link.host && link.host !== DEFAULT_SERVER_HOST) return true;
  return isDispatchableFragment(fragment, isDefaultServer);
}
