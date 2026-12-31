import {readFileSync} from 'node:fs';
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
  'stories: the server does not take new ones': [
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

// * the strings and template texts of a source that name Telegram, wherever in them the name stands
function literalsNamingTelegram(source: string) {
  const found: string[] = [];
  const check = (text: string) => {
    if(/\bTelegram\b/.test(text)) found.push(text);
  };

  const ast = parseSync(source, {
    filename: 'source.ts',
    babelrc: false,
    configFile: false,
    parserOpts: {plugins: ['typescript', 'decorators-legacy']}
  });
  traverse(ast, {
    StringLiteral: ({node}) => check(node.value),
    TemplateElement: ({node}) => check(node.value.cooked)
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

  it.each([
    'src/lib/serviceWorker/push.ts',
    'src/lib/appManagers/apiUpdatesManager.ts',
    'src/lib/appManagers/appMessagesManager.ts'
  ])('writes no Telegram name into a notification or message from %s', (path) => {
    expect(literalsNamingTelegram(readFileSync(path, 'utf8'))).toEqual([]);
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
