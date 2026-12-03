import {DEFAULT_SERVER_HOST, SERVER_CHOICE_KEY, isServerSelectionOrigin, normalizeServerHost} from '@config/serverSelection';
import type {TeagramDeploymentConfig} from '@config/deploymentConfig';
import {logger} from '@lib/logger';

// Keep this guard local to validation so startup does not import the opener's dependency graph.
// Its behavior is pinned against loadFragmentLinks by the fragment-link vector tests.
export const mayLoadFragmentDecoder = (fragment: string) => /^#~(?![A-PY-Za-z0-9_-])/.test(fragment);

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
  // Type-5 invite parsing belongs to sign-up, so keep its decoder out of the cold bootstrap path.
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
  const {isDispatchableFragment} = await loadDecoder().catch(loadDecoder);
  return isDispatchableFragment(fragment, isDefaultServer);
}
