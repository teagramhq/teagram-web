import {DEFAULT_SERVER_HOST, SERVER_CHOICE_KEY, isServerSelectionOrigin, normalizeServerHost} from '@config/serverSelection';
import type {TeagramDeploymentConfig} from '@config/deploymentConfig';
import {logger} from '@lib/logger';

// Keep this guard local to validation so startup does not import the opener's dependency graph.
// Default-server type-5 candidates go through the separate invite capture and validation path.
export const mayLoadFragmentDecoder = (fragment: string) => /^#~(?!(?:[A-P]|[a-z0-9_-]))/.test(fragment);

const log = logger('BOOT');
const loadDecoder = () => import('@lib/fragmentLink');

// Retried once. Without a decoder nothing is read, and startup goes on as for a link that can't be
async function tryLoadDecoder() {
  try {
    return await loadDecoder().catch((error) => {
      log.error('loading the link decoder failed, retrying', error);
      return loadDecoder();
    });
  } catch(error) {
    log.error('loading the link decoder failed', error);
  }
}

// Whether a refused code can be read at all; which line the refusal shows depends on it.
export async function isReadableFragment(fragment: string) {
  const decoder = await tryLoadDecoder();
  if(!decoder) return false;
  const {decodeFragmentLink, FragmentLinkError} = decoder;
  try {
    decodeFragmentLink(fragment);
    return true;
  } catch(error) {
    if(error instanceof FragmentLinkError) return false;
    throw error;
  }
}

export async function validateStartupFragment(fragment: string, config: TeagramDeploymentConfig | undefined, pageHost: string) {
  // Captured type-5 invites use a narrow lazy decoder check instead of the generic startup validator.
  if(/^#~R[Q-Za-f]/.test(fragment)) return false;

  let isDefaultServer = true;
  // the server the page is to connect to, which a link without a host may open on
  let serverHost: string;
  if(config) {
    serverHost = config.server;
    isDefaultServer = config.server === DEFAULT_SERVER_HOST;
  } else if(isServerSelectionOrigin(pageHost)) {
    let savedChoice = '';
    try {
      savedChoice = localStorage.getItem(SERVER_CHOICE_KEY) || '';
    } catch{}
    if(savedChoice) {
      try {
        serverHost = normalizeServerHost(savedChoice);
        isDefaultServer = isServerSelectionOrigin(serverHost);
      } catch(error) {
        log.error('Could not parse saved server choice for fragment validation', error);
        isDefaultServer = false;
      }
    }
  }

  return validateFragmentLink(fragment, isDefaultServer, serverHost);
}

export async function clearIfCurrent(fragment: string, validation: Promise<boolean | undefined>) {
  if(!await validation && location.hash === fragment) {
    history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  }
}

// `undefined` is a link that was not read, as the decoder did not load: it is rejected all the same
export async function validateFragmentLink(fragment: string, isDefaultServer: boolean, serverHost?: string) {
  if(!mayLoadFragmentDecoder(fragment)) return false;
  const decoder = await tryLoadDecoder();
  if(!decoder) return;
  const {decodeFragmentLink, FragmentLinkError, isDispatchableFragment} = decoder;
  let link;
  try {
    link = decodeFragmentLink(fragment);
  } catch(error) {
    if(!(error instanceof FragmentLinkError)) throw error;
    // the message names the field, never the code
    log.error('the startup link cannot be read', error);
    return false;
  }
  if(link.type === 5) return !!link.host && link.host !== DEFAULT_SERVER_HOST;
  if(link.host && link.host !== DEFAULT_SERVER_HOST) return true;
  return isDispatchableFragment(fragment, isDefaultServer, serverHost);
}
