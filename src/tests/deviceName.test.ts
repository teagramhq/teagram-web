import {describe, expect, it} from 'vitest';
import getDeviceName from '@helpers/deviceName';
import {NetworkerFactory} from '@appManagers/networkerFactory';
import {setEnvironment} from '@environment/utils';

const SYSTEMS = {
  macOS: 'Macintosh; Intel Mac OS X 10_15_7',
  Windows: 'Windows NT 10.0; Win64; x64',
  Linux: 'X11; Linux x86_64',
  Android: 'Linux; Android 10; K',
  iOS: 'iPhone; CPU iPhone OS 18_6 like Mac OS X'
};

type System = keyof typeof SYSTEMS;

const blink = (system: string, tail = '') => `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 ${tail}Safari/537.36`;
const webkit = (system: string, product: string) => `Mozilla/5.0 (${system}) AppleWebKit/605.1.15 (KHTML, like Gecko) ${product}`;

function userAgent(browser: 'Chrome' | 'Safari' | 'Firefox' | 'Edge', system: System) {
  const comment = SYSTEMS[system];
  const mobile = system === 'Android' ? 'Mobile ' : '';
  if(system === 'iOS') {
    return webkit(comment, {
      Chrome: 'CriOS/140.0.7339.101 Mobile/15E148 Safari/604.1',
      Safari: 'Version/18.6 Mobile/15E148 Safari/604.1',
      Firefox: 'FxiOS/140.0 Mobile/15E148 Safari/605.1.15',
      Edge: 'Version/18.0 EdgiOS/140.3485.71 Mobile/15E148 Safari/604.1'
    }[browser]);
  }

  switch(browser) {
    case 'Chrome':
      return blink(comment, mobile);
    case 'Edge':
      return blink(comment, mobile) + (system === 'Android' ? ' EdgA/140.0.0.0' : ' Edg/140.0.0.0');
    case 'Firefox':
      return system === 'Android' ?
        'Mozilla/5.0 (Android 14; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0' :
        `Mozilla/5.0 (${comment}; rv:140.0) Gecko/20100101 Firefox/140.0`;
    case 'Safari':
      return webkit(comment, 'Version/18.6 Safari/605.1.15');
  }
}

/** The server keeps this much of a device name. */
const stored = (name: string) => name.slice(0, 128);

describe('device name', () => {
  const cases = (['Chrome', 'Safari', 'Firefox', 'Edge'] as const).flatMap((browser) => {
    // Safari is Apple's alone
    const systems = (Object.keys(SYSTEMS) as System[]).filter((system) => browser !== 'Safari' || system === 'macOS' || system === 'iOS');
    return systems.map((system) => [browser, system] as const);
  });

  it.each(cases)('names %s on %s, whole or cut by the server', (browser, system) => {
    const expected = `${browser} on ${system}`;
    expect(getDeviceName(userAgent(browser, system))).toBe(expected);
    expect(getDeviceName(stored(userAgent(browser, system)))).toBe(expected);
  });

  it('calls any other browser just that', () => {
    const mac = SYSTEMS.macOS;
    expect(getDeviceName(blink(mac) + ' OPR/120.0.0.0')).toBe('Browser on macOS');
    expect(getDeviceName(blink(SYSTEMS.Android, 'Mobile ').replace('Chrome/', 'SamsungBrowser/28.0 Chrome/'))).toBe('Browser on Android');
    // an app's web view on iOS, and on Android
    expect(getDeviceName(webkit(SYSTEMS.iOS, 'Mobile/15E148'))).toBe('Browser on iOS');
    expect(getDeviceName(blink(SYSTEMS.Android, 'Mobile ').replace('Chrome/', 'Version/4.0 Chrome/'))).toBe('Browser on Android');
    expect(getDeviceName('SomethingElse/1.0')).toBe('Browser');
    expect(getDeviceName(undefined)).toBe('Browser');
  });

  it('knows an iPad that claims to be a Mac', () => {
    expect(getDeviceName(userAgent('Safari', 'macOS'), true)).toBe('Safari on iOS');
  });

  it('is what the app reports to the server, unless the user named this browser', () => {
    setEnvironment({USER_AGENT: userAgent('Chrome', 'macOS')} as any);
    const factory = new NetworkerFactory() as any;
    const reported = () => factory.getCommonOptions().getInitConnectionParams().deviceModel;

    expect(reported()).toBe('Chrome on macOS');
    factory.setDeviceModel('Work laptop');
    expect(reported()).toBe('Work laptop');
  });
});
