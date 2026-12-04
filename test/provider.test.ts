/**
 * Copyright 2026 Wingify Software Pvt. Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *    http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {
  ErrorCode,
  EvaluationContext,
  Logger,
  ProviderEvents,
  StandardResolutionReasons,
} from '@openfeature/web-sdk';
import { WingifyProvider } from '../src';
import { WingifyClient, WingifyFlag, WingifyProviderOptions } from '../src/types';

function silentLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

const FLAG_METADATA = { sessionId: 1700000000, uuid: 'user-uuid-1' };

function flag(enabled: boolean, variables: Array<Record<string, unknown>> = []): WingifyFlag {
  return {
    isEnabled: () => enabled,
    getVariables: () => variables,
    exposeResult: jest.fn(async () => true),
    getSessionId: () => FLAG_METADATA.sessionId,
    getUUID: () => FLAG_METADATA.uuid,
  };
}

function resolveFlag(featureKey: string): WingifyFlag {
  if (featureKey === 'on-flag') {
    return flag(true);
  }
  if (featureKey === 'off-flag') {
    return flag(false);
  }
  if (featureKey === 'vars-flag') {
    return flag(true, [
      { id: 1, key: 'buttonColor', type: 'string', value: 'red' },
      { id: 2, key: 'buttonSize', type: 'integer', value: 16 },
      { id: 3, key: 'enabled', type: 'boolean', value: true },
      { id: 4, key: 'theme', type: 'json', value: { dark: true } },
    ]);
  }
  if (featureKey === 'plan-flag') {
    return flag(true);
  }
  return flag(false);
}

function createClient(): WingifyClient & {
  fetchFlags: jest.Mock;
  trackEvent: jest.Mock;
  updateSettings: jest.Mock;
} {
  const fetchFlags = jest.fn(async (featureKeys: string[] | null | undefined) => {
    const keys = featureKeys ?? [];
    const result: Record<string, WingifyFlag> = {};
    for (const key of keys) {
      result[key] = resolveFlag(key);
    }
    return result;
  });
  const trackEvent = jest.fn(async () => ({ ok: true }));
  const updateSettings = jest.fn(async () => undefined);

  return {
    fetchFlags,
    trackEvent,
    updateSettings,
    settings: {
      getFeatures: () => [{ getKey: () => 'on-flag' }, { key: 'off-flag' }, { key: 'vars-flag' }, { key: 'plan-flag' }],
    },
  };
}

describe('WingifyProvider', () => {
  const logger = silentLogger();
  const user: EvaluationContext = { targetingKey: 'user-1', customVariables: { plan: 'gold' } };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('throws when constructed without a Wingify client', () => {
    expect(() => new WingifyProvider(undefined as unknown as WingifyClient)).toThrow(
      'WingifyProvider requires an initialized Wingify client with fetchFlags',
    );
  });

  test('throws when constructed without fetchFlags', () => {
    expect(() => new WingifyProvider({} as WingifyClient)).toThrow(
      'WingifyProvider requires an initialized Wingify client with fetchFlags',
    );
  });

  test('throws when options is null or not an object', () => {
    const client = createClient();
    expect(() => new WingifyProvider(client, null as unknown as WingifyProviderOptions)).toThrow(
      'WingifyProvider options must be an object',
    );
    expect(() => new WingifyProvider(client, 'bad' as unknown as WingifyProviderOptions)).toThrow(
      'WingifyProvider options must be an object',
    );
  });

  test('throws when featureKeys is not an array', () => {
    const client = createClient();
    expect(() => new WingifyProvider(client, { featureKeys: 'on-flag' as unknown as string[] })).toThrow(
      'WingifyProvider options.featureKeys must be an array of non-empty strings',
    );
    expect(() => new WingifyProvider(client, { featureKeys: null as unknown as string[] })).toThrow(
      'WingifyProvider options.featureKeys must be an array of non-empty strings',
    );
  });

  test('resolves feature on/off after initialize via fetchFlags', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client);
    await provider.initialize(user);

    expect(provider.resolveBooleanEvaluation('on-flag', false, user, logger)).toEqual({
      value: true,
      reason: StandardResolutionReasons.TARGETING_MATCH,
      flagMetadata: FLAG_METADATA,
    });
    expect(provider.resolveBooleanEvaluation('off-flag', true, user, logger)).toEqual({
      value: false,
      reason: StandardResolutionReasons.DISABLED,
      flagMetadata: FLAG_METADATA,
    });
    expect(client.fetchFlags).toHaveBeenCalledWith(['on-flag', 'off-flag', 'vars-flag', 'plan-flag'], {
      id: 'user-1',
      customVariables: { plan: 'gold' },
    });
  });

  test('calls exposeResult on flag read (deferred visitor exposure)', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client);
    await provider.initialize(user);

    // initialize must not expose — only evaluate.
    const flagsAtLoad = (await client.fetchFlags.mock.results[0].value) as Record<string, WingifyFlag>;
    expect(flagsAtLoad['on-flag'].exposeResult).not.toHaveBeenCalled();

    provider.resolveBooleanEvaluation('on-flag', false, user, logger);
    expect(flagsAtLoad['on-flag'].exposeResult).toHaveBeenCalledTimes(1);

    provider.resolveBooleanEvaluation('on-flag', false, user, logger);
    expect(flagsAtLoad['on-flag'].exposeResult).toHaveBeenCalledTimes(2);
  });

  test('resolves typed variables from a dotted feature.variable flag key', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client);
    await provider.initialize(user);

    expect(provider.resolveStringEvaluation('vars-flag.buttonColor', 'blue', user, logger)).toEqual({
      value: 'red',
      reason: StandardResolutionReasons.TARGETING_MATCH,
      flagMetadata: FLAG_METADATA,
    });

    expect(provider.resolveNumberEvaluation('vars-flag.buttonSize', 0, user, logger)).toEqual({
      value: 16,
      reason: StandardResolutionReasons.TARGETING_MATCH,
      flagMetadata: FLAG_METADATA,
    });

    expect(provider.resolveBooleanEvaluation('vars-flag.enabled', false, user, logger)).toEqual({
      value: true,
      reason: StandardResolutionReasons.TARGETING_MATCH,
      flagMetadata: FLAG_METADATA,
    });

    expect(provider.resolveObjectEvaluation('vars-flag.theme', {}, user, logger)).toEqual({
      value: { dark: true },
      reason: StandardResolutionReasons.TARGETING_MATCH,
      flagMetadata: FLAG_METADATA,
    });
  });

  test('returns every variable when object evaluation has no variable in the flag key', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client);
    await provider.initialize(user);

    expect(provider.resolveObjectEvaluation('vars-flag', [], user, logger)).toEqual({
      value: [
        { id: 1, key: 'buttonColor', type: 'string', value: 'red' },
        { id: 2, key: 'buttonSize', type: 'integer', value: 16 },
        { id: 3, key: 'enabled', type: 'boolean', value: true },
        { id: 4, key: 'theme', type: 'json', value: { dark: true } },
      ],
      reason: StandardResolutionReasons.TARGETING_MATCH,
      flagMetadata: FLAG_METADATA,
    });
  });

  test('includes flagMetadata when a variable is missing but the flag was loaded', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client);
    await provider.initialize(user);

    expect(provider.resolveStringEvaluation('vars-flag.missing', 'fallback', user, logger)).toEqual({
      value: 'fallback',
      reason: StandardResolutionReasons.DEFAULT,
      flagMetadata: FLAG_METADATA,
    });
    expect(logger.error).toHaveBeenCalledWith('Feature not found for the key:missing');
  });

  test('logs PARSE_ERROR when string or number is read without a variable in the flag key', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client);
    await provider.initialize(user);

    expect(provider.resolveStringEvaluation('vars-flag', 'fallback', user, logger)).toEqual({
      value: 'fallback',
      reason: StandardResolutionReasons.DEFAULT,
    });
    expect(logger.error).toHaveBeenCalledWith(
      'Flag key "vars-flag" must be "feature.variable" to read a string value. Returning the default value.',
    );

    expect(provider.resolveNumberEvaluation('vars-flag', 0, user, logger)).toEqual({
      value: 0,
      reason: StandardResolutionReasons.DEFAULT,
    });
    expect(logger.error).toHaveBeenCalledWith(
      'Flag key "vars-flag" must be "feature.variable" to read a number value. Returning the default value.',
    );
  });

  test('logs TYPE_MISMATCH when a variable exists but is read with the wrong type', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client);
    await provider.initialize(user);

    // string variable read as number — still DEFAULT, but logs TYPE_MISMATCH
    expect(provider.resolveNumberEvaluation('vars-flag.buttonColor', 0, user, logger)).toEqual({
      value: 0,
      reason: StandardResolutionReasons.DEFAULT,
      flagMetadata: FLAG_METADATA,
    });
    expect(logger.error).toHaveBeenCalledWith(
      'TYPE_MISMATCH: Variable "buttonColor" is not a valid number value. Returning the default value.',
    );

    expect(provider.resolveStringEvaluation('vars-flag.buttonSize', 'fallback', user, logger)).toEqual({
      value: 'fallback',
      reason: StandardResolutionReasons.DEFAULT,
      flagMetadata: FLAG_METADATA,
    });
    expect(logger.error).toHaveBeenCalledWith(
      'TYPE_MISMATCH: Variable "buttonSize" is not a valid string value. Returning the default value.',
    );

    expect(provider.resolveBooleanEvaluation('vars-flag.buttonColor', false, user, logger)).toEqual({
      value: false,
      reason: StandardResolutionReasons.DEFAULT,
      flagMetadata: FLAG_METADATA,
    });
    expect(logger.error).toHaveBeenCalledWith(
      'TYPE_MISMATCH: Variable "buttonColor" is not a valid boolean value. Returning the default value.',
    );

    expect(provider.resolveObjectEvaluation('vars-flag.enabled', {}, user, logger)).toEqual({
      value: {},
      reason: StandardResolutionReasons.DEFAULT,
      flagMetadata: FLAG_METADATA,
    });
    expect(logger.error).toHaveBeenCalledWith(
      'TYPE_MISMATCH: Variable "enabled" is not a valid object value. Returning the default value.',
    );
  });

  test('logs when a boolean variable key is missing on a loaded flag', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client);
    await provider.initialize(user);

    expect(provider.resolveBooleanEvaluation('vars-flag.hinew', false, user, logger)).toEqual({
      value: false,
      reason: StandardResolutionReasons.DEFAULT,
      flagMetadata: FLAG_METADATA,
    });
    expect(logger.error).toHaveBeenCalledWith('Feature not found for the key:hinew');
  });

  test('variable reads do not change later on/off or all-variables results', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client);
    await provider.initialize(user);

    expect(provider.resolveBooleanEvaluation('on-flag', false, user, logger).value).toBe(true);

    expect(provider.resolveStringEvaluation('vars-flag.buttonColor', 'fallback', user, logger)).toEqual({
      value: 'red',
      reason: StandardResolutionReasons.TARGETING_MATCH,
      flagMetadata: FLAG_METADATA,
    });

    // Leftover context.key must not turn on/off into a variable lookup.
    expect(
      provider.resolveBooleanEvaluation('on-flag', false, { ...user, key: 'buttonColor' }, logger),
    ).toEqual({
      value: true,
      reason: StandardResolutionReasons.TARGETING_MATCH,
      flagMetadata: FLAG_METADATA,
    });
    expect(provider.resolveObjectEvaluation('vars-flag', [], { ...user, key: 'buttonColor' }, logger).value).toEqual([
      { id: 1, key: 'buttonColor', type: 'string', value: 'red' },
      { id: 2, key: 'buttonSize', type: 'integer', value: 16 },
      { id: 3, key: 'enabled', type: 'boolean', value: true },
      { id: 4, key: 'theme', type: 'json', value: { dark: true } },
    ]);
  });

  test('omits flagMetadata when the Wingify flag has no session/uuid helpers', async () => {
    const client = createClient();
    client.fetchFlags.mockImplementation(async (featureKeys: string[]) => {
      const result: Record<string, WingifyFlag> = {};
      for (const featureKey of featureKeys) {
        result[featureKey] = {
          isEnabled: () => true,
          getVariables: () => [],
          exposeResult: jest.fn(async () => true),
        };
      }
      return result;
    });
    const provider = new WingifyProvider(client, { featureKeys: ['on-flag'] });
    await provider.initialize(user);

    expect(provider.resolveBooleanEvaluation('on-flag', false, user, logger)).toEqual({
      value: true,
      reason: StandardResolutionReasons.TARGETING_MATCH,
    });
  });

  test('missing allowed flag stays DEFAULT and does not call fetchFlags', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client);
    await provider.initialize(user);

    const fetchCountAfterInit = client.fetchFlags.mock.calls.length;

    expect(provider.resolveBooleanEvaluation('late-flag', true, user, logger)).toEqual({
      value: true,
      reason: StandardResolutionReasons.DEFAULT,
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(provider.resolveBooleanEvaluation('late-flag', true, user, logger)).toEqual({
      value: true,
      reason: StandardResolutionReasons.DEFAULT,
    });
    expect(client.fetchFlags).toHaveBeenCalledTimes(fetchCountAfterInit);
    expect(logger.error).toHaveBeenCalledWith('Feature not found for the key:late-flag');
  });

  test('does not send a leftover context key field to the SDK', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client);
    await provider.initialize({
      targetingKey: 'user-1',
      key: 'buttonColor',
      customVariables: { plan: 'gold' },
    });

    expect(client.fetchFlags.mock.calls[0][1]).toEqual({
      id: 'user-1',
      customVariables: { plan: 'gold' },
    });
  });

  test('passes hasConsented and other SDK fields through as-is', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client);
    await provider.initialize({
      targetingKey: 'user-1',
      hasConsented: false,
      sessionId: 123,
      customAttributes: { country: 'IN' },
    });

    expect(client.fetchFlags.mock.calls[0][1]).toEqual({
      id: 'user-1',
      hasConsented: false,
      sessionId: 123,
      customAttributes: { country: 'IN' },
    });
  });

  test('does not auto-pack leftover fields into customVariables', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client);
    await provider.initialize({ targetingKey: 'user-1', plan: 'gold' });

    expect(client.fetchFlags.mock.calls[0][1]).toEqual({
      id: 'user-1',
      plan: 'gold',
    });
  });

  test('loads only configured featureKeys', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client, { featureKeys: ['on-flag'] });
    await provider.initialize(user);

    expect(client.fetchFlags.mock.calls.map((call) => call[0])).toEqual([['on-flag']]);
    expect(provider.resolveBooleanEvaluation('off-flag', true, user, logger)).toEqual({
      value: true,
      reason: StandardResolutionReasons.DEFAULT,
    });
    expect(client.fetchFlags.mock.calls.map((call) => call[0])).toEqual([['on-flag']]);
  });

  test('featureKeys missing from settings returns DEFAULT not DISABLED', async () => {
    const client = createClient();
    // SDK still returns a disabled Flag stub for unknown keys (same as Wingify fetchFlags).
    client.fetchFlags.mockImplementation(async (featureKeys: string[]) => {
      const result: Record<string, WingifyFlag> = {};
      for (const featureKey of featureKeys) {
        result[featureKey] = resolveFlag(featureKey);
      }
      return result;
    });

    const provider = new WingifyProvider(client, {
      featureKeys: ['off-flag', 'missing_or_deleted_flag'],
    });
    await provider.initialize(user);

    // Real off flag that exists in settings stays DISABLED.
    expect(provider.resolveBooleanEvaluation('off-flag', true, user, logger)).toEqual({
      value: false,
      reason: StandardResolutionReasons.DISABLED,
      flagMetadata: FLAG_METADATA,
    });

    // Missing key must not be treated as a disabled flag.
    expect(provider.resolveBooleanEvaluation('missing_or_deleted_flag', true, user, logger)).toEqual({
      value: true,
      reason: StandardResolutionReasons.DEFAULT,
    });
    expect(logger.error).toHaveBeenCalledWith('Feature not found for the key:missing_or_deleted_flag');
  });

  test('loads no features when featureKeys is an empty list', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client, { featureKeys: [] });
    await provider.initialize(user);

    expect(client.fetchFlags).not.toHaveBeenCalled();
    expect(provider.resolveBooleanEvaluation('on-flag', false, user, logger)).toEqual({
      value: false,
      reason: StandardResolutionReasons.DEFAULT,
    });
    expect(logger.error).toHaveBeenCalledWith('Feature not found for the key:on-flag');
  });

  test('logs FEATURE_NOT_FOUND for a wrong flag key outside the allowlist', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client, { featureKeys: ['on-flag'] });
    await provider.initialize(user);

    expect(provider.resolveBooleanEvaluation('sdf', false, user, logger)).toEqual({
      value: false,
      reason: StandardResolutionReasons.DEFAULT,
    });
    expect(logger.error).toHaveBeenCalledWith('Feature not found for the key:sdf');
  });

  test('returns the default when targetingKey is missing', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client);
    await provider.initialize({});

    expect(client.fetchFlags).not.toHaveBeenCalled();
    const errorMessage =
      'TARGETING_KEY_MISSING: No user id on context for flag "on-flag" (expected targetingKey, id, or user.id). Returning the default value.';
    expect(provider.resolveBooleanEvaluation('on-flag', false, {}, logger)).toEqual({
      value: false,
      reason: StandardResolutionReasons.ERROR,
      errorCode: ErrorCode.TARGETING_KEY_MISSING,
      errorMessage,
    });
    expect(logger.error).toHaveBeenCalledWith(errorMessage);
    expect(logger.error).not.toHaveBeenCalledWith('Feature not found for the key:on-flag');
  });

  test('forwards track to trackEvent with context then properties', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client);
    await provider.initialize(user);

    provider.track('purchase', user, { value: 9.99, currency: 'USD' });

    expect(client.trackEvent).toHaveBeenCalledWith(
      'purchase',
      { id: 'user-1', customVariables: { plan: 'gold' } },
      { value: 9.99, currency: 'USD' },
    );
  });

  test('reloads flags when targeting context changes', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client, { featureKeys: ['plan-flag'] });
    await provider.initialize(user);
    await provider.onContextChange(user, {
      targetingKey: 'user-2',
      customVariables: { plan: 'silver' },
    });

    expect(client.fetchFlags).toHaveBeenLastCalledWith(['plan-flag'], {
      id: 'user-2',
      customVariables: { plan: 'silver' },
    });
  });

  test('does not emit configuration changed on targeting context reload', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client, { featureKeys: ['plan-flag'] });
    await provider.initialize(user);

    const onConfigChanged = jest.fn();
    provider.events.addHandler(ProviderEvents.ConfigurationChanged, onConfigChanged);

    await provider.onContextChange(user, {
      targetingKey: 'user-2',
      customVariables: { plan: 'silver' },
    });

    expect(onConfigChanged).not.toHaveBeenCalled();
    expect(client.fetchFlags).toHaveBeenLastCalledWith(['plan-flag'], {
      id: 'user-2',
      customVariables: { plan: 'silver' },
    });
  });

  test('clears cache without configuration changed when context loses its user id', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client, { featureKeys: ['on-flag'] });
    await provider.initialize(user);

    expect(provider.resolveBooleanEvaluation('on-flag', false, user, logger).value).toBe(true);

    const onConfigChanged = jest.fn();
    provider.events.addHandler(ProviderEvents.ConfigurationChanged, onConfigChanged);

    await provider.onContextChange(user, {});

    expect(onConfigChanged).not.toHaveBeenCalled();
    expect(provider.resolveBooleanEvaluation('on-flag', false, {}, logger)).toEqual({
      value: false,
      reason: StandardResolutionReasons.ERROR,
      errorCode: ErrorCode.TARGETING_KEY_MISSING,
      errorMessage:
        'TARGETING_KEY_MISSING: No user id on context for flag "on-flag" (expected targetingKey, id, or user.id). Returning the default value.',
    });
    // No extra fetch after the empty-id wipe.
    expect(client.fetchFlags).toHaveBeenCalledTimes(1);
  });

  test('throws when initialize runs with invalid Wingify settings', async () => {
    const client = createClient();
    client.isSettingsValid = false;
    const provider = new WingifyProvider(client, { featureKeys: ['on-flag'] });

    await expect(provider.initialize(user)).rejects.toThrow(
      'WingifyProvider cannot initialize: Wingify client settings are invalid (check sdkKey / accountId)',
    );
    expect(client.fetchFlags).not.toHaveBeenCalled();
  });

  test('uses id when targetingKey is an empty string', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client, { featureKeys: ['on-flag'] });
    await provider.initialize({ targetingKey: '', id: 'user-1' });

    expect(client.fetchFlags).toHaveBeenCalledWith(['on-flag'], { id: 'user-1' });
    expect(provider.resolveBooleanEvaluation('on-flag', false, { targetingKey: '', id: 'user-1' }, logger)).toEqual({
      value: true,
      reason: StandardResolutionReasons.TARGETING_MATCH,
      flagMetadata: FLAG_METADATA,
    });
  });

  test('get during in-flight setContext still exposes once after load', async () => {
    let releaseUser2: (value: Record<string, WingifyFlag>) => void = () => undefined;
    const user2Load = new Promise<Record<string, WingifyFlag>>((resolve) => {
      releaseUser2 = resolve;
    });
    let user2Started = false;

    const client = createClient();
    client.fetchFlags.mockImplementation(async (featureKeys: string[], sdkContext: { id?: string }) => {
      if (sdkContext.id === 'user-2') {
        user2Started = true;
        return user2Load;
      }

      const result: Record<string, WingifyFlag> = {};
      for (const featureKey of featureKeys) {
        result[featureKey] = flag(true);
      }
      return result;
    });

    const provider = new WingifyProvider(client, { featureKeys: ['on-flag'] });
    await provider.initialize(user);

    const user2: EvaluationContext = { targetingKey: 'user-2' };
    const changePromise = provider.onContextChange(user, user2);
    for (let i = 0; i < 20 && !user2Started; i += 1) {
      await Promise.resolve();
    }
    expect(user2Started).toBe(true);

    // Sync get while user-2 flags are still loading — DEFAULT, but remember for expose.
    expect(provider.resolveBooleanEvaluation('on-flag', false, user2, logger)).toEqual({
      value: false,
      reason: StandardResolutionReasons.DEFAULT,
    });

    const user2Flag = flag(true);
    releaseUser2({ 'on-flag': user2Flag });
    await changePromise;
    await Promise.resolve();
    await Promise.resolve();

    expect(user2Flag.exposeResult).toHaveBeenCalledTimes(1);
    // No second get — impression still came from the deferred flush.
    expect(provider.resolveBooleanEvaluation('on-flag', false, user2, logger)).toEqual({
      value: true,
      reason: StandardResolutionReasons.TARGETING_MATCH,
      flagMetadata: FLAG_METADATA,
    });
    expect(user2Flag.exposeResult).toHaveBeenCalledTimes(2);
  });

  test('stale in-flight reload does not overwrite a newer user cache', async () => {
    let releaseUser1: (value: Record<string, WingifyFlag>) => void = () => undefined;
    const user1Load = new Promise<Record<string, WingifyFlag>>((resolve) => {
      releaseUser1 = resolve;
    });
    let user1Started = false;

    const client = createClient();
    client.fetchFlags.mockImplementation(async (featureKeys: string[], sdkContext: { id?: string }) => {
      if (sdkContext.id === 'user-1' && featureKeys.includes('on-flag')) {
        user1Started = true;
        return user1Load;
      }

      const result: Record<string, WingifyFlag> = {};
      for (const featureKey of featureKeys) {
        result[featureKey] = flag(featureKey === 'on-flag');
      }
      return result;
    });

    const provider = new WingifyProvider(client, { featureKeys: ['on-flag'] });
    const initPromise = provider.initialize(user);
    // Let the first fetch start, then switch user before it finishes.
    for (let i = 0; i < 20 && !user1Started; i += 1) {
      await Promise.resolve();
    }
    expect(user1Started).toBe(true);

    const user2: EvaluationContext = { targetingKey: 'user-2' };
    await provider.onContextChange(user, user2);

    expect(provider.resolveBooleanEvaluation('on-flag', false, user2, logger)).toEqual({
      value: true,
      reason: StandardResolutionReasons.TARGETING_MATCH,
      flagMetadata: FLAG_METADATA,
    });

    // Stale user-1 fetch finishing must not overwrite user-2's cache.
    releaseUser1({ 'on-flag': flag(false) });
    await initPromise;
    await Promise.resolve();

    expect(provider.resolveBooleanEvaluation('on-flag', false, user2, logger)).toEqual({
      value: true,
      reason: StandardResolutionReasons.TARGETING_MATCH,
      flagMetadata: FLAG_METADATA,
    });
  });

  test('reloads cache and emits configuration changed after updateSettings', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client, { featureKeys: ['vars-flag'] });
    await provider.initialize({ targetingKey: 'user-1' });

    expect(provider.resolveStringEvaluation('vars-flag.buttonColor', 'fallback', user, logger)).toEqual({
      value: 'red',
      reason: StandardResolutionReasons.TARGETING_MATCH,
      flagMetadata: FLAG_METADATA,
    });

    client.fetchFlags.mockImplementation(async (featureKeys: string[]) => {
      const result: Record<string, WingifyFlag> = {};
      for (const featureKey of featureKeys) {
        if (featureKey === 'vars-flag') {
          result[featureKey] = flag(true, [
            { id: 1, key: 'buttonColor', type: 'string', value: 'blue' },
          ]);
          continue;
        }
        result[featureKey] = resolveFlag(featureKey);
      }
      return result;
    });

    const changed = new Promise((resolve) => {
      provider.events.addHandler(ProviderEvents.ConfigurationChanged, resolve);
    });

    await client.updateSettings({});
    await expect(changed).resolves.toEqual({ flagsChanged: ['vars-flag'] });

    expect(provider.resolveStringEvaluation('vars-flag.buttonColor', 'fallback', user, logger)).toEqual({
      value: 'blue',
      reason: StandardResolutionReasons.TARGETING_MATCH,
      flagMetadata: FLAG_METADATA,
    });
    // init + settings reload
    expect(client.fetchFlags).toHaveBeenCalledTimes(2);
  });

  test('restores updateSettings on close and does not reload afterward', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client, { featureKeys: ['on-flag'] });
    await provider.initialize(user);

    const fetchCountAfterInit = client.fetchFlags.mock.calls.length;
    await provider.onClose();

    await client.updateSettings({});
    await Promise.resolve();
    await Promise.resolve();

    expect(client.fetchFlags).toHaveBeenCalledTimes(fetchCountAfterInit);
  });

  test('keeps settings reloads after a second provider replaces the first on the same client', async () => {
    const client = createClient();
    const first = new WingifyProvider(client, { featureKeys: ['vars-flag'] });
    const second = new WingifyProvider(client, { featureKeys: ['vars-flag'] });
    await first.initialize({ targetingKey: 'user-1' });
    await second.initialize({ targetingKey: 'user-1' });
    // OpenFeature closes the previous provider when setProvider runs again.
    await first.onClose();

    client.fetchFlags.mockImplementation(async (featureKeys: string[]) => {
      const result: Record<string, WingifyFlag> = {};
      for (const featureKey of featureKeys) {
        if (featureKey === 'vars-flag') {
          result[featureKey] = flag(true, [{ id: 1, key: 'buttonColor', type: 'string', value: 'blue' }]);
          continue;
        }
        result[featureKey] = resolveFlag(featureKey);
      }
      return result;
    });

    const changed = new Promise((resolve) => {
      second.events.addHandler(ProviderEvents.ConfigurationChanged, resolve);
    });

    await client.updateSettings({});
    await expect(changed).resolves.toEqual({ flagsChanged: ['vars-flag'] });
    expect(second.resolveStringEvaluation('vars-flag.buttonColor', 'fallback', user, logger)).toEqual({
      value: 'blue',
      reason: StandardResolutionReasons.TARGETING_MATCH,
      flagMetadata: FLAG_METADATA,
    });
  });

  test('re-subscribes after close then initialize on the same provider instance', async () => {
    const client = createClient();
    const provider = new WingifyProvider(client, { featureKeys: ['vars-flag'] });
    await provider.initialize({ targetingKey: 'user-1' });
    await provider.onClose();
    await provider.initialize({ targetingKey: 'user-1' });

    client.fetchFlags.mockImplementation(async (featureKeys: string[]) => {
      const result: Record<string, WingifyFlag> = {};
      for (const featureKey of featureKeys) {
        if (featureKey === 'vars-flag') {
          result[featureKey] = flag(true, [{ id: 1, key: 'buttonColor', type: 'string', value: 'green' }]);
          continue;
        }
        result[featureKey] = resolveFlag(featureKey);
      }
      return result;
    });

    const changed = new Promise((resolve) => {
      provider.events.addHandler(ProviderEvents.ConfigurationChanged, resolve);
    });

    await client.updateSettings({});
    await expect(changed).resolves.toEqual({ flagsChanged: ['vars-flag'] });
    expect(provider.resolveStringEvaluation('vars-flag.buttonColor', 'fallback', user, logger)).toEqual({
      value: 'green',
      reason: StandardResolutionReasons.TARGETING_MATCH,
      flagMetadata: FLAG_METADATA,
    });
  });

  test('closing one shared-client provider does not stop settings reloads on the other', async () => {
    const client = createClient();
    const domainA = new WingifyProvider(client, { featureKeys: ['vars-flag'] });
    const domainB = new WingifyProvider(client, { featureKeys: ['vars-flag'] });
    await domainA.initialize({ targetingKey: 'user-1' });
    await domainB.initialize({ targetingKey: 'user-1' });

    // One domain switches away — its provider closes; the other must keep updating.
    await domainA.onClose();

    client.fetchFlags.mockImplementation(async (featureKeys: string[]) => {
      const result: Record<string, WingifyFlag> = {};
      for (const featureKey of featureKeys) {
        if (featureKey === 'vars-flag') {
          result[featureKey] = flag(true, [{ id: 1, key: 'buttonColor', type: 'string', value: 'purple' }]);
          continue;
        }
        result[featureKey] = resolveFlag(featureKey);
      }
      return result;
    });

    const changed = new Promise((resolve) => {
      domainB.events.addHandler(ProviderEvents.ConfigurationChanged, resolve);
    });

    await client.updateSettings({});
    await expect(changed).resolves.toEqual({ flagsChanged: ['vars-flag'] });
    expect(domainB.resolveStringEvaluation('vars-flag.buttonColor', 'fallback', user, logger)).toEqual({
      value: 'purple',
      reason: StandardResolutionReasons.TARGETING_MATCH,
      flagMetadata: FLAG_METADATA,
    });
  });
});
