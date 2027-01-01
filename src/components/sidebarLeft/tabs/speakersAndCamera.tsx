import {onMount} from 'solid-js';
import Section from '@components/section';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import MicrophoneLevelMeter from '@components/call/microphoneLevelMeter';
import CallCameraSection from '@components/call/cameraSection';
import {
  CallDeviceRow,
  useCallDeviceSettings
} from '@components/call/callDeviceSettings';

import '@components/call/settingsPopup.scss';

// Speakers-and-Camera settings tab. Mirrors tdesktop's settings_calls
// "Calls" panel: Speakers → Microphone (+ live level meter) → Camera (+
// preview). We deliberately do NOT include tdesktop's "Open system sound
// preferences" entry — there is no web-platform analog.
//
// The "use the same devices for calls" toggle that tdesktop carries is also
// omitted: tweb has no separate "global" audio output device (the only
// non-call output device picker is the RTMP livestream sink, which is
// per-livestream-popup), so the toggle would always be a no-op here.

export default function SpeakersAndCamera() {
  const [tab] = useSuperTab();
  const callDevices = useCallDeviceSettings();

  onMount(() => {
    tab.header.classList.add('with-border');
  });

  return (
    <>
      <Section name="CallSettings.OutputSection">
        <CallDeviceRow
          settings={callDevices}
          kind="speaker"
          titleLangKey="CallSettings.OutputDevice"
        />
      </Section>

      <Section name="CallSettings.InputSection">
        <CallDeviceRow
          settings={callDevices}
          kind="microphone"
          titleLangKey="CallSettings.InputDevice"
        />
        <div class="speakers-and-camera-meter-wrap">
          <MicrophoneLevelMeter deviceId={callDevices.deviceId('microphone')} />
        </div>
      </Section>

      <CallCameraSection settings={callDevices} />
    </>
  );
}
