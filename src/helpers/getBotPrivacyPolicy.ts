/*
 * https://github.com/morethanwords/tweb
 * Copyright (C) 2019-2021 Eduard Kuzmenko
 * https://github.com/morethanwords/tweb/blob/master/LICENSE
 */

import {BotInfo} from '@layer';
import safeWindowOpen from '@helpers/dom/safeWindowOpen';

export function botHasPrivacyCommand(botInfo: BotInfo.botInfo) {
  return botInfo.commands?.some((c) => c.command === 'privacy') ?? false;
}

/**
 * Resolves the bot privacy policy action:
 * 1) privacy_policy_url set -> open it;
 * 2) else a /privacy command -> send /privacy in the bot chat;
 * 3) else the bot has no policy, and nothing offers one.
 */
export function resolveBotPrivacyPolicy(botInfo: BotInfo.botInfo): {url: string} | {sendCommand: true} | undefined {
  if(botInfo.privacy_policy_url) return {url: botInfo.privacy_policy_url};
  if(botHasPrivacyCommand(botInfo)) return {sendCommand: true};
}

/**
 * Acts on the resolved policy: opens the URL in a new tab, or runs
 * sendPrivacyCommand() — the caller's "open the bot chat and send /privacy".
 * Shared by the bot profile row and the mini-app menu item.
 */
export function openBotPrivacyPolicy(botInfo: BotInfo.botInfo, sendPrivacyCommand: () => void) {
  const resolved = resolveBotPrivacyPolicy(botInfo);
  if(!resolved) return;
  if('url' in resolved) {
    safeWindowOpen(resolved.url);
    return;
  }

  sendPrivacyCommand();
}
