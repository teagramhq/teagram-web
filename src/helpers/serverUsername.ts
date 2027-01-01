import {
  SERVER_LOGIN_USERNAME_KEY,
  SERVER_REGISTER_AFTER_SELECTION_KEY,
  SERVER_USERNAME_DRAFT_KEY
} from '@config/serverSelection';

// A username carried across the reload a server change causes, with the server it was typed for:
// it is only ever shown, or sent, there.
// False when a typed name could not be kept: the caller then stays where it is, so it isn't lost.
function store(key: string, host: string, username: string) {
  try {
    if(username) sessionStorage.setItem(key, JSON.stringify({host, username}));
    else sessionStorage.removeItem(key);
    return true;
  } catch(error) {
    console.error('Could not keep the username', error);
    return !username;
  }
}

// a kept name that could not be read: the card says so, as for one that could not be kept
let unread = false;

// `consume` is the app's card's, where the name is typed again
export function isUsernameUnread(consume?: boolean) {
  const value = unread;
  if(consume) unread = false;
  return value;
}

function take(key: string, host: string) {
  let stored: string;
  try {
    stored = sessionStorage.getItem(key);
    // removed first: one that can't be parsed would otherwise be read again on every start
    sessionStorage.removeItem(key);
    const value = JSON.parse(stored || 'null');
    return value?.host === host && typeof value.username === 'string' ? value.username as string : '';
  } catch(error) {
    // the name of the error only: a parse message quotes what was stored
    console.error('Could not read the kept username', (error as Error).name);
    unread ||= !!stored;
    return '';
  }
}

// a name "Next" carried that storage would not keep as a draft, held for this page: the card that
// mounts next still shows it. Like a stored one, only for its server and once
let unkept: {host: string, username: string};

// typed, not submitted
export function storeUsernameDraft(host: string, username: string) {
  const kept = store(SERVER_USERNAME_DRAFT_KEY, host, username);
  if(kept) unkept = undefined;
  return kept;
}

export function takeUsernameDraft(host: string) {
  const held = unkept?.host === host ? unkept.username : '';
  unkept = undefined;
  const stored = take(SERVER_USERNAME_DRAFT_KEY, host);
  // the held one is newer than what storage still has
  return held || stored;
}

// submitted with "Next": sent once the server is there
export const storeUsernameToSubmit = (host: string, username: string) => store(SERVER_LOGIN_USERNAME_KEY, host, username);
export const takeUsernameToSubmit = (host: string) => take(SERVER_LOGIN_USERNAME_KEY, host);

// Takes back what "Next" or "Create account" carries to a later load, for a newer link or a switch
// that did not happen. The name stays, as a draft. Answers it when storage would not keep it as one,
// which the card says
export function cancelCarriedPress(host: string) {
  const username = takeUsernameToSubmit(host);
  const lost = username && !storeUsernameDraft(host, username) ? username : '';
  if(lost) unkept = {host, username};
  try {
    sessionStorage.removeItem(SERVER_REGISTER_AFTER_SELECTION_KEY);
  } catch(error) {
    console.error('Could not drop the pressed "Create account"', error);
  }
  return lost;
}

const CARRIED_INPUT = 'carried-username';

// The `input` for the name that the card drawn before the app hands to the app's card, which is not
// an edit by the visitor
export const createCarriedInputEvent = () => new CustomEvent('input', {bubbles: true, detail: CARRIED_INPUT});
export const isCarriedInput = (event: Event) => (event as CustomEvent).detail === CARRIED_INPUT;
