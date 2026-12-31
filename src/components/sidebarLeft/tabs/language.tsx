import {createMemo, createSignal, For, onMount, Show} from 'solid-js';
import {getWebLanguages, isAnyTranslationOn, isAppConfigKept, isChatTranslationOn, isTranslationOn, loadMissingAppConfig} from '@lib/languageScreen';
import {randomLong} from '@helpers/random';
import {LangPackLanguage} from '@layer';
import I18n, {i18n, join, LangPackKey} from '@lib/langPack';
import {pickLanguage} from '@components/chat/translation';
import CheckboxFieldTsx from '@components/checkboxFieldTsx';
import RadioFieldTsx from '@components/radioFieldTsx';
import RowTsx from '@components/rowTsx';
import Button from '@components/buttonTsx';
import {PreloaderTsx} from '@components/putPreloader';
import wordString from '@components/popups/wordString';
import Section from '@components/section';
import {useAppSettings} from '@stores/appSettings';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import {usePromiseCollector} from '@components/solidJsTabs/promiseCollector';
import styles from '@components/sidebarLeft/tabs/inviteFriends.module.scss';

type Failure = {message: Node | string, retry: Node | string};

// * worded as they are shown: a cached language pack can be older than these strings
const wordFailure = async(key: LangPackKey, english: string): Promise<Failure> => {
  const [message, retry] = await Promise.all([wordString(key), wordString('Teagram.Server.TryAgain')]);
  return {message: message ?? english, retry: retry ?? 'Try again'};
};

/** What stands for a part of the screen while it is asked for, or after that failed */
const LoadState = (props: {loading: boolean, failure: Failure, onRetry: () => void}) => (
  <>
  <Show when={props.loading}>
    <Section>
      <div class={styles.loading} role="status" aria-label={i18n('Loading').textContent}>
        <PreloaderTsx />
      </div>
    </Section>
  </Show>
  <Show when={props.failure} keyed>{(words) => (
    <Section>
      <div class={styles.failed} role="status">
        <div>{words.message}</div>
        <Button primaryTransparent class={styles.retryButton} onClick={() => props.onRetry()}>
          {words.retry}
        </Button>
      </div>
    </Section>
  )}</Show>
  </>
);

// ─────────────────────────────────────────────────────────────────────────────
// Section 1 — translation toggles + "Do not translate" picker
// ─────────────────────────────────────────────────────────────────────────────

const TranslateSection = () => {
  const [appSettings, setAppSettings] = useAppSettings();

  const doNotTranslate = createMemo(() => {
    const arr = appSettings.translations.doNotTranslate;
    if(!arr.length) {
      return [I18n.langCodeNormalized()];
    }

    return arr;
  });

  return (
    <Section
      name="TranslateMessages"
      caption="Translation.DoNotShow"
    >
      {isTranslationOn() && (<RowTsx>
        <RowTsx.CheckboxFieldToggle>
          <CheckboxFieldTsx
            checked={appSettings.translations.showInMenu}
            toggle
            onChange={(checked) => {
              setAppSettings('translations', 'showInMenu', checked);
            }}
          />
        </RowTsx.CheckboxFieldToggle>
        <RowTsx.Title>{i18n('ShowTranslateButton')}</RowTsx.Title>
      </RowTsx>)}
      {isChatTranslationOn() && (<RowTsx>
        <RowTsx.CheckboxFieldToggle>
          <CheckboxFieldTsx
            checked={appSettings.translations.enabled}
            toggle
            onChange={(checked) => {
              setAppSettings('translations', 'enabled', checked);
            }}
          />
        </RowTsx.CheckboxFieldToggle>
        <RowTsx.Title>{i18n('ShowTranslateChatButton')}</RowTsx.Title>
      </RowTsx>)}
      <RowTsx
        clickable={async() => {
          const languages = await pickLanguage(true, doNotTranslate());
          setAppSettings('translations', 'doNotTranslate', languages);
        }}
      >
        <RowTsx.Title
          titleRight={doNotTranslate().length < 3 ?
            join(doNotTranslate().map((lang) => i18n(`Language.${lang}`)), false) :
            i18n('Languages', [doNotTranslate().length])
          }
          titleRightSecondary
        >{i18n('DoNotTranslate')}</RowTsx.Title>
      </RowTsx>
    </Section>
  );
};

// * without a kept config it is unknown which translation switches the server has. They are asked for
// * apart from the list, which does not depend on them
const TranslationSettings = () => {
  const promiseCollector = usePromiseCollector();
  const [loading, setLoading] = createSignal(true);
  const [failure, setFailure] = createSignal<Failure>();

  const load = async() => {
    setLoading(true);
    setFailure();
    try {
      await loadMissingAppConfig();
    } catch(err) {
      console.error('the translation settings could not be loaded', err);
      setFailure(await wordFailure('Teagram.Language.TranslationFailed', 'Couldn\'t load the translation settings.'));
    }
    setLoading(false);
  };

  promiseCollector.collect(load());

  return (
    <>
    <LoadState loading={loading()} failure={!isAppConfigKept() && failure()} onRetry={load} />
    <Show when={isAnyTranslationOn()}>
      <TranslateSection />
    </Show>
    </>
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// Section 2 — language radio list. The fetch is collected into the tab's
// promise collector so opening waits for the list (avoids showing an empty
// section that suddenly fills with 50+ rows). On repeat opens
// `invokeApiCacheable` returns synchronously from cache, so no real wait.
// ─────────────────────────────────────────────────────────────────────────────

const LanguageListSection = () => {
  const promiseCollector = usePromiseCollector();
  const [languages, setLanguages] = createSignal<LangPackLanguage[]>([]);
  const [selectedLanguage, setSelectedLanguage] = createSignal<string>();
  const radioName = randomLong();
  const [loading, setLoading] = createSignal(true);
  const [failure, setFailure] = createSignal<Failure>();
  const [unavailable, setUnavailable] = createSignal<Node | string>();
  let webLangCodes: string[] = [];

  const loadLanguages = async() => {
    setLoading(true);
    setFailure();
    let langs1: LangPackLanguage[];
    try {
      langs1 = await getWebLanguages();
    } catch{
      setFailure(await wordFailure('Teagram.Language.ListFailed', 'Couldn\'t load the languages.'));
      setLoading(false);
      return;
    }

    if(!langs1.length) {
      setUnavailable(await wordString('Teagram.Server.FeatureUnavailable') ?? 'This feature isn\'t available on this server.');
      setLoading(false);
      return;
    }

    setLoading(false);
    // macos langpack disabled in legacy tab — kept the structure for parity
    const langs2: LangPackLanguage[] = [];

    const rendered = new Set<string>();
    webLangCodes = langs1.map((language) => language.lang_code);
    setLanguages(langs1.concat(langs2).filter((language) => {
      if(rendered.has(language.lang_code)) return false;
      rendered.add(language.lang_code);
      return true;
    }));

    const langPack = await I18n.getCacheLangPackAndApply();
    if(!rendered.has(langPack.lang_code)) {
      console.error('no language row', langPack);
      return;
    }

    setSelectedLanguage(langPack.lang_code);
  };

  promiseCollector.collect(loadLanguages());

  return (
    <>
    <LoadState loading={loading()} failure={failure()} onRetry={loadLanguages} />
    <Show when={isAppConfigKept() && !isAnyTranslationOn() && unavailable()}>
      <Section>
        <div class={styles.empty} role="status">{unavailable()}</div>
      </Section>
    </Show>
    <Show when={languages().length}>
      <Section>
        <form>
          <For each={languages()}>{(language) => (
            <RowTsx>
              <RowTsx.RadioField>
                <RadioFieldTsx
                  class="disable-hover"
                  checked={selectedLanguage() === language.lang_code}
                  name={radioName}
                  value={language.lang_code}
                  onChange={(checked) => {
                    if(!checked) return;
                    setSelectedLanguage(language.lang_code);
                    I18n.getLangPackAndApply(language.lang_code, webLangCodes.includes(language.lang_code));
                  }}
                />
              </RowTsx.RadioField>
              <RowTsx.Title>{language.name}</RowTsx.Title>
              <RowTsx.Subtitle>{language.native_name}</RowTsx.Subtitle>
            </RowTsx>
          )}</For>
        </form>
      </Section>
    </Show>
    </>
  );
};

// ─────────────────────────────────────────────────────────────────────────────
// Tab root
// ─────────────────────────────────────────────────────────────────────────────

const Language = () => {
  const [tab] = useSuperTab();

  onMount(() => {
    tab.header.classList.add('with-border');
    tab.container.classList.add('language-container');
  });

  return (
    <>
      <TranslationSettings />
      <LanguageListSection />
    </>
  );
};

export default Language;
