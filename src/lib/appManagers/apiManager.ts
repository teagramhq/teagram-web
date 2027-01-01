/*
 * Originally from:
 * https://github.com/zhukov/webogram
 * Copyright (C) 2014 Igor Zhukov <igor.beatle@gmail.com>
 * https://github.com/zhukov/webogram/blob/master/LICENSE
 */

import type {UserAuth} from '@appManagers/constants';
import type {DcAuthKey, DcId, DcServerSalt, InvokeApiOptions, TrueDcId} from '@types';
import type {MethodDeclMap} from '@layer';
import type TcpObfuscated from '@lib/mtproto/transports/tcpObfuscated';
import sessionStorage from '@lib/sessionStorage';
import MTPNetworker, {MTMessage} from '@lib/mtproto/networker';
import {assertValidDcId, ConnectionType, constructTelegramWebSocketUrl, DcConfigurator, TransportType} from '@lib/mtproto/dcConfigurator';
import deferredPromise, {CancellablePromise} from '@helpers/cancellablePromise';
import App from '@config/app';
import {MOUNT_CLASS_TO} from '@config/debug';
import {IDB} from '@lib/files/idb';
import ctx from '@environment/ctx';
import noop from '@helpers/noop';
import Modes from '@config/modes';
import bytesFromHex from '@helpers/bytes/bytesFromHex';
import bytesToHex from '@helpers/bytes/bytesToHex';
import isObject from '@helpers/object/isObject';
import pause from '@helpers/schedulers/pause';
import ApiManagerMethods from '@appManagers/apiManagerMethods';
import {getEnvironment} from '@environment/utils';
import tsNow from '@helpers/tsNow';
import transportController from '@lib/mtproto/transports/controller';
import MTTransport from '@lib/mtproto/transports/transport';
import AccountController from '@lib/accounts/accountController';
import {AppStoragesManager} from '@appManagers/appStoragesManager';
import CacheStorageController from '@lib/files/cacheStorage';
import {ActiveAccountNumber} from '@lib/accounts/types';
import makeError from '@helpers/makeError';
import clearPasscodeStorage from '@lib/passcode/clearPasscodeStorage';
import {MTAuthKey} from '@lib/mtproto/authKey';
import {isPrivateMtprotoTarget} from '@config/mtprotoTarget';
import {recoverRejectedAuthKey, withAuthKeyRecoveryLock} from '@lib/mtproto/authKeyRecovery';
import {clearAllGuestCredentials, clearGuestCredentialsForAccount} from '@lib/guestCredentialStorage';
import {notifyGuestCredentialInvalidation} from '@lib/guestCredentialBroadcast';
import {clearGuestAccountLocalState, clearInvalidatedGuestAccount as clearInvalidatedGuestAccountLocally, createSlotChangedError, SlotMoves} from '@lib/guestAccountLocalCleanup';
import {createBroadcastChannelWrapper} from '@lib/broadcastChannelWrapper';
import {MainBroadcastChannelEvents, unversionedMainBroadcastChannelName} from '@config/broadcastChannel';
import {beginChatPageSnapshotShift, finishChatPageSnapshotShift} from '@lib/chatPageSnapshot';
import TempAuthKeys, {StoredTempAuthKey} from '@lib/mtproto/tempAuthKeys';
/**
 * To not be used in an ApiManager instance as there is no account number attached to it
 */
import globalRootScope from '@lib/rootScope';
import RepayRequestHandler from '@appManagers/utils/repayRequestHandler';
import {AUTH_METHODS_WITH_RAW_ERRORS, AuthLogRedactor, getAuthMethod, secureAuthNetworker} from './authLogRedaction';
import {PerformanceRpcTrace, performancePhaseTrace} from '@appManagers/performanceTrace';
import {trackHistoryPerformanceRpc} from '@appManagers/performanceHistoryTrace';

const PREMIUM_FILE_NETWORKERS_COUNT = 6;
const REGULAR_FILE_NETWORKERS_COUNT = 3;
const DESTROY_NETWORKERS = true;
let loggingOutEventCounter = 0;

function createLoggingOutEventId() {
  return `${Date.now().toString(36)}-${(++loggingOutEventCounter).toString(36)}-${Math.random().toString(36).slice(2)}`;
}

// * `moves` is sent only when a slot moved: a sign-out that shifts nothing says just which account it was
const slotMovesPayload = (moves?: SlotMoves) => Object.keys(moves ?? {}).length ? {moves} : {};

/**
 * The other tabs of this server: a private tab has a worker of its own, which never hears this one's sign-out. Sent
 * once, by the worker that signed out, next to its own `logging_out` event. The message stays queued after the
 * channel closes, so it is closed right away
 */
export function broadcastLoggingOut(payload: MainBroadcastChannelEvents['logging_out']) {
  const channel = createBroadcastChannelWrapper<MainBroadcastChannelEvents>(unversionedMainBroadcastChannelName);
  channel.emit('logging_out', payload);
  channel.close();
}

export class ApiManager extends ApiManagerMethods {
  private static fillTimeManagerOffsetPromise: Promise<void>;

  private cachedNetworkers: {
    [transportType in TransportType]: {
      [connectionType in ConnectionType]: {
        [dcId: DcId]: MTPNetworker[]
      }
    }
  };

  private cachedExportPromise: {[x: number]: Promise<unknown>};
  private gettingNetworkers: {[dcIdAndType: string]: Promise<MTPNetworker>};
  private authKeyRecoveryTargets: Map<number, {networker: MTPNetworker, transport: MTTransport}>;
  private nextAuthKeyRecoveryId: number;
  // * Perfect Forward Secrecy: temporary keys per DC, and per its media cluster
  private tempAuthKeys: {[dcIdAndCluster: string]: TempAuthKeys};
  private droppedTempAuthKeys: boolean;
  private baseDcId: DcId;
  private finishFirstDialogsDispatchTrace?: () => void;

  private afterMessageTempIds: {
    [tempId: string]: {
      messageId: string,
      promise: Promise<any>
    }
  };

  private transportType: TransportType;

  private loggingOut: boolean;

  private authLogRedactor?: AuthLogRedactor;
  private failedKeyExchange?: ApiError;

  private performanceRpcTrace?: PerformanceRpcTrace;

  constructor() {
    super();
    this.name = 'API';

    if(import.meta.env.VITE_PERF_TRACE === '1' || import.meta.env.VITE_PERF_SEARCH_TRACE === '1' || import.meta.env.VITE_PERF_HISTORY_TRACE === '1') {
      this.performanceRpcTrace = new PerformanceRpcTrace(true);
    }

    this.cachedNetworkers = {} as any;
    this.cachedExportPromise = {};
    this.gettingNetworkers = {};
    this.authKeyRecoveryTargets = new Map();
    this.nextAuthKeyRecoveryId = 0;
    this.tempAuthKeys = {};
    this.baseDcId = 0;
    this.afterMessageTempIds = {};

    this.transportType = isPrivateMtprotoTarget() ? 'websocket' : Modes.transport;

    // * Make sure that the used autologin_token is no more than 10000 seconds old
    // * https://core.telegram.org/api/url-authorization
    const REFRESH_CONFIG_INTERVAL = (10000 - 30) * 1000;
    setInterval(() => {
      if(this.config) this.getConfig(true);
    }, REFRESH_CONFIG_INTERVAL);
  }

  protected after() {
    const result = super.after();

    if(import.meta.env.VITE_MTPROTO_AUTO && Modes.multipleTransports) {
      transportController.addEventListener('transport', (transportType) => {
        this.changeTransportType(transportType);
      });
    }

    this.apiUpdatesManager.addMultipleEventsListeners({
      updateConfig: () => {
        this.getConfig(true);
        this.getAppConfig(true);
      }
    });

    this.rootScope.addEventListener('user_auth', () => {
      if(this.config) { // refresh configs if had a config during authorization
        this.apiUpdatesManager.processLocalUpdate({_: 'updateConfig'});
      }
    });

    this.rootScope.addEventListener('premium_toggle', (isPremium) => {
      this.iterateNetworkers(({networker, connectionType, dcId, transportType}) => {
        if(connectionType === 'client' || transportType !== 'websocket') {
          return;
        }

        const transport = networker.transport;
        if(!transport) {
          this.log.error('wow what, no transport?', networker);
          return;
        }

        if((transport as TcpObfuscated).connection) {
          const url = constructTelegramWebSocketUrl(dcId, connectionType, isPremium);
          (transport as TcpObfuscated).changeUrl(url);
        }
      });
    });

    return result;
  }

  private getTransportType(connectionType: ConnectionType) {
    if(isPrivateMtprotoTarget()) {
      return 'websocket';
    }

    let transportType: TransportType;
    if(import.meta.env.VITE_MTPROTO_HTTP_UPLOAD) {
      transportType = connectionType === 'upload' && getEnvironment().IS_SAFARI ? 'https' : 'websocket';
      // const transportType: TransportType = connectionType !== 'client' ? 'https' : 'websocket';
    } else {
      transportType = this.transportType;
    }

    return transportType;
  }

  // * Sums every live networker of this account; the file DCs are where the big bodies sit.
  public getMemoryStats() {
    const total = {
      networkers: 0,
      sentMessages: 0,
      sentMessageBodyBytes: 0,
      pendingMessages: 0,
      pendingAcks: 0,
      sentResendReq: 0,
      lastServerMessages: 0
    };

    this.iterateNetworkers(({networker}) => {
      ++total.networkers;
      const stats = networker.getMemoryStats();
      for(const key in stats) {
        total[key as keyof typeof stats] += stats[key as keyof typeof stats];
      }
    });

    return total;
  }

  private iterateNetworkers(callback: (o: {networker: MTPNetworker, dcId: DcId, connectionType: ConnectionType, transportType: TransportType, index: number, array: MTPNetworker[]}) => void) {
    for(const transportType in this.cachedNetworkers) {
      const connections = this.cachedNetworkers[transportType as TransportType];
      for(const connectionType in connections) {
        const dcs = connections[connectionType as ConnectionType];
        for(const dcId in dcs) {
          const networkers = dcs[dcId as any as DcId];
          networkers.forEach((networker, idx, arr) => {
            callback({
              networker,
              dcId: +dcId as DcId,
              connectionType: connectionType as ConnectionType,
              transportType: transportType as TransportType,
              index: idx,
              array: arr
            });
          });
        }
      }
    }
  }

  private isNetworkerCurrentForDc(dcId: DcId, networker: MTPNetworker) {
    let isCurrent = false;
    this.iterateNetworkers((current) => {
      if(current.dcId === dcId && current.networker === networker) isCurrent = true;
    });
    return isCurrent;
  }

  private async readAccountData(accountNumber: ActiveAccountNumber) {
    return await sessionStorage.getFresh(`account${accountNumber}`) as Record<string, any> || {};
  }

  private async writeAccountData(accountNumber: ActiveAccountNumber, accountData: Record<string, any>) {
    AccountController.fillMissingData(accountData);
    await sessionStorage.set({[`account${accountNumber}`]: accountData} as any);
    if(accountNumber === 1) await AccountController.updateStorageForLegacy(accountData);
    await sessionStorage.flush();
  }

  private async writeAuthKeyData(
    accountNumber: ActiveAccountNumber,
    dcId: DcId,
    authKeyHex?: string,
    serverSaltHex?: string,
    onlyIfUnbound = false
  ) {
    return await AccountController.withAccountWriteLock(accountNumber, async() => {
      const accountData = await this.readAccountData(accountNumber);
      if(onlyIfUnbound && accountData.userId) return false;

      const authKeyName = `dc${dcId}_auth_key`;
      const serverSaltName = `dc${dcId}_server_salt`;
      if(typeof authKeyHex === 'string') {
        accountData[authKeyName] = authKeyHex;
        if(typeof serverSaltHex === 'string') accountData[serverSaltName] = serverSaltHex;
        else delete accountData[serverSaltName];
        if(dcId === App.baseDcId) accountData.auth_key_fingerprint = authKeyHex.slice(0, 8);
      } else {
        delete accountData[authKeyName];
        delete accountData[serverSaltName];
        if(dcId === App.baseDcId) delete accountData.auth_key_fingerprint;
      }
      await this.writeAccountData(accountNumber, accountData);
      return true;
    });
  }

  private async getOrCreatePermanentAuthKey(accountNumber: ActiveAccountNumber, dcId: DcId) {
    const createOrRead = async() => {
      const accountData = await this.readAccountData(accountNumber);
      const authKeyHex = accountData[`dc${dcId}_auth_key`];
      const serverSaltHex = accountData[`dc${dcId}_server_salt`];
      if(typeof authKeyHex === 'string' && authKeyHex.length === 512) {
        return {
          authKey: await this.getAuthKeyFromHex(authKeyHex),
          serverSalt: bytesFromHex(serverSaltHex?.length === 16 ? serverSaltHex : 'AAAAAAAAAAAAAAAA')
        };
      }

      const permanent = await this.authorizer.auth(dcId, true).catch((error: ApiError) => {
        // Signed out, a failed exchange has had its three tries: the server counts each one it
        // admits, so only something the visitor presses starts another.
        if(!this.rootScope.myId && isPrivateMtprotoTarget()) {
          this.log.error('key exchange failed, only a press starts another', dcId, error);
          this.failedKeyExchange = error;
        }
        throw error;
      });
      await this.writeAuthKeyData(
        accountNumber,
        dcId,
        bytesToHex(permanent.authKey.key),
        bytesToHex(permanent.serverSalt)
      );
      return permanent;
    };

    if(typeof navigator === 'undefined' || !navigator.locks) return createOrRead();
    return withAuthKeyRecoveryLock(accountNumber, dcId, createOrRead);
  }

  private invalidateNetworkersForAuthKey(dcId: DcId, rejectedNetworker: MTPNetworker) {
    const matched: MTPNetworker[] = [];
    this.iterateNetworkers(({networker, dcId: networkerDcId}) => {
      if(networkerDcId === dcId && networker.usesSamePermanentAuthKey(rejectedNetworker)) {
        matched.push(networker);
      }
    });

    matched.forEach((networker) => {
      if(networker !== rejectedNetworker) networker.onTransportError(-404);
      this.onNetworkerDrain(networker);
    });
  }

  public async recoverUnknownAuthKey(recoveryId: number, shouldRecover = true) {
    const target = this.authKeyRecoveryTargets?.get(recoveryId);
    this.authKeyRecoveryTargets?.delete(recoveryId);
    if(!target || !shouldRecover) return false;
    const {networker} = target;

    const accountNumber = this.getAccountNumber();
    const dcId = networker.dcId;
    return recoverRejectedAuthKey({
      accountNumber,
      dcId,
      isRejectedAuthKey: (authKeyHex) => networker.usesPermanentAuthKeyHex(authKeyHex),
      isNetworkerCurrent: () => networker.transport === target.transport && this.isNetworkerCurrentForDc(dcId, networker),
      readAccount: () => this.readAccountData(accountNumber),
      writeAccount: async(accountData) => {
        const authKeyHex = accountData[`dc${dcId}_auth_key`];
        return await this.writeAuthKeyData(accountNumber, dcId, authKeyHex, accountData[`dc${dcId}_server_salt`], true);
      },
      exchangeAuthKey: async() => {
        const permanent = await this.authorizer.auth(dcId, true);
        return {
          authKeyHex: bytesToHex(permanent.authKey.key),
          serverSaltHex: bytesToHex(permanent.serverSalt)
        };
      },
      invalidateRejectedKey: () => this.invalidateNetworkersForAuthKey(dcId, networker)
    }).finally(() => {
      this.authKeyRecoveryTargets?.delete(recoveryId);
    });
  }

  private handleIdleNetworkerAuthKeyUnknown(networker: MTPNetworker, transport: MTTransport) {
    if(networker.activeRequests || networker.transport !== transport || !this.isNetworkerCurrentForDc(networker.dcId, networker)) return;

    if(this.rootScope.myId) {
      this.onNetworkerDrain(networker);
      this.logOutLocally().catch((error) => {
        this.log.error('Failed to clear rejected auth session locally', error);
      });
      return;
    }

    const recoveryId = this.nextAuthKeyRecoveryId = (this.nextAuthKeyRecoveryId || 0) + 1;
    (this.authKeyRecoveryTargets ??= new Map()).set(recoveryId, {networker, transport});
    this.recoverUnknownAuthKey(recoveryId).catch((recoveryError) => {
      this.log.error('Failed to recover unknown auth key', recoveryError);
    });
  }

  private chooseServer(dcId: DcId, connectionType: ConnectionType, transportType: TransportType, reuse = connectionType === 'client') {
    return this.dcConfigurator.chooseServer(dcId, connectionType, transportType, reuse, this.rootScope.premium);
  }

  public changeTransportType(transportType: TransportType) {
    if(isPrivateMtprotoTarget() && transportType !== 'websocket') {
      throw new Error('[MT] private MTProto target only permits websocket transport');
    }

    const oldTransportType = this.transportType;
    if(oldTransportType === transportType) {
      return;
    }

    this.log('changing transport from', oldTransportType, 'to', transportType);

    const oldObject = this.cachedNetworkers[oldTransportType];
    const newObject = this.cachedNetworkers[transportType];
    this.cachedNetworkers[transportType] = oldObject;
    this.cachedNetworkers[oldTransportType] = newObject;

    this.transportType = transportType;

    for(const oldGetKey in this.gettingNetworkers) {
      const promise = this.gettingNetworkers[oldGetKey];
      delete this.gettingNetworkers[oldGetKey];

      const newGetKey = oldGetKey.replace(oldTransportType, transportType);
      this.gettingNetworkers[newGetKey] = promise;

      this.log('changed networker getKey from', oldGetKey, 'to', newGetKey)
    }

    this.iterateNetworkers((info) => {
      const transportType = this.getTransportType(info.connectionType);
      const transport = this.chooseServer(info.dcId, info.connectionType, transportType);
      this.changeNetworkerTransport(info.networker, transport);
    });
  }

  public async getBaseDcId() {
    if(this.baseDcId) {
      return this.baseDcId as TrueDcId;
    }

    const accountData = await AccountController.get(this.getAccountNumber());
    const storedDcId = accountData.dcId || accountData.sign_in_dc_id;
    const baseDcId = storedDcId ? assertValidDcId(storedDcId) : undefined;
    if(!this.baseDcId) {
      if(!baseDcId) {
        this.setBaseDcId(App.baseDcId);
      } else {
        this.baseDcId = baseDcId;
      }
    }

    return this.baseDcId as TrueDcId;
  }

  public async setUserAuth(userAuth: UserAuth | UserId, isNewAccount = false, expectedSlotUserId?: PeerId, dispatchBeforeWrite = false) {
    if(typeof(userAuth) === 'string' || typeof(userAuth) === 'number') {
      userAuth = {dcID: 0, date: tsNow(true), id: userAuth.toPeerId(false)};
    }

    // * The auth response may wait on the DC lookup while another tab takes this slot.
    expectedSlotUserId ??= this.rootScope.myId ? this.rootScope.myId.toUserId().toPeerId(false) : undefined;
    if(dispatchBeforeWrite) this.rootScope.dispatchEvent('user_auth', userAuth);

    if(!userAuth.dcID) {
      const baseDcId = await this.getBaseDcId();
      userAuth.dcID = baseDcId;
    } else {
      userAuth.dcID = assertValidDcId(+userAuth.dcID);
    }

    const accountNumber = this.getAccountNumber();
    // * a sign-in is over once the account is recorded: a tab that switches to it right after reads it
    const updatedAccount = await AccountController.update(accountNumber, (accountData) => {
      if(String(accountData.userId) !== String(expectedSlotUserId)) throw createSlotChangedError();

      return {
        date: (userAuth as UserAuth).date,
        userId: (userAuth as UserAuth).id,
        dcId: (userAuth as UserAuth).dcID as TrueDcId,
        sign_in_dc_id: undefined,
        newAccountUserId: isNewAccount ? userAuth.id :
          accountData.newAccountUserId === userAuth.id ? userAuth.id : null
      };
    });

    // * AccountController leaves foreign slots untouched before invoking the update callback.
    if(AccountController.isForeign(updatedAccount) || String(updatedAccount.userId) !== String(userAuth.id)) {
      throw createSlotChangedError();
    }

    if(!dispatchBeforeWrite) this.rootScope.dispatchEvent('user_auth', userAuth);
    this.appAccountManager.saveSessionUser();
  }

  public setBaseDcId(dcId: DcId) {
    dcId = assertValidDcId(dcId);
    const wasDcId = this.baseDcId;
    if(wasDcId && wasDcId === dcId) {
      return;
    }

    if(wasDcId) { // if migrated set ondrain
      this.getNetworker(wasDcId).then((networker) => {
        this.setOnDrainIfNeeded(networker);
      });
    }

    this.baseDcId = dcId;

    // * a slot with a DC is a signed-in account to Web A, which opens it as one: until the sign-in records it
    // * (setUserAuth), the DC is kept apart, for a sign-in that goes on after a reload
    AccountController.update(this.getAccountNumber(), (data) => {
      const dcId = this.baseDcId as TrueDcId;
      if(data.userId) {
        return data.dcId === dcId ? undefined : {dcId};
      }

      return data.sign_in_dc_id === dcId ? undefined : {sign_in_dc_id: dcId};
    });
  }

  public async logOut(migrateAccountFrom?: ActiveAccountNumber) {
    if(this.loggingOut) {
      return;
    }

    this.loggingOut = true;

    const accountNumber = this.getAccountNumber();
    const expectedSlotUserId = this.rootScope.myId ? this.rootScope.myId.toUserId().toPeerId(false) : undefined;
    let held: Awaited<ReturnType<typeof beginChatPageSnapshotShift>>;
    let released = false;
    const release = async() => {
      if(!held || released) return;
      await finishChatPageSnapshotShift(held);
      released = true;
    };
    try {
      if(!(await AccountController.holds(accountNumber, expectedSlotUserId))) throw createSlotChangedError();
      held = await beginChatPageSnapshotShift(accountNumber);
      if(!(await AccountController.holds(accountNumber, expectedSlotUserId))) throw createSlotChangedError();
      const totalAccounts = await AccountController.getTotalAccounts();
      const accountData = await AccountController.get(accountNumber);
      if(String(accountData.userId) !== String(expectedSlotUserId)) throw createSlotChangedError();

      const logoutPromises: Promise<any>[] = [];

      for(let dcId = 1; dcId <= 5; dcId++) {
        const key = `dc${dcId as TrueDcId}_auth_key` as const;
        if(accountData[key]) {
          logoutPromises.push(this.invokeApi('auth.logOut', {}, {dcId, ignoreErrors: true}));
        }
      }

      let clearing: Promise<void>;
      const clear = () => (clearing ??= (async() => {
        try {
          await this.clearAccountLocally(accountNumber, totalAccounts, accountData, expectedSlotUserId, migrateAccountFrom, release);
        } finally {
          await release();
        }
      })());

      setTimeout(() => clear().catch((error) => this.log.error('failed to clear account locally', error)), 1e3);
      return await Promise.all(logoutPromises).catch((error) => {
        error.handled = true;
      }).finally(clear);
    } catch(error) {
      await release();
      this.loggingOut = false;
      throw error;
    }
  }

  private async logOutLocally() {
    if(this.loggingOut) return;


    this.loggingOut = true;
    const accountNumber = this.getAccountNumber();
    const expectedSlotUserId = this.rootScope.myId ? this.rootScope.myId.toUserId().toPeerId(false) : undefined;
    let held: Awaited<ReturnType<typeof beginChatPageSnapshotShift>>;
    let released = false;
    const release = async() => {
      if(!held || released) return;
      await finishChatPageSnapshotShift(held);
      released = true;
    };
    try {
      if(!(await AccountController.holds(accountNumber, expectedSlotUserId))) throw createSlotChangedError();
      held = await beginChatPageSnapshotShift(accountNumber);
      if(!(await AccountController.holds(accountNumber, expectedSlotUserId))) throw createSlotChangedError();
      const [totalAccounts, accountData] = await Promise.all([
        AccountController.getTotalAccounts(),
        AccountController.get(accountNumber)
      ]);
      if(String(accountData.userId) !== String(expectedSlotUserId)) throw createSlotChangedError();
      await this.clearAccountLocally(accountNumber, totalAccounts, accountData, expectedSlotUserId, undefined, release);
    } catch(error) {
      this.loggingOut = false;
      throw error;
    } finally {
      await release();
    }
  }

  private async clearAccountLocally(
    accountNumber: ActiveAccountNumber,
    totalAccounts: number,
    accountData: Awaited<ReturnType<typeof AccountController.get>>,
    expectedSlotUserId: PeerId | undefined,
    migrateAccountFrom?: ActiveAccountNumber,
    beforeClose?: () => Promise<void>
  ) {
    let accountNumberOnlyCredentialCleanup = false;
    if(totalAccounts > 1 && accountData.userId !== undefined) {
      try {
        accountNumberOnlyCredentialCleanup = await AccountController.hasUserIdInOtherAccounts(accountNumber, accountData.userId);
      } catch(error) {
        this.log.error('failed to inspect account slots before credential cleanup', error);
        accountNumberOnlyCredentialCleanup = true;
      }
    }

    // * a write still on its way would bring the data back after it is gone
    await AccountController.whenUpdated(accountNumber);
    let migrationSourceIsOriginal = migrateAccountFrom === undefined;
    const moves = await clearGuestAccountLocalState(accountNumber, {
      expectedSlotUserId,
      migrateAccountFrom,
      beforeClear: async() => {
        if(migrateAccountFrom !== undefined) {
          try {
            migrationSourceIsOriginal = expectedSlotUserId !== undefined &&
              await AccountController.holds(migrateAccountFrom, expectedSlotUserId);
          } catch(error) {
            this.log.error(`failed to verify migration source slot ${migrateAccountFrom} before account cleanup`, error);
            migrationSourceIsOriginal = false;
          }
        }
        try {
          await clearGuestCredentialsForAccount(accountData.userId, accountNumber, accountNumberOnlyCredentialCleanup);
        } catch(error) {
          this.log.error('failed to clear guest credentials during logout', error);
          await clearAllGuestCredentials();
        }
      },
      beforeClose
    });
    this.baseDcId = undefined;
    // * getSlotMoves maps every slot that moved, so this fallback keeps the account in its unchanged slot.
    const migrateTo = migrateAccountFrom === undefined || !migrationSourceIsOriginal ? undefined :
      moves[migrateAccountFrom] ?? migrateAccountFrom;
    const payload = {eventId: createLoggingOutEventId(), accountNumber, migrateTo, ...slotMovesPayload(moves)};
    this.rootScope.dispatchEvent('logging_out', payload);
    broadcastLoggingOut(payload);
  }

  public async clearInvalidatedGuestAccount(
    accountNumber: ActiveAccountNumber,
    userId: PeerId | undefined,
    expectedSlotUserId: PeerId | undefined
  ) {
    if(this.getAccountNumber() !== accountNumber) {
      throw Object.assign(new Error('Guest account context changed before local cleanup'), {type: 'GUEST_ACCOUNT_CONTEXT_CHANGED'});
    }
    const held = await beginChatPageSnapshotShift(accountNumber);
    let released = false;
    const release = async() => {
      if(released) return;
      await finishChatPageSnapshotShift(held);
      released = true;
    };
    let moves: Awaited<ReturnType<typeof clearInvalidatedGuestAccountLocally>>;
    try {
      moves = await clearInvalidatedGuestAccountLocally(accountNumber, userId, expectedSlotUserId, release);
    } finally {
      await release();
    }
    this.baseDcId = undefined;
    const payload = {eventId: createLoggingOutEventId(), accountNumber, ...slotMovesPayload(moves)};
    this.rootScope.dispatchEvent('logging_out', payload);
    broadcastLoggingOut(payload);
  }

  /** With `onlyUnfinished`, clears nothing unless there is such a logout to finish. The tabs reload either way */
  public static async forceLogOutAll(onlyUnfinished?: boolean) {
    const held = await beginChatPageSnapshotShift(1);
    try {
      const cleared = await clearPasscodeStorage(() => [
        sessionStorage.localStorageProxy('clear'),
        AppStoragesManager.clearAllStores(),
        CacheStorageController.deleteAllStorages()
      ], onlyUnfinished);
      // * the guest credentials went with both stores, deleting them again would need the passcode key
      if(cleared) notifyGuestCredentialInvalidation();
    } finally {
      await finishChatPageSnapshotShift(held);
    }

    IDB.closeDatabases();
    const payload = {eventId: createLoggingOutEventId()};
    globalRootScope.dispatchEvent('logging_out', payload);
    broadcastLoggingOut(payload);
  }

  private generateNetworkerGetKey(dcId: DcId, transportType: TransportType, connectionType: ConnectionType) {
    return [dcId, transportType, connectionType].join('-');
  }

  public async getAuthKeyFromHex(authKeyHex: string) {
    return MTAuthKey.fromKey(bytesFromHex(authKeyHex));
  }

  public getNetworker(dcId: DcId, options: InvokeApiOptions = {}): Promise<MTPNetworker> {
    dcId = assertValidDcId(dcId);
    const connectionType: ConnectionType = options.fileDownload ? 'download' : (options.fileUpload ? 'upload' : 'client');
    // const connectionType: ConnectionType = 'client';

    const transportType = this.getTransportType(connectionType);
    if(!this.cachedNetworkers[transportType]) {
      this.cachedNetworkers[transportType] = {
        client: {},
        download: {},
        upload: {}
      };
    }

    const cache = this.cachedNetworkers[transportType][connectionType];
    if(!(dcId in cache)) {
      cache[dcId] = [];
    }

    const networkers = cache[dcId];
    const maxNetworkers = connectionType === 'client' || transportType === 'https' ?
      1 :
      (this.rootScope.premium ? PREMIUM_FILE_NETWORKERS_COUNT : REGULAR_FILE_NETWORKERS_COUNT);
    if(networkers.length) {
      let networker = networkers[0];
      if(maxNetworkers > 1) {
        let onlineRequests = Infinity, onlineNetworker: MTPNetworker;
        let minRequests = Infinity, minNetworker: MTPNetworker;
        for(const networker of networkers) {
          const {activeRequests, isOnline} = networker;
          if(activeRequests < onlineRequests && isOnline) {
            onlineRequests = activeRequests;
            onlineNetworker = networker;
          }

          if(activeRequests < minRequests) {
            minRequests = activeRequests;
            minNetworker = networker;
          }
        }

        if(networkers.length < maxNetworkers && onlineRequests) { // * if all instances are busy and can create a new one
          networker = undefined;
        } else if(onlineNetworker) {
          networker = onlineNetworker;
        } else { // * if all instances are offline
          networker = minNetworker;
        }
      }

      if(networker) {
        return Promise.resolve(secureAuthNetworker(networker));
      }
    }

    let getKey = this.generateNetworkerGetKey(dcId, transportType, connectionType);
    if(this.gettingNetworkers[getKey]) {
      return this.gettingNetworkers[getKey];
    }

    const ak: DcAuthKey = `dc${dcId}_auth_key` as any;
    const ss: DcServerSalt = `dc${dcId}_server_salt` as any;

    if(!ApiManager.fillTimeManagerOffsetPromise) {
      ApiManager.fillTimeManagerOffsetPromise = sessionStorage.get('server_time_offset').then((timeOffset) => {
        if(timeOffset) {
          this.timeManager.timeOffset = timeOffset;
        }
      }, () => {});

      this.timeManager.onTimeOffsetChange = (timeOffset) => {
        sessionStorage.set({
          server_time_offset: timeOffset
        });
      };
    }

    if(!Modes.pfs) {
      this.dropTempAuthKeys();
    }

    let transport = this.chooseServer(dcId, connectionType, transportType);
    return this.gettingNetworkers[getKey] = AccountController
    .get(this.getAccountNumber())
    .then((accountData) => [accountData[ak], accountData[ss]] as const)
    .then(async([authKeyHex, serverSaltHex]) => {
      await ApiManager.fillTimeManagerOffsetPromise;

      let networker: MTPNetworker, error: any;
      let permanent: {authKey?: MTAuthKey, serverSalt?: Uint8Array};
      if(authKeyHex?.length === 512) {
        if(serverSaltHex?.length !== 16) {
          serverSaltHex = 'AAAAAAAAAAAAAAAA';
        }

        permanent = {
          authKey: await this.getAuthKeyFromHex(authKeyHex),
          serverSalt: bytesFromHex(serverSaltHex)
        };
      } else {
        try { // if no saved state
          if(this.failedKeyExchange) throw this.failedKeyExchange;
          permanent = await this.getOrCreatePermanentAuthKey(this.getAccountNumber(), dcId);

          authKeyHex = bytesToHex(permanent.authKey.key);
          serverSaltHex = bytesToHex(permanent.serverSalt);
        } catch(_error) {
          error = _error;
        }
      }

      if(!error) {
        // * with PFS the stored key only binds temporary ones, which do all the talking
        const tempAuthKeys = Modes.pfs ? this.getTempAuthKeys(dcId, connectionType !== 'client', permanent.authKey) : undefined;
        networker = this.networkerFactory.getNetworker({
          dcId,
          permAuthKey: permanent.authKey,
          authKey: tempAuthKeys ? undefined : permanent.authKey,
          serverSalt: tempAuthKeys ? undefined : permanent.serverSalt,
          tempAuthKeys,
          isFileDownload: connectionType === 'download',
          isFileUpload: connectionType === 'upload',
          isCurrentForDc: () => this.isNetworkerCurrentForDc(dcId, networker),
          onAuthKeyUnknown: (_networker, transport) => this.handleIdleNetworkerAuthKeyUnknown(networker, transport)
        });
      }

      // ! cannot get it before this promise because simultaneous changeTransport will change nothing
      const newTransportType = this.getTransportType(connectionType);
      if(newTransportType !== transportType) {
        getKey = this.generateNetworkerGetKey(dcId, newTransportType, connectionType);
        transport.destroy();
        DcConfigurator.removeTransport(this.dcConfigurator.chosenServers, transport);

        if(networker) {
          transport = this.chooseServer(dcId, connectionType, newTransportType);
        }

        this.log('transport has been changed during authorization from', transportType, 'to', newTransportType);
      }

      /* networker.onConnectionStatusChange = (online) => {
        console.log('status:', online);
      }; */

      delete this.gettingNetworkers[getKey];

      if(error) {
        this.log('get networker error', error, (error as Error).stack);
        throw error;
      }

      this.changeNetworkerTransport(networker, transport);
      secureAuthNetworker(networker);
      networkers.unshift(networker);
      this.setOnDrainIfNeeded(networker);
      return networker;
    });
  }

  public getNetworkerVoid(dcId: DcId) {
    return this.getNetworker(dcId).then(noop, noop);
  }

  /**
   * @param media the file connections go to the media cluster of the DC,
   * which knows nothing of the temporary keys of the main one (-404)
   */
  private getTempAuthKeys(dcId: DcId, media: boolean, permAuthKey: MTAuthKey) {
    const connectionType: ConnectionType = media ? 'download' : 'client';
    const key = `${dcId}${media ? '-media' : ''}`;
    return this.tempAuthKeys[key] ??= new TempAuthKeys({
      permAuthKey,
      timeManager: this.timeManager,
      log: this.createLogger(`PFS-${key}`),
      createTransport: () => this.chooseServer(dcId, connectionType, this.getTransportType(connectionType), false),
      authTemp: (transport, expiresIn) => this.authorizer.authTemp(dcId, media, transport, expiresIn),
      createNetworker: (options) => this.networkerFactory.getHelperNetworker({
        ...options,
        dcId,
        serverSalt: options.authKey.serverSalt
      }),
      load: async() => (await AccountController.get(this.getAccountNumber())).temp_auth_keys?.[key],
      store: (stored) => this.storeTempAuthKey(key, stored)
    });
  }

  // * Kept in the account's data next to the permanent keys they are bound to: encrypted with them
  // * under a passcode, and gone with them at log out
  private storeTempAuthKey(key: string, stored: StoredTempAuthKey) {
    AccountController.update(this.getAccountNumber(), (data) => {
      // * nothing is written for an account that is logging out, nor while the accounts move to
      // * other slots after a log out - this one may no longer be in its own
      if(this.loggingOut || AccountController.shifting) {
        return;
      }

      const keys = {...data.temp_auth_keys};
      if(stored) {
        keys[key] = stored;
      } else {
        delete keys[key];
      }

      return {temp_auth_keys: keys};
    }).catch((err) => {
      this.log.error('can\'t keep temporary auth key', err);
    });
  }

  // * with PFS off (?noPfs=1) the kept keys have no use, and are not kept
  private dropTempAuthKeys() {
    if(this.droppedTempAuthKeys) {
      return;
    }

    this.droppedTempAuthKeys = true;
    AccountController.update(this.getAccountNumber(), (data) => {
      return !this.loggingOut && !AccountController.shifting && data.temp_auth_keys ? {temp_auth_keys: undefined} : undefined;
    }).catch(noop);
  }

  private changeNetworkerTransport(networker: MTPNetworker, transport?: MTTransport) {
    const oldTransport = networker.transport;
    if(oldTransport) {
      DcConfigurator.removeTransport(this.dcConfigurator.chosenServers, oldTransport);
    }

    networker.changeTransport(transport);
  }

  private onNetworkerDrain(networker: MTPNetworker) {
    this.log('networker drain', networker.dcId);
    networker.onDrain = undefined;
    this.changeNetworkerTransport(networker);
    networker.destroy();
    this.networkerFactory.removeNetworker(networker);
    DcConfigurator.removeTransport(this.cachedNetworkers, networker);
  }

  public setOnDrainIfNeeded(networker: MTPNetworker) {
    if(!DESTROY_NETWORKERS || networker.onDrain) {
      return;
    }

    const checkPromise: Promise<boolean> = networker.isFileNetworker ?
      Promise.resolve(true) :
      this.getBaseDcId().then((baseDcId) => networker.dcId !== baseDcId);
    checkPromise.then((canRelease) => {
      if(networker.onDrain) {
        return;
      }

      if(canRelease) {
        networker.onDrain = () => this.onNetworkerDrain(networker);
        networker.setDrainTimeout();
      }
    });
  }

  public setUpdatesProcessor(callback: (obj: any) => void) {
    this.networkerFactory.setUpdatesProcessor(callback);
  }

  public getPerformanceRpcTrace() {
    return this.performanceRpcTrace?.getSnapshot() ?? {
      enabled: false,
      recording: false,
      callCount: 0,
      invocations: [],
      calls: []
    };
  }

  public resetPerformanceRpcTrace(recordSpans = true) {
    if(import.meta.env.VITE_PERF_TRACE === '1' || import.meta.env.VITE_PERF_SEARCH_TRACE === '1' || import.meta.env.VITE_PERF_HISTORY_TRACE === '1') {
      this.performanceRpcTrace!.reset(recordSpans);
    }
  }

  public getPerformancePhaseTrace() {
    if(import.meta.env.VITE_PERF_TRACE === '1' || import.meta.env.VITE_PERF_RECONCILE_TRACE === '1') {
      return performancePhaseTrace.getSnapshot();
    }
    return [];
  }

  public resetPerformancePhaseTrace(preserveNames: string[] = []) {
    if(import.meta.env.VITE_PERF_TRACE === '1') performancePhaseTrace.reset(preserveNames);
  }

  public startFirstDialogsDispatchTrace(startedAtEpochMs: number) {
    if(import.meta.env.VITE_PERF_TRACE === '1') {
      this.finishFirstDialogsDispatchTrace = performancePhaseTrace.start(
        'worker.chatlist.startToFirstGetDialogs',
        {startedAtEpochMs}
      );
    }
  }

  public finishFirstDialogsTrace() {
    if(import.meta.env.VITE_PERF_TRACE === '1' && this.finishFirstDialogsDispatchTrace) {
      this.finishFirstDialogsDispatchTrace();
      this.finishFirstDialogsDispatchTrace = undefined;
    }
  }

  public trackPerformanceRpcWait<T, P extends Promise<T>>(method: string, request: P): P {
    // A raw getDialogs invoke may be channel reconciliation, before the first chat-list page request.
    if(import.meta.env.VITE_PERF_TRACE === '1' && method === 'messages.getDialogs') {
      this.finishFirstDialogsTrace();
    }
    const traceHistory = import.meta.env.VITE_PERF_HISTORY_TRACE === '1' && method === 'messages.getHistory';
    return import.meta.env.VITE_PERF_TRACE === '1' && !traceHistory ?
      this.performanceRpcTrace?.trackWait(method, request) ?? request :
      request;
  }

  // For what the visitor presses. The page sends requests by itself too, sign-in ones among them
  // (a returning or automatic guest), and none of those may start a failed key exchange again
  public allowKeyExchange() {
    this.failedKeyExchange = undefined;
  }

  public invokeApi<T extends keyof MethodDeclMap>(method: T, params: MethodDeclMap[T]['req'] = {}, options: InvokeApiOptions = {}): CancellablePromise<MethodDeclMap[T]['res']> {
    const methodName = String(method);
    const traceHistory = import.meta.env.VITE_PERF_HISTORY_TRACE === '1' && methodName === 'messages.getHistory';
    if(import.meta.env.VITE_PERF_TRACE === '1' || traceHistory) this.performanceRpcTrace?.recordCall(methodName);
    const traceSearch = import.meta.env.VITE_PERF_SEARCH_TRACE === '1' && methodName === 'messages.searchGlobal';
    if(!getAuthMethod(methodName, params)) {
      const request = this.invokeApiInternal(method, params, options);
      return traceHistory ? trackHistoryPerformanceRpc(this.performanceRpcTrace, request, params) :
        traceSearch ? this.performanceRpcTrace?.trackWait(methodName, request) ?? request : request;
    }

    const redactor = this.authLogRedactor ??= new AuthLogRedactor(this.log);
    redactor.begin();
    try {
      const requestOptions = methodName === 'invokeWithReCaptcha' || AUTH_METHODS_WITH_RAW_ERRORS.has(methodName) ?
        {...options, rawError: true} :
        options;
      const request = this.invokeApiInternal(method, params, requestOptions);
      request.then(() => redactor.end(), () => redactor.end());
      return traceHistory ? trackHistoryPerformanceRpc(this.performanceRpcTrace, request, params) : request;
    } catch(error) {
      redactor.end();
      throw error;
    }
  }

  private invokeApiInternal<T extends keyof MethodDeclMap>(method: T, params: MethodDeclMap[T]['req'], apiOptions: InvokeApiOptions): CancellablePromise<MethodDeclMap[T]['res']> {
    // /////this.log('Invoke api', method, params, options);

    const authKeyRecovery = apiOptions.authKeyRecovery;
    const options = {...apiOptions};
    delete options.authKeyRecovery;

    /* if(!this.lol) {
      networkerFactory.updatesProcessor({_: 'new_session_created'}, true);
      this.lol = true;
    } */

    const deferred = deferredPromise<MethodDeclMap[T]['res']>();

    let {afterMessageId, prepareTempMessageId} = options;
    if(prepareTempMessageId) {
      deferred.then(() => {
        delete this.afterMessageTempIds[prepareTempMessageId];
      });
    }

    if(MOUNT_CLASS_TO) {
      const startTime = Date.now();
      const interval = ctx.setInterval(() => {
        if(!cachedNetworker || !cachedNetworker.isStopped()) {
          this.log.error('Request is still processing:', method, params, options, 'time:', (Date.now() - startTime) / 1000);
        }
        // this.cachedUploadNetworkers[2].requestMessageStatus();
      }, 5e3);

      deferred.catch(noop).finally(() => {
        clearInterval(interval);
      });
    }

    const rejectPromise = async(error: ApiError) => {
      if(!error) {
        error = makeError('ERROR_EMPTY');
      } else if(!isObject(error)) {
        error = makeError(undefined, error);
      }

      if((error.code === 401 && error.type === 'SESSION_REVOKED') ||
        (error.code === 406 && error.type === 'AUTH_KEY_DUPLICATED')) {
        this.logOut();
      }

      if(options.ignoreErrors) {
        throw error;
      }

      if(error.code === 406) {
        error.handled = true;
      }

      if(!options.noErrorBox) {
        // error.stack = stack || (error.originalError && error.originalError.stack) || error.stack || (new Error()).stack;
        setTimeout(() => {
          if(!error.handled) {
            if(error.code === 401) {
              this.logOut();
            } else {
              // ErrorService.show({error: error}); // WARNING
            }

            error.handled = true;
          }
        }, 100);
      }

      throw error;
    };

    let dcId: DcId;

    let cachedNetworker: MTPNetworker;
    // const stack = (new Error()).stack || 'empty stack';
    const performRequest = (): Promise<any> => {
      if(afterMessageId) {
        const after = this.afterMessageTempIds[afterMessageId];
        if(after) {
          options.afterMessageId = after.messageId;
        }
      }

      const requestTransport = cachedNetworker.transport;
      const promise = cachedNetworker.wrapApiCall(method, params, options);

      if(prepareTempMessageId) {
        this.afterMessageTempIds[prepareTempMessageId] = {
          messageId: (options as MTMessage).messageId,
          promise: deferred
        };
      }

      return promise.catch((error: ApiError) => {
        let authKeyRecoveryPromise: Promise<unknown> | undefined;
        if(error?.code === -404 && error.type === 'AUTH_KEY_UNKNOWN' && cachedNetworker &&
          cachedNetworker.transport === requestTransport && this.isNetworkerCurrentForDc(cachedNetworker.dcId, cachedNetworker)) {
          if(authKeyRecovery || !this.rootScope.myId) {
            const recoveryId = this.nextAuthKeyRecoveryId = (this.nextAuthKeyRecoveryId || 0) + 1;
            (this.authKeyRecoveryTargets ??= new Map()).set(recoveryId, {networker: cachedNetworker, transport: requestTransport});

            if(authKeyRecovery) {
              error = {...error, authKeyRecoveryId: recoveryId};
            } else {
              authKeyRecoveryPromise = this.recoverUnknownAuthKey(recoveryId).catch((recoveryError) => {
                this.log.error('Failed to recover unknown auth key', recoveryError);
              });
            }
          }

          if(this.rootScope.myId) this.logOut();
        }

        // if(!options.ignoreErrors) {
        if(error.type !== 'FILE_REFERENCE_EXPIRED' && error.type !== 'FILE_REFERENCE_INVALID'/*  && error.type !== 'MSG_WAIT_FAILED' */) {
          this.log.error('Error', error.code, error.type, this.baseDcId, dcId, method, params);
        }

        if(error.code === 401 && this.baseDcId === dcId) {
          if(error.type !== 'SESSION_PASSWORD_NEEDED') {
            AccountController.update(this.getAccountNumber(), {
              dcId: undefined
            });
          }
          throw error;
        } else if(error.code === 401 && this.baseDcId && dcId !== this.baseDcId) {
          if(this.cachedExportPromise[dcId] === undefined) {
            const promise = new Promise((exportResolve, exportReject) => {
              this.invokeApi('auth.exportAuthorization', {dc_id: dcId}, {noErrorBox: true}).then((exportedAuth) => {
                this.invokeApi('auth.importAuthorization', {
                  id: exportedAuth.id,
                  bytes: exportedAuth.bytes
                }, {dcId, noErrorBox: true}).then(exportResolve, exportReject);
              }, exportReject);
            });

            this.cachedExportPromise[dcId] = promise;
          }

          return this.cachedExportPromise[dcId].then(() => performRequest());
        } else if(error.code === 303) {
          const match = error.type?.match(/^(PHONE_MIGRATE_|NETWORK_MIGRATE_|USER_MIGRATE_|STATS_MIGRATE_)(\d+)/);
          if(!match) {
            throw error;
          }
          const newDcId = assertValidDcId(+match[2]);
          if(newDcId !== dcId) {
            if(options.dcId) {
              options.dcId = newDcId;
            } else {
              this.setBaseDcId(newDcId);
            }

            return this.invokeApi(method, params, {...options, authKeyRecovery});
          }
        } else if(error.code === 400 && error.type.indexOf('FILE_MIGRATE') === 0) {
          const match = error.type.match(/^(FILE_MIGRATE_)(\d+)/);
          if(!match) {
            throw error;
          }
          const newDcId = assertValidDcId(+match[2]);
          if(newDcId !== dcId) {
            options.dcId = newDcId;
            return this.invokeApi(method, params, {...options, authKeyRecovery});
          } else {
            throw error;
          }
        } else if(error.code === 400 && error.type === 'CONNECTION_NOT_INITED') {
          this.networkerFactory.unsetConnectionInited();
          return performRequest();
        } else if(!options.rawError && error.code === 420 && !error.type.includes('SLOWMODE_WAIT') && error.type !== 'FROZEN_METHOD_INVALID') {
          const match = error.type.match(/^FLOOD_WAIT_(\d+)/) || error.type.match(/_(\d+)_?/);
          let waitTime: number;
          if(match) {
            waitTime = +match[1];
          }

          if(error.type.includes('FLOOD_PREMIUM_WAIT')) {
            Promise.all([
              this.getAppConfig(),
              this.appStateManager.getState()
            ]).then(([appConfig, state]) => {
              const timestamp = tsNow(true);
              const shouldShowToast = (timestamp - (state.shownUploadSpeedTimestamp || 0)) >= appConfig.upload_premium_speedup_notify_period;
              if(!shouldShowToast) {
                return;
              }

              this.appStateManager.pushToState('shownUploadSpeedTimestamp', timestamp);
              this.rootScope.dispatchEvent('file_speed_limited', {
                increaseTimes: (options.fileUpload ? appConfig.upload_premium_speedup_upload : appConfig.upload_premium_speedup_download) || 10,
                isUpload: !!options.fileUpload
              });
            });
          }

          waitTime ||= 1;

          if(waitTime > (options.floodMaxTimeout ?? 60) && !options.prepareTempMessageId) {
            throw error;
          }

          return pause(waitTime/* (waitTime + 5) */ * 1000).then(() => performRequest());
        } else if(!options.rawError && ['MSG_WAIT_FAILED', 'MSG_WAIT_TIMEOUT'].includes(error.type)) {
          const after = this.afterMessageTempIds[afterMessageId];

          afterMessageId = undefined;
          delete options.afterMessageId;

          if(after) return after.promise.then(() => performRequest());
          else return performRequest();
        } else if(!options.rawError && error.code === 500) {
          const now = Date.now();
          if(options.stopTime) {
            if(now >= options.stopTime) {
              throw error;
            }
          }

          options.waitTime = options.waitTime ? Math.min(60, options.waitTime * 1.5) : 1;
          return pause(options.waitTime * 1000).then(() => performRequest());
        } else if(!options.rawError && (error.type === 'UNKNOWN' || error.type === 'MTPROTO_CLUSTER_INVALID')) { // cluster invalid - request from regular user to premium endpoint
          return pause(1000).then(() => performRequest());
        } else {
          if(RepayRequestHandler.canHandleError(error))
            error = RepayRequestHandler.attachInvokeArgsToError(error, [method, params, options]);

          if(authKeyRecoveryPromise) {
            return authKeyRecoveryPromise.then(() => {
              throw error;
            });
          }

          throw error;
        }
      });
    }

    let p: Promise<MTPNetworker>;
    if(dcId = (options.dcId || this.baseDcId)) {
      p = this.getNetworker(dcId, options);
    } else {
      p = this.getBaseDcId().then((baseDcId) => this.getNetworker(dcId = baseDcId, options));
    }

    p.then((networker) => {
      cachedNetworker = networker;
      const promise = performRequest();
      cachedNetworker.attachPromise(deferred, options as MTMessage);
      return promise;
    })
    .then(deferred.resolve.bind(deferred))
    .catch(rejectPromise)
    .catch(deferred.reject.bind(deferred));

    return deferred;
  }
}
