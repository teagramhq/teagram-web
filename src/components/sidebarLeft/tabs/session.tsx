import {Show} from 'solid-js';
import Button from '@components/buttonTsx';
import {IconTsx} from '@components/iconTsx';
import MediaHeader from '@components/mediaHeader';
import Section from '@components/section';
import SessionInfoRow from '@components/sidebarLeft/tabs/sessionInfoRow';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import type {AppSessionTab} from '@components/solidJsTabs/tabs';
import {formatDate} from '@helpers/date';
import {getRowIconBackgroundImage} from '@helpers/rowIconBackground';
import getSessionPlatformIcon from '@helpers/sessionPlatformIcon';
import {i18n} from '@lib/langPack';
import styles from '@components/sidebarLeft/tabs/sessionDetails.module.scss';

export default function SessionTab() {
  const [tab] = useSuperTab<typeof AppSessionTab>();

  const authorization = () => tab.payload.authorization;
  const isCurrent = () => !!authorization().pFlags.current;
  const icon = () => getSessionPlatformIcon(authorization());

  const application = () => [authorization().app_name, authorization().app_version].filter(Boolean).join(' ');
  const system = () => authorization().system_version || authorization().platform;
  const location = () => [authorization().region, authorization().country].filter(Boolean).join(', ');

  const terminate = async() => {
    if(await tab.payload.onTerminate()) {
      tab.close();
    }
  };

  const canTerminate = () => !!tab.payload.onTerminate;

  return (
    <>
      <MediaHeader class={styles.heroHeader}>
        <MediaHeader.Sticker
          size={100}
          element={
            <div
              class={styles.deviceIcon}
              style={{'background-image': getRowIconBackgroundImage(icon())}}
            >
              <IconTsx icon={icon()} />
            </div>
          }
        />
        <MediaHeader.Title class={styles.deviceName}>
          {/* a name the device gave itself, in whatever script: ordered by its own letters */}
          <span dir="auto">{authorization().device_model || application()}</span>
        </MediaHeader.Title>
        <MediaHeader.Subtitle color="secondary">
          {isCurrent() ?
            i18n('Online') :
            formatDate(
              new Date(Math.max(authorization().date_active, authorization().date_created) * 1000),
              {withTime: true, shortMonth: true}
            )}
        </MediaHeader.Subtitle>
      </MediaHeader>

      <Section
        name="Info"
        caption={location() ? 'AuthSessions.View.LocationInfo' : undefined}
      >
        <SessionInfoRow label={i18n('AuthSessions.View.Application')} value={application()} />
        <SessionInfoRow label={i18n('AuthSessions.View.System')} value={system()} />
        <SessionInfoRow label={i18n('AuthSessions.View.Location')} value={location()} />
      </Section>

      <Show when={canTerminate()}>
        <Section>
          <Button
            class="btn-primary btn-transparent danger"
            icon="stop"
            text="AuthSessions.View.TerminateSession"
            onClick={terminate}
          />
        </Section>
      </Show>
    </>
  );
}
