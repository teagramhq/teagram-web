import {SERVER_LOGIN_USERNAME_KEY, SERVER_USERNAME_DRAFT_KEY} from '@config/serverSelection';

// A username carried across the reload a server change causes, with the server it was typed for:
// it is only ever shown, or sent, there.
// A name that cannot be kept is typed again. What a reload itself needs, the caller writes and reports.
function store(key: string, host: string, username: string) {
  try {
    if(username) sessionStorage.setItem(key, JSON.stringify({host, username}));
    else sessionStorage.removeItem(key);
  } catch(error) {
    console.error('Could not keep the username', error);
  }
}

function take(key: string, host: string) {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || 'null');
    sessionStorage.removeItem(key);
    return value?.host === host && typeof value.username === 'string' ? value.username as string : '';
  } catch{
    return '';
  }
}

// typed, not submitted
export const storeUsernameDraft = (host: string, username: string) => store(SERVER_USERNAME_DRAFT_KEY, host, username);
export const takeUsernameDraft = (host: string) => take(SERVER_USERNAME_DRAFT_KEY, host);
// submitted with "Next": sent once the server is there
export const storeUsernameToSubmit = (host: string, username: string) => store(SERVER_LOGIN_USERNAME_KEY, host, username);
export const takeUsernameToSubmit = (host: string) => take(SERVER_LOGIN_USERNAME_KEY, host);
