export const addAccountState: {close?: () => void} = {};

export function closeAddAccount() {
  addAccountState.close?.();
}
