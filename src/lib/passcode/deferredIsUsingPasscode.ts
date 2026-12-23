import deferredPromise from '@helpers/cancellablePromise';

import StaticUtilityClass from '@lib/staticUtilityClass';


export default class DeferredIsUsingPasscode extends StaticUtilityClass {
  private static deferred = deferredPromise<void>();
  private static value: boolean;

  /** Reads the value when it is first asked for: a page learns which server it is for only after this module has loaded */
  public static load: () => void;

  public static resolveDeferred(value: boolean) {
    this.load = undefined;
    this.value = value;
    this.deferred?.resolve();
    this.deferred = undefined;
  }

  public static async isUsingPasscode() {
    this.load?.();
    if(this.deferred) await this.deferred;

    if(typeof this.value !== 'boolean') throw new Error('Is using passcode is not boolean WTF?');

    return this.value;
  }

  public static isUsingPasscodeUndeferred() {
    return this.value;
  }

  /**
   * Mainly for Service worker
   */
  public static resetDeferred() {
    this.value = undefined;
    this.deferred = deferredPromise();
  }
}
