import privacyTab from './privacyTab';
import PrivacySection from '@components/privacySection';
import {LangPackKey} from '@lib/langPack';

const caption: LangPackKey = 'PrivacySettingsController.LastSeenDescription';

export default privacyTab('privacy-last-seen', (tab) => {
  new PrivacySection({
    tab,
    title: 'LastSeenTitle',
    inputKey: 'inputPrivacyKeyStatusTimestamp',
    captions: [caption, caption, caption],
    exceptionTexts: ['PrivacySettingsController.NeverShare', 'PrivacySettingsController.AlwaysShare'],
    appendTo: tab.scrollable,
    managers: tab.managers
  });
});
