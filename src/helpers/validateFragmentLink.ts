import {DEFAULT_SERVER_HOST, SERVER_CHOICE_KEY, isServerSelectionOrigin, normalizeServerHost} from '@config/serverSelection';
import type {TeagramDeploymentConfig} from '@config/deploymentConfig';
import {logger} from '@lib/logger';

// Keep this guard local to validation so startup does not import the opener's dependency graph.
// Its behavior is pinned against loadFragmentLinks by the fragment-link vector tests.
export const mayLoadFragmentDecoder = (fragment: string) => /^#~(?!(?:[A-P]|[a-z0-9_-])|(?:R|Z)Q)/.test(fragment);

const log = logger('BOOT');

export async function validateStartupFragment(fragment: string, config: TeagramDeploymentConfig | undefined, pageHost: string) {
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
  const loadDecoder = () => import('@lib/fragmentLink');
  const {decodeFragmentLink, FragmentLinkError, isDispatchableFragment} = await loadDecoder().catch(loadDecoder);
  let link;
  try {
    link = decodeFragmentLink(fragment);
  } catch(error) {
    if(error instanceof FragmentLinkError) return false;
    throw error;
  }
  if(link.type === 5) return false;
  if(link.host && link.host !== DEFAULT_SERVER_HOST) return true;
  return isDispatchableFragment(fragment, isDefaultServer);
}
