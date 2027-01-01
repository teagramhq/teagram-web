import {readdirSync, readFileSync} from 'node:fs';
import {parseSync, traverse} from '@babel/core';
import lang from '@/lang';
import langSign from '@/langSign';

// * the texts that still say Telegram, each under its reason. A new one fails here: word it "Teagram", or add it
// * under the reason that lets it stay
const STILL_SAYS_TELEGRAM: {[reason: string]: string[]} = {
  'names Telegram itself: a sticker pack is imported from it': [
    'Teagram.Import.Telegram',
    'Teagram.Import.TelegramLink',
    'Teagram.Import.TelegramToken',
    'Teagram.Import.DownloadTelegram',
    'Teagram.Import.TelegramFailed',
    'Teagram.Import.TelegramNetworkFailed',
    'Teagram.Import.TelegramTokenRequired',
    'Teagram.Import.TelegramTokenInvalid',
    'Teagram.Import.TelegramTokenRemoveFailed'
  ],
  'upstream only: the phone, code and QR cards sign in to Telegram, and a Teagram server gets the username card': [
    'Login.Title',
    'Login.Code.SentInApp',
    'Login.ResetEmail.Text',
    'Login.QR.Help1',
    'Login.QR.Subtitle'
  ],
  'the message report flow, whose texts MAIN-6006 sets': [
    'ReportSentInfo',
    'Reported2'
  ],
  'Premium: the server does not have it': [
    'RichMessage.PremiumRequired.Text',
    'Story.ToastPremiumSaveToGallery',
    'InviteViaLink.Premium.Subscribe',
    'Summary.Limited.Text',
    'TelegramPremiumSubscribedSubtitle',
    'TelegramPremiumPeerTitle',
    'TelegramPremiumPeerSubtitle',
    'TelegramPremiumPeerSubtitleEmojiStatus',
    'Privacy.VoiceMessagesPremiumCaption',
    'Privacy.MessagesInfo',
    'PrivacySettings.Messages.PremiumError',
    'PrivacySettings.Voice.PremiumError',
    'Privacy.GiftsPremiumError',
    'OnlyPremiumCanMessage',
    'LimitReachedPinDialogs',
    'LimitReachedCommunities',
    'LimitReachedFolders',
    'LimitReachedSharedFolderInvites',
    'LimitReachedChatInFolders',
    'ExpiredViewsStubPremiumDescription',
    'StoryViewsPremiumHint',
    'AnimatedEffectPremium',
    'PrivacyLastSeenPremium',
    'PrivacyLastSeenPremiumForPremium',
    'PrivacyLastSeenPremiumInfoForPremium',
    'CustomEmoji.PremiumAlert',
    'GroupEmojiPack.LinkInfo',
    'Schedule.Repeat.PremiumRequired',
    'Premium.Boarding.NoAds.Info',
    'Premium.Boarding.Badge.Info',
    'Premium.Boarding.Title',
    'Premium.Boarding.Info',
    'Premium.Boarding.Got.Info',
    'Premium.Boarding.Peer.Title',
    'Premium.Boarding.Peer.Info',
    'Premium.Boarding.PeerStatus.Info',
    'Premium.Boarding.About.Title',
    'Premium.Boarding.About.Text',
    'Premium.Boarding.About.Tos',
    'Premium.Boarding.AppStore.Success',
    'Premium.Offset.AlreadyHave',
    'Language.TranslateMessages.Channel.Premium',
    'AudioAndVideoTranscription.PremiumAlert',
    'FolderShowTagsInfoPremium',
    'AiEditor.PremiumFlood',
    'SimilarChannels.Unlock',
    'Chat.DownloadLimit.Text',
    'Chat.UploadLimit.Text',
    'Login.ResetEmail.NeedPremium',
    'Login.ResetEmail.NeedPremiumText'
  ],
  'gifts, giveaways and boosts: the server does not have them': [
    'Giveaway.Info',
    'Giveaway.Info.End',
    'Giveaway.Info.Date',
    'Giveaway.Info.Date.End',
    'Giveaway.Info.Several',
    'Giveaway.Info.Several.End',
    'Giveaway.Info.Several.Date',
    'Giveaway.Info.Several.Date.End',
    'Giveaway.Results.NoWinners.Stars',
    'BoostsViaGifts.AdditionalPrizesSubtitleOff',
    'Giveaway.WithSubscriptionsSingle',
    'Giveaway.WithSubscriptionsPlural',
    'GiftCode.ShareReceived',
    'GiftModal.Title.You',
    'BoostsViaGifts.DurationSubtitle',
    'Boost.GiftPremium',
    'Boost.Reassign.Wait',
    'GiftTelegramPremiumTitle',
    'GiftTelegramPremiumDescription',
    'ActionGiftPremiumSubtitle2',
    'PremiumNeededForBoosting',
    'CantBoostWithGiftedPremiumDescription',
    'BoostingGiveawayJustStarted',
    'BoostingReceivedPrizeDuration',
    'BoostingUnclaimedPrizeDuration',
    'BoostingReceivedGiftDuration',
    'BoostingLinkUsed',
    'BoostingLinkAllows',
    'BoostingLinkAllowsToUser',
    'BoostingLinkAllowsAnyone',
    'BoostingTelegramPremiumFor',
    'BoostingPremium',
    'TelegramPremiumUserGiftedPremiumDialogTitleWithPlural',
    'TelegramPremiumUserGiftedPremiumDialogTitleWithPluralSomeone',
    'GiftPremiumActivateErrorTitle',
    'StarGiftFragmentTransferText',
    'StarGiftUpgradeTransferableText',
    'StarGiftUpgradeTransferableTextPrepaid',
    'StarGiftValueAboutAverage',
    'StarGiftValueAboutLastTelegram',
    'StarGiftMinimumPriceTooltip',
    'StarGiftAveragePriceTooltip',
    'StarGiftViewResaleTelegram',
    'Giveaway.Results.NoWinners',
    'Giveaway.Results',
    'Giveaway.Results.Subtitle',
    'BoostsViaGifts.EndSubtitle',
    'BoostsViaGifts.AdditionalPrizesDetailed',
    'BoostsViaGifts.AdditionalPrizesDetailedWith',
    'Boost.GetMoreBoosts',
    'BoostingGiveawayMsgInfoPlural1',
    'BoostingGiveawayHowItWorksText',
    'BoostingGiveawayHowItWorksTextEnd'
  ],
  'Stars and Grams: the server does not have them': [
    'Stars.TOS',
    'Stars.TransactionTOS',
    'InviteLink.Subscription.Caption',
    'Stars.Subscribe.Terms',
    'Stars.TopUp.Label_default',
    'BoostingStars',
    'TelegramStars',
    'TelegramStarsInfo',
    'Stars.Transaction.API',
    'Stars.Transaction.Premium',
    'Stars.Transaction.GramTOS',
    'ActionGiftStarsSubtitle',
    'ActionGiftStarsSubtitleYou',
    'GiftStarsSubtitle',
    'StarsRating.Subtitle',
    'StarsRating.SubtitleMy',
    'StarsRating.Row1Title',
    'StarsRating.Row1Subtitle'
  ],
  'ads: the server does not have them': [
    'Ads.Reported',
    'RevenueSharingAdsInfo4SubtitleLearnMore1',
    'ReportAdLearnMore',
    'AdHidden',
    'RevenueSharingAdsAlertSubtitle',
    'RevenueSharingAdsInfo2Subtitle',
    'RevenueSharingAdsInfo3Subtitle',
    'RevenueSharingAdsInfo4Subtitle2',
    'Stars.Transaction.Ads',
    'Chat.Message.Ad.Text',
    'Chat.Message.Sponsored.Link'
  ],
  'payments: the server does not have them': [
    'PaymentCardSavePaymentInformationInfoLine1',
    'PrivacyPaymentsClearInfo'
  ],
  'calls, group calls and live streams: the server does not have them': [
    'VoipRateCallAlert',
    'PrivacySettingsController.P2p.Desc',
    'Rtmp.MediaViewer.Failed.Description',
    'InviteLink.QRCode.InfoGroupCall',
    'Call.StatusGroupInvite',
    'CallLink.About',
    'ConferenceCall.Join.Text',
    'ConferenceCall.Join.TextInviter',
    'ConferenceCall.Unsupported'
  ],
  'stories: the server takes none, so this never shows, and a feature it lacks keeps its text rather than naming Teagram\'s apps': [
    'Story.Unsupported'
  ],
  'phone numbers and sign-up notices: accounts have a username only': [
    'PrivacyPhoneInfo',
    'PrivacyPhoneInfo3',
    'Contacts.PhoneNumber.NotRegistred',
    'ContactJoined',
    'Chat.Service.PeerJoinedTelegram'
  ],
  'bot keyboards and the verification codes bot: the server does not have them': [
    'AreYouSureShareMyContactInfoBot',
    'VerificationCodesBotDescription'
  ],
  'new-login confirmations, unofficial-client flags and suggested photos: the server sends none': [
    'UnconfirmedAuthDeniedWarning',
    'ProfileUnofficialSecurityRisk',
    'Action.SuggestedProfilePhoto'
  ],
  'login email: the server has none, so none is ever changed': [
    'EmailSetup.ChangeSubtitle'
  ],
  'mini apps: the server does not have them': [
    'BotWebAppDisclaimerSubtitle',
    'WebAppDisclaimerUrl',
    'PeerInfo.AppFooter',
    'PeerInfo.AppFooterAdmin',
    'BotStorySharingNotSupported'
  ],
  'business, chat automation, anti-spam, fact checks, age checks and frozen accounts: the server does not have them': [
    'ChatAutomation.BotDescription',
    'BusinessLocationMapUnsupported',
    'ChannelAntiSpamInfo',
    'FactCheckToast',
    'FactCheckFooter',
    'AgeVerification.Text',
    'AgeVerification.TextGB',
    'Frozen.Violation.Subtitle'
  ]
};

function saysTelegram() {
  return Object.entries({...lang, ...langSign})
  .filter(([, value]) => Object.values(typeof(value) === 'string' ? {value} : value).some((text) => /telegram/i.test(text)))
  .map(([key]) => key);
}

// * the same for the texts written straight into the sources, outside the language files
const WRITTEN_IN_SOURCE: {[reason: string]: {[path: string]: string[]}} = {
  'names Telegram itself: a sticker pack is imported from it': {
    'src/components/popups/stickerPackImport.tsx': [
      'Could not load saved Telegram bot token',
      'Could not save Telegram bot token'
    ],
    'src/helpers/telegramStickerPackImport.ts': [
      'A Telegram sticker file is too large to import.',
      'Could not download Telegram sticker file',
      'Could not prepare a Telegram sticker file.',
      'Could not reach Telegram Bot API',
      'Could not read Telegram sticker download',
      'Enter a public Telegram sticker or custom-emoji pack link.',
      'Enter a valid Telegram bot token.',
      'Telegram did not return a downloadable file path.',
      'Telegram did not return a downloadable sticker.',
      'Telegram did not return a pack title.',
      'Telegram did not return a sticker pack.',
      'Telegram did not return custom emoji identifiers for this pack.',
      'Telegram did not return custom emoji stickers.',
      'Telegram did not return every custom emoji sticker.',
      'Telegram file download failed (HTTP ',
      'Telegram request failed (HTTP ',
      'Telegram response host did not match the Telegram API.',
      'Telegram returned a redirect, which is not allowed.',
      'Telegram returned a response without a valid URL.',
      'Telegram returned an empty sticker file.',
      'Telegram returned an error: ',
      'Telegram returned an invalid file size.',
      'Telegram returned an unreadable response.',
      'Telegram returned an unsafe file path.',
      'Telegram returned invalid sticker information.',
      'This Telegram link does not point to a supported pack type.',
      'This Telegram pack contains an unsupported file format.',
      'This Telegram pack contains files Teagram cannot import.',
      'This Telegram pack exceeds the 110 MB download limit.',
      'This Telegram pack has no stickers.',
      'This Telegram pack has too many stickers to import.'
    ],
    'src/helpers/telegramStickerPackTokenStorage.ts': [
      'Enter a valid Telegram bot token.'
    ],
    'src/lib/mainWorker/telegramStickerPackTokenStorageManager.ts': [
      'Could not remove the saved Telegram bot token.',
      'Could not save the Telegram bot token.',
      'Enter a valid Telegram bot token.'
    ]
  },
  'never shown: identifiers, and the error of a build that targets Telegram': {
    'src/lib/mtproto/dcConfigurator.ts': [
      '[MT] private route requested for a Telegram target'
    ],
    'src/lib/richTextProcessor/index.ts': [
      'Telegram'
    ],
    'src/lib/richTextProcessor/wrapRichText.ts': [
      'Telegram'
    ],
    'src/lib/settingsSearch/generated.ts': [
      'AppStickersAndEmojiTab:Telegram.InstalledStickerPacksController'
    ]
  }
};

// * the language files have their own list; tests, sandboxes and vendored code ship no text to a user
const NOT_SCANNED = /^src\/(tests|vendor|scripts|components\/popupSandbox|components\/bubbleSandbox)\/|\/testData\.ts$|^src\/(lang|langSign)\.ts$/;

function writtenInSource() {
  const keys = new Set(Object.keys({...lang, ...langSign}));
  const found = readdirSync('src', {recursive: true, encoding: 'utf8'})
  .map((file) => 'src/' + file.replace(/\\/g, '/'))
  .filter((path) => /\.tsx?$/.test(path) && !NOT_SCANNED.test(path))
  .flatMap((path) => {
    const source = readFileSync(path, 'utf8');
    // * only a file that has the name at all is parsed
    if(!/\bTelegram\b/.test(source)) return [];
    return literalsNamingTelegram(source, path.endsWith('.tsx'))
    .filter((text) => !keys.has(text))
    .map((text) => `${path}: ${text}`);
  });

  return [...new Set(found)].sort();
}

// * the strings and template texts of a source that name Telegram, wherever in them the name stands
function literalsNamingTelegram(source: string, tsx = false) {
  const found: string[] = [];
  const check = (text: string) => {
    if(/\bTelegram\b/.test(text)) found.push(text);
  };

  const ast = parseSync(source, {
    filename: 'source.tsx',
    babelrc: false,
    configFile: false,
    parserOpts: {plugins: tsx ? ['typescript', 'jsx', 'decorators-legacy'] : ['typescript', 'decorators-legacy']}
  });
  traverse(ast, {
    StringLiteral: ({node}) => check(node.value),
    TemplateElement: ({node}) => check(node.value.cooked),
    JSXText: ({node}) => check(node.value)
  });
  return found;
}

describe('the web app calls itself Teagram', () => {
  const allowed = Object.values(STILL_SAYS_TELEGRAM).flat();

  it('says Telegram only in the listed texts', () => {
    expect(saysTelegram().filter((key) => !allowed.includes(key))).toEqual([]);
  });

  it('lists no text that stopped saying Telegram, and none twice', () => {
    const found = saysTelegram();
    expect(allowed.filter((key) => !found.includes(key))).toEqual([]);
    expect(allowed.filter((key, index) => allowed.indexOf(key) !== index)).toEqual([]);
  });

  it('writes Telegram straight into a source only in the listed texts, and lists none that is gone', () => {
    const listed = Object.values(WRITTEN_IN_SOURCE)
    .flatMap((files) => Object.entries(files))
    .flatMap(([path, texts]) => texts.map((value) => `${path}: ${value}`));

    expect(writtenInSource()).toEqual([...listed].sort());
  });

  it.each([
    'index.html',
    'public/index.html',
    'public/site.webmanifest',
    'public/site_apple.webmanifest'
  ])('names Telegram in %s only as the protocol', (path) => {
    expect(readFileSync(path, 'utf8')).not.toMatch(/Telegram(?! protocol)/);
  });

  it('finds the name in the middle of a string or template, and not in code or comments', () => {
    const source = [
      '// Telegram in a comment',
      'const view: TelegramWebView = TelegramWebView;',
      'notify(\'New message on Telegram\', `from ${view} on Telegram today`);'
    ].join('\n');

    expect(literalsNamingTelegram(source)).toEqual(['New message on Telegram', ' on Telegram today']);
  });
});
