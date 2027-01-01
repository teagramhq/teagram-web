// The sign-in card for a server that isn't connected yet is drawn before the app, its theme and its
// language pack load. It reuses the root colours and strings the app last applied in this browser.
const BOOT_SHELL_KEY = 'teagram.boot-shell.v1';

export const BOOT_SHELL_STRINGS = [
  'Cancel',
  'Teagram.Registration.CreateAccount',
  'Teagram.Server.Address',
  'Teagram.Server.AddressInvalid',
  'Teagram.Server.AddressNotAllowed',
  'Teagram.Server.AddressPort',
  'Teagram.Server.Checking',
  'Teagram.Server.Confirm',
  'Teagram.Server.ConfirmNote',
  'Teagram.Server.ConfirmText',
  'Teagram.Server.ConfirmTitle',
  'Teagram.Server.Connecting',
  'Teagram.Server.DeleteConfirm',
  'Teagram.Server.DeleteFailed',
  'Teagram.Server.DeleteText',
  'Teagram.Server.DeleteTitle',
  'Teagram.Server.Fingerprint',
  'Teagram.Server.IdentityBlocked',
  'Teagram.Server.IdentityCancel',
  'Teagram.Server.IdentityChanged',
  'Teagram.Server.IdentityContinue',
  'Teagram.Server.IdentityTitle',
  'Teagram.Server.KeyMismatch',
  'Teagram.Server.LinkRefused',
  'Teagram.Server.LinkUnopened',
  'Teagram.Server.LoadFailed',
  'Teagram.Server.LoadFailedInvite',
  'Teagram.Server.LockedUnreachable',
  'Teagram.Server.OwnKeyMismatch',
  'Teagram.Server.OwnUnreachable',
  'Teagram.Server.PinUnavailable',
  'Teagram.Server.PinnedFingerprint',
  'Teagram.Server.Placeholder',
  'Teagram.Server.PresentedFingerprint',
  'Teagram.Server.SaveFailed',
  'Teagram.Server.TryAgain',
  'Teagram.Server.Unreachable',
  'Teagram.Server.Unsupported',
  'Teagram.Server.UseAnother',
  'Teagram.Server.UseTeagram',
  'Teagram.Server.WebSocketFailed'
] as const;

export type BootShellString = typeof BOOT_SHELL_STRINGS[number];

export type BootShell = {
  night?: boolean,
  cssText?: string,
  rtl?: boolean,
  strings?: Partial<Record<BootShellString, string>>
};

export function getBootShell(): BootShell {
  try {
    const saved = JSON.parse(localStorage.getItem(BOOT_SHELL_KEY) || 'null');
    if(!saved || typeof saved !== 'object') return {};
    // the card splits these: one that is not text would keep it from drawing
    return Object.values(saved.strings || {}).every((value) => typeof value === 'string') ? saved : {};
  } catch{
    return {};
  }
}

function writeBootShell(changes: BootShell) {
  try {
    localStorage.setItem(BOOT_SHELL_KEY, JSON.stringify({...getBootShell(), ...changes}));
  } catch{}
}

export function saveBootShellTheme(night: boolean, cssText: string) {
  writeBootShell({night, cssText});
}

// Raw templates: the card fills the placeholders itself.
export function saveBootShellStrings(strings: BootShell['strings'], rtl: boolean) {
  writeBootShell({strings, rtl});
}
