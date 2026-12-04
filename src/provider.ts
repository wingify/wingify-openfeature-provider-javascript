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
  FlagMetadata,
  JsonValue,
  Logger,
  OpenFeatureEventEmitter,
  Provider,
  ProviderEvents,
  ResolutionDetails,
  StandardResolutionReasons,
  TrackingEventDetails,
} from '@openfeature/web-sdk';
import { PROVIDER_NAME } from './constants';
import { ProviderRuntime, VariableType } from './enums';
import { LogMessages, writeLog } from './log-messages';
import { CachedFlag, SdkVariable, WingifyClient, WingifyFlag, WingifyProviderOptions } from './types';
import { subscribeSettingsUpdates, unsubscribeSettingsUpdates } from './settings-update-registry';
import {
  findVariableByKey,
  hasUserId,
  isVariableTypeAllowed,
  parseFlagKey,
  readFeatureKeysFromSettings,
  readVariable,
  targetingSignature,
  toJsonValue,
  toSdkContext,
} from './utils';

/**
 * Builds OpenFeature `flagMetadata` from a Wingify flag.
 * Phase 1: only `sessionId` and `uuid` when the SDK exposes them.
 */
function buildFlagMetadata(flag: WingifyFlag): FlagMetadata | undefined {
  const metadata: FlagMetadata = {};

  if (typeof flag.getSessionId === 'function') {
    const sessionId = flag.getSessionId();
    if (typeof sessionId === 'number') {
      metadata.sessionId = sessionId;
    }
  }

  if (typeof flag.getUUID === 'function') {
    const uuid = flag.getUUID();
    if (typeof uuid === 'string' && uuid.length > 0) {
      metadata.uuid = uuid;
    }
  }

  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

/** Attaches flagMetadata to a resolution when Wingify exposed session/uuid. */
function withFlagMetadata<T>(flag: WingifyFlag | undefined, details: ResolutionDetails<T>): ResolutionDetails<T> {
  if (!flag) {
    return details;
  }
  const flagMetadata = buildFlagMetadata(flag);
  return flagMetadata ? { ...details, flagMetadata } : details;
}

/**
 * Bridges OpenFeature (browser) to an already-initialized Wingify client.
 *
 * Flow in short:
 * 1. OpenFeature calls `initialize` / `onContextChange` → we load flags into a local cache.
 * 2. Flag reads (`get*Details`) are sync and only read that cache — they never call `fetchFlags`.
 * 3. Cache miss → caller's default (`DEFAULT`); load on init / context change / settings update.
 * 4. When the SDK applies new settings (`updateSettings` from poll/webhook), we reload the cache
 *    and emit `ConfigurationChanged` so apps can re-read.
 *
 * Pass the same client object that Wingify `init()` returns.
 */
export class WingifyProvider implements Provider {
  readonly metadata = {
    name: PROVIDER_NAME,
  } as const;
  /** OpenFeature Web SDK needs this to know we run in the browser. */
  readonly runsOn = ProviderRuntime.CLIENT;
  /** Used to tell apps when cached flags change (e.g. after context reload). */
  readonly events = new OpenFeatureEventEmitter();

  private readonly client: WingifyClient;
  /**
   * Which features we are allowed to load.
   * - `undefined`: no allowlist → load keys from client settings on init / context change.
   * - `[]`: load nothing.
   * - non-empty: only these keys may be fetched.
   */
  private readonly configuredFeatureKeys: string[] | undefined;
  /** Latest OpenFeature context (user id + targeting attributes). */
  private context: EvaluationContext = {};
  /** In-memory flag results keyed by feature key. */
  private cache = new Map<string, CachedFlag>();
  /**
   * Goes up on every full reload.
   * Old in-flight fetches compare against this so they do not overwrite a newer user's cache.
   */
  private cacheGeneration = 0;
  /** In-flight `exposeResult()` promises from sync reads; drained in `onClose`. */
  private pendingExposes = new Set<Promise<unknown>>();
  /**
   * Flags read while a reload still has an empty cache.
   * After that load finishes, we call `exposeResult()` once for each key
   * so a get right after `setContext` still sends the impression.
   */
  private deferredExposures = new Set<string>();
  /** Generation of the in-flight load that owns `deferredExposures`, or null when idle. */
  private activeLoadGeneration: number | null = null;
  /** Serializes settings-driven reloads so overlapping polls still land the latest result. */
  private settingsReloadChain: Promise<void> = Promise.resolve();
  /** True after `onClose` — ignore further settings-driven reloads. */
  private closed = false;
  /** True while subscribed to the shared client `updateSettings` registry. */
  private settingsHooked = false;
  /** Stable listener identity for subscribe/unsubscribe on the shared registry. */
  private readonly onSettingsUpdated = (): void => {
    this.enqueueSettingsReload();
  };

  /**
   * Wraps a ready Wingify client.
   *
   * @param wingifyClient - Client from `init()`; must expose `fetchFlags`
   * @param options - Optional allowlist via `featureKeys`
   */
  constructor(wingifyClient: WingifyClient, options: WingifyProviderOptions = {}) {
    if (!wingifyClient || typeof wingifyClient.fetchFlags !== 'function') {
      throw new Error(LogMessages.PROVIDER_REQUIRES_CLIENT.message);
    }
    // Default param only covers `undefined`; callers may still pass `null`.
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new Error(LogMessages.INVALID_OPTIONS.message);
    }
    this.client = wingifyClient;
    // Drop blanks/duplicates so the allowlist is a clean unique list.
    if (options.featureKeys !== undefined) {
      if (!Array.isArray(options.featureKeys)) {
        throw new Error(LogMessages.INVALID_FEATURE_KEYS.message);
      }
      this.configuredFeatureKeys = Array.from(
        new Set(options.featureKeys.filter((key) => typeof key === 'string' && key.length > 0)),
      );
    } else {
      this.configuredFeatureKeys = undefined;
    }
    this.hookSettingsUpdates();
  }

  /**
   * First load after OpenFeature sets this provider.
   * Saves context, then REPLACE-loads every allowed feature key into the cache.
   * Throws when the Wingify client reports invalid settings (e.g. wrong sdkKey)
   * so `setProviderAndWait` leaves OpenFeature in ERROR instead of READY.
   *
   * @param context - Starting evaluation context (often includes `targetingKey`)
   */
  async initialize(context?: EvaluationContext): Promise<void> {
    if (this.client.isSettingsValid === false) {
      throw new Error(LogMessages.INVALID_SETTINGS.message);
    }
    // Re-subscribe after close-then-set-again on the same instance.
    this.closed = false;
    this.hookSettingsUpdates();
    this.context = context ?? {};
    await this.loadFlags(this.listFeatureKeys());
  }

  /**
   * OpenFeature shutdown hook (`OpenFeature.close()` / `clearProviders()`).
   * Waits for in-flight `exposeResult()` calls, then flushes the SDK batch queue when available.
   * Does not call Wingify `shutdown()` — the app owns the shared client.
   */
  async onClose(): Promise<void> {
    this.closed = true;
    this.unhookSettingsUpdates();

    const exposes = Array.from(this.pendingExposes);
    this.pendingExposes.clear();
    if (exposes.length > 0) {
      await Promise.allSettled(exposes);
    }

    // Finish any queued settings reload before tearing down the cache.
    await this.settingsReloadChain.catch(() => undefined);

    if (typeof this.client.flushEvents === 'function') {
      try {
        await this.client.flushEvents();
      } catch {
        // Batching may be disabled (e.g. gatewayService); ignore flush failures on close.
      }
    }

    this.cacheGeneration += 1;
    this.activeLoadGeneration = null;
    this.deferredExposures.clear();
    this.cache = new Map();
  }

  /**
   * OpenFeature calls this when `setContext` changes the global context.
   * Targeting signature ignores legacy `key` and variable names (those live on the flag key).
   * If the user id or targeting attributes changed → full cache reload.
   *
   * @param oldContext - Context before the change
   * @param newContext - Context after the change
   */
  async onContextChange(oldContext: EvaluationContext, newContext: EvaluationContext): Promise<void> {
    this.context = newContext ?? {};
    if (targetingSignature(oldContext) === targetingSignature(newContext)) {
      return;
    }

    const featureKeys = this.listFeatureKeys();
    const sdkContext = toSdkContext(this.context);
    // No user id → cannot evaluate; drop previous user's cache (do not leave it for a later read).
    // Do not emit ConfigurationChanged here — that event is for dashboard/settings changes.
    // OpenFeature fires ContextChanged when this method resolves.
    if (sdkContext.id === undefined || sdkContext.id === null || sdkContext.id === '') {
      this.cacheGeneration += 1;
      this.activeLoadGeneration = null;
      this.deferredExposures.clear();
      this.cache = new Map();
      return;
    }

    await this.loadFlags(featureKeys);
  }

  /**
   * Subscribes to SDK `updateSettings` (poll / webhook) via the shared registry
   * so we reload the OpenFeature cache after settings are applied.
   * Safe across multiple providers on the same client — wrap once, many listeners.
   * No-ops when the client has no `updateSettings`, or when already subscribed.
   */
  private hookSettingsUpdates(): void {
    if (this.settingsHooked) {
      return;
    }
    if (typeof this.client.updateSettings !== 'function') {
      return;
    }
    subscribeSettingsUpdates(this.client, this.onSettingsUpdated);
    this.settingsHooked = true;
  }

  /**
   * Unsubscribes from the shared settings registry.
   * Original `updateSettings` is restored only when no other provider is listening.
   */
  private unhookSettingsUpdates(): void {
    if (!this.settingsHooked) {
      return;
    }
    unsubscribeSettingsUpdates(this.client, this.onSettingsUpdated);
    this.settingsHooked = false;
  }

  /**
   * Queues a cache reload after settings update. Serialized so overlapping polls
   * still finish with the latest settings evaluation.
   */
  private enqueueSettingsReload(): void {
    this.settingsReloadChain = this.settingsReloadChain
      .then(() => this.reloadAfterSettingsUpdate())
      .catch(() => undefined);
  }

  /**
   * Re-evaluates allowed flags for the current user after SDK settings change.
   * Emits `ConfigurationChanged` when the reload writes the cache.
   */
  private async reloadAfterSettingsUpdate(): Promise<void> {
    if (this.closed) {
      return;
    }

    const featureKeys = this.listFeatureKeys();
    const sdkContext = toSdkContext(this.context);
    if (sdkContext.id === undefined || sdkContext.id === null || sdkContext.id === '') {
      return;
    }

    try {
      await this.loadFlags(featureKeys);
      if (!this.closed) {
        this.events.emit(ProviderEvents.ConfigurationChanged, { flagsChanged: featureKeys });
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      writeLog(undefined, LogMessages.SETTINGS_RELOAD_FAILED.level, LogMessages.SETTINGS_RELOAD_FAILED.message(detail));
    }
  }

  /**
   * Boolean read.
   * - Flag key without `.` → feature on/off (`enabled`).
   * - `feature.variable` → that boolean variable's value.
   * Cache miss / wrong type → caller's `defaultValue` (wrong type is logged).
   *
   * @param flagKey - Feature key, or `feature.variable` for a boolean variable
   * @param defaultValue - Fallback
   * @param context - Evaluation context (user targeting only; not used for variable name)
   * @param logger - OpenFeature logger
   */
  resolveBooleanEvaluation(
    flagKey: string,
    defaultValue: boolean,
    context: EvaluationContext,
    logger: Logger,
  ): ResolutionDetails<boolean> {
    const { featureKey, variableKey } = parseFlagKey(flagKey);
    const missingUser = this.targetingKeyMissingDetails(featureKey, defaultValue, context, logger);
    if (missingUser) {
      return missingUser;
    }

    const cached = this.readCache(featureKey, logger);
    if (!cached) {
      return { value: defaultValue, reason: StandardResolutionReasons.DEFAULT };
    }

    if (!variableKey) {
      return withFlagMetadata(cached.flag, {
        value: cached.enabled,
        reason: cached.enabled ? StandardResolutionReasons.TARGETING_MATCH : StandardResolutionReasons.DISABLED,
      });
    }

    const typed = this.readTypedVariable(featureKey, variableKey, [VariableType.BOOLEAN], logger, cached);
    if (typed.typeMismatch) {
      this.logTypeMismatch(logger, variableKey, 'boolean');
      return withFlagMetadata(cached.flag, { value: defaultValue, reason: StandardResolutionReasons.DEFAULT });
    }
    if (!typed.variable || typeof typed.variable.value !== 'boolean') {
      if (typed.variable) {
        this.logTypeMismatch(logger, variableKey, 'boolean');
      } else {
        writeLog(logger, LogMessages.FEATURE_NOT_FOUND.level, LogMessages.FEATURE_NOT_FOUND.message(variableKey));
      }
      return withFlagMetadata(cached.flag, { value: defaultValue, reason: StandardResolutionReasons.DEFAULT });
    }

    return withFlagMetadata(cached.flag, {
      value: typed.variable.value,
      reason: StandardResolutionReasons.TARGETING_MATCH,
    });
  }

  /**
   * String variable read. Needs `feature.variable` as the flag key.
   * Missing flag, missing variable part, wrong type, or non-string value → `defaultValue`.
   *
   * @param flagKey - `feature.variable`
   * @param defaultValue - Fallback
   * @param context - Evaluation context (user targeting only)
   * @param logger - OpenFeature logger
   */
  resolveStringEvaluation(
    flagKey: string,
    defaultValue: string,
    context: EvaluationContext,
    logger: Logger,
  ): ResolutionDetails<string> {
    const { featureKey, variableKey } = parseFlagKey(flagKey);
    const missingUser = this.targetingKeyMissingDetails(featureKey, defaultValue, context, logger);
    if (missingUser) {
      return missingUser;
    }

    if (!variableKey) {
      this.logParseError(logger, flagKey, 'string');
      return { value: defaultValue, reason: StandardResolutionReasons.DEFAULT };
    }

    const result = this.readTypedVariable(featureKey, variableKey, [VariableType.STRING], logger);
    if (result.typeMismatch) {
      this.logTypeMismatch(logger, variableKey, 'string');
      return withFlagMetadata(result.flag, { value: defaultValue, reason: StandardResolutionReasons.DEFAULT });
    }
    if (!result.variable || typeof result.variable.value !== 'string') {
      if (result.variable) {
        this.logTypeMismatch(logger, variableKey, 'string');
      } else if (result.flag) {
        writeLog(logger, LogMessages.FEATURE_NOT_FOUND.level, LogMessages.FEATURE_NOT_FOUND.message(variableKey));
      }
      return withFlagMetadata(result.flag, { value: defaultValue, reason: StandardResolutionReasons.DEFAULT });
    }
    return withFlagMetadata(result.flag, {
      value: result.variable.value,
      reason: StandardResolutionReasons.TARGETING_MATCH,
    });
  }

  /**
   * Number variable read. Accepts Wingify integer / double / float / number types.
   * Needs `feature.variable`. Wrong or missing value → `defaultValue`.
   *
   * @param flagKey - `feature.variable`
   * @param defaultValue - Fallback
   * @param context - Evaluation context (user targeting only)
   * @param logger - OpenFeature logger
   */
  resolveNumberEvaluation(
    flagKey: string,
    defaultValue: number,
    context: EvaluationContext,
    logger: Logger,
  ): ResolutionDetails<number> {
    const { featureKey, variableKey } = parseFlagKey(flagKey);
    const missingUser = this.targetingKeyMissingDetails(featureKey, defaultValue, context, logger);
    if (missingUser) {
      return missingUser;
    }

    if (!variableKey) {
      this.logParseError(logger, flagKey, 'number');
      return { value: defaultValue, reason: StandardResolutionReasons.DEFAULT };
    }

    const result = this.readTypedVariable(
      featureKey,
      variableKey,
      [VariableType.INTEGER, VariableType.DOUBLE, VariableType.FLOAT, VariableType.NUMBER],
      logger,
    );
    if (result.typeMismatch) {
      this.logTypeMismatch(logger, variableKey, 'number');
      return withFlagMetadata(result.flag, { value: defaultValue, reason: StandardResolutionReasons.DEFAULT });
    }
    if (!result.variable || typeof result.variable.value !== 'number') {
      if (result.variable) {
        this.logTypeMismatch(logger, variableKey, 'number');
      } else if (result.flag) {
        writeLog(logger, LogMessages.FEATURE_NOT_FOUND.level, LogMessages.FEATURE_NOT_FOUND.message(variableKey));
      }
      return withFlagMetadata(result.flag, { value: defaultValue, reason: StandardResolutionReasons.DEFAULT });
    }
    return withFlagMetadata(result.flag, {
      value: result.variable.value,
      reason: StandardResolutionReasons.TARGETING_MATCH,
    });
  }

  /**
   * Object / JSON read.
   * - Flag key without `.` → list of every variable on the feature (id, key, type, value).
   * - `feature.variable` → that JSON variable.
   * Values that cannot be turned into OpenFeature JSON → error + `defaultValue`.
   *
   * @param flagKey - Feature key, or `feature.variable` for a JSON variable
   * @param defaultValue - Fallback
   * @param context - Evaluation context (user targeting only)
   * @param logger - OpenFeature logger
   */
  resolveObjectEvaluation<T extends JsonValue>(
    flagKey: string,
    defaultValue: T,
    context: EvaluationContext,
    logger: Logger,
  ): ResolutionDetails<T> {
    const { featureKey, variableKey } = parseFlagKey(flagKey);
    const missingUser = this.targetingKeyMissingDetails(featureKey, defaultValue, context, logger);
    if (missingUser) {
      return missingUser;
    }

    const cached = this.readCache(featureKey, logger);
    if (!cached) {
      return { value: defaultValue, reason: StandardResolutionReasons.DEFAULT };
    }

    if (!variableKey) {
      return withFlagMetadata(cached.flag, {
        value: cached.variables.map((variable) => ({
          id: variable.id ?? null,
          key: variable.key ?? null,
          type: variable.type ?? null,
          value: toJsonValue(variable.value),
        })) as unknown as T,
        reason: StandardResolutionReasons.TARGETING_MATCH,
      });
    }

    const typed = this.readTypedVariable(featureKey, variableKey, [VariableType.JSON], logger, cached);
    if (typed.typeMismatch) {
      this.logTypeMismatch(logger, variableKey, 'object');
      return withFlagMetadata(cached.flag, { value: defaultValue, reason: StandardResolutionReasons.DEFAULT });
    }
    if (!typed.variable) {
      writeLog(logger, LogMessages.FEATURE_NOT_FOUND.level, LogMessages.FEATURE_NOT_FOUND.message(variableKey));
      return withFlagMetadata(cached.flag, { value: defaultValue, reason: StandardResolutionReasons.DEFAULT });
    }

    const variable = typed.variable;
    const value = toJsonValue(variable.value);
    // `null` is valid JSON; only treat conversion failure when the original value was not null.
    if (value === null && variable.value !== null) {
      writeLog(
        logger,
        LogMessages.INVALID_JSON_VARIABLE.level,
        LogMessages.INVALID_JSON_VARIABLE.message(variableKey, featureKey),
      );
      return withFlagMetadata(cached.flag, {
        value: defaultValue,
        reason: StandardResolutionReasons.ERROR,
        errorCode: ErrorCode.TYPE_MISMATCH,
        errorMessage: LogMessages.INVALID_JSON_VARIABLE_ERROR.message(variableKey),
      });
    }

    return withFlagMetadata(cached.flag, {
      value: value as T,
      reason: StandardResolutionReasons.TARGETING_MATCH,
    });
  }

  /**
   * Forwards OpenFeature `track` to Wingify `trackEvent`.
   * No-ops quietly if the client has no `trackEvent`.
   * Promise failures are logged; they do not throw back into the app.
   *
   * @param trackingEventName - Event name
   * @param context - OpenFeature context (mapped to Wingify context)
   * @param trackingEventDetails - Extra properties; OpenFeature `value` is copied into properties
   */
  track(trackingEventName: string, context: EvaluationContext, trackingEventDetails: TrackingEventDetails): void {
    if (typeof this.client.trackEvent !== 'function') {
      return;
    }

    const { value, ...rest } = trackingEventDetails ?? {};
    const eventProperties: Record<string, unknown> = { ...rest };
    if (value !== undefined) {
      eventProperties.value = value;
    }

    const result = this.client.trackEvent(trackingEventName, toSdkContext(context), eventProperties);
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      void (result as Promise<unknown>).catch((error) => {
        const detail = error instanceof Error ? error.message : String(error);
        writeLog(
          undefined,
          LogMessages.TRACK_EVENT_FAILED.level,
          LogMessages.TRACK_EVENT_FAILED.message(trackingEventName, detail),
        );
      });
    }
  }

  /**
   * When neither the evaluation context nor the provider context has a user id,
   * logs `TARGETING_KEY_MISSING` and returns OpenFeature ERROR details (same default
   * value). Otherwise returns undefined so the caller continues normal evaluation.
   */
  private targetingKeyMissingDetails<T>(
    flagKey: string,
    defaultValue: T,
    context: EvaluationContext,
    logger: Logger,
  ): ResolutionDetails<T> | undefined {
    if (hasUserId(context) || hasUserId(this.context)) {
      return undefined;
    }
    const errorMessage = LogMessages.TARGETING_KEY_MISSING.message(flagKey);
    writeLog(logger, LogMessages.TARGETING_KEY_MISSING.level, errorMessage);
    return {
      value: defaultValue,
      reason: StandardResolutionReasons.ERROR,
      errorCode: ErrorCode.TARGETING_KEY_MISSING,
      errorMessage,
    };
  }

  /** Logs when a variable exists but is the wrong type for this read (return value stays DEFAULT). */
  private logTypeMismatch(logger: Logger, variableKey: string, expected: string): void {
    writeLog(logger, LogMessages.TYPE_MISMATCH.level, LogMessages.TYPE_MISMATCH.message(variableKey, expected));
  }

  /** Logs when string/number is read without `feature.variable` (return value stays DEFAULT). */
  private logParseError(logger: Logger, flagKey: string, expected: string): void {
    writeLog(logger, LogMessages.PARSE_ERROR.level, LogMessages.PARSE_ERROR.message(flagKey, expected));
  }

  /**
   * Shared path for typed variable reads:
   * require a variable name from `feature.variable`, load the flag from cache, then find a match.
   * Distinguishes missing variable vs key found with a disallowed Wingify type.
   *
   * @param featureKey - Wingify feature key (already split from the OpenFeature flag key)
   * @param variableKey - Variable API name from the dotted flag key
   * @param types - Allowed Wingify variable types
   * @param logger - OpenFeature logger
   * @param cachedFlag - Optional already-loaded cache entry (avoids a second expose)
   * @returns Cached Wingify flag, matching variable when present, or `typeMismatch`
   */
  private readTypedVariable(
    featureKey: string,
    variableKey: string | undefined,
    types: VariableType[],
    logger: Logger,
    cachedFlag?: CachedFlag,
  ): { flag?: WingifyFlag; variable?: SdkVariable; typeMismatch?: boolean } {
    if (!variableKey) {
      return {};
    }
    const cached = cachedFlag ?? this.readCache(featureKey, logger);
    if (!cached) {
      return {};
    }
    const byKey = findVariableByKey(cached.variables, variableKey);
    if (!byKey) {
      return { flag: cached.flag };
    }
    if (!isVariableTypeAllowed(byKey, types)) {
      return { flag: cached.flag, typeMismatch: true };
    }
    return {
      flag: cached.flag,
      variable: byKey,
    };
  }

  /**
   * Looks up a flag in cache.
   * On hit: fire-and-forget `exposeResult()` so visitor impressions run when the
   * app actually reads the flag (OpenFeature Web reads are sync — we cannot await).
   * On miss during an in-flight reload: remember the key so we expose once the load
   * finishes (get right after `setContext` still sends the impression).
   * Other misses: log and return undefined so the caller uses the default. Never fetches.
   *
   * @param flagKey - Feature key
   * @param logger - OpenFeature logger
   * @returns Cached flag when present
   */
  private readCache(flagKey: string, logger: Logger): CachedFlag | undefined {
    const cached = this.cache.get(flagKey);
    if (cached) {
      this.exposeCachedFlag(cached, flagKey, logger);
      return cached;
    }

    // Unknown / not-allowed key, or allowed key missing from cache → same FEATURE_NOT_FOUND log.
    if (!this.isFeatureAllowed(flagKey)) {
      writeLog(logger, LogMessages.FEATURE_NOT_FOUND.level, LogMessages.FEATURE_NOT_FOUND.message(flagKey));
      return undefined;
    }

    // Sync get during reload: value is still DEFAULT, but queue one impression for this load.
    if (this.activeLoadGeneration !== null && this.activeLoadGeneration === this.cacheGeneration) {
      this.deferredExposures.add(flagKey);
      return undefined;
    }

    writeLog(logger, LogMessages.FEATURE_NOT_FOUND.level, LogMessages.FEATURE_NOT_FOUND.message(flagKey));
    return undefined;
  }

  /**
   * Sends deferred visitor exposure for a cached flag without blocking the sync read.
   * No-ops when the SDK Flag has no `exposeResult`.
   *
   * @param cached - Cached flag entry
   * @param flagKey - Feature key (for logs)
   * @param logger - OpenFeature logger
   */
  private exposeCachedFlag(cached: CachedFlag, flagKey: string, logger?: Logger): void {
    if (typeof cached.flag?.exposeResult !== 'function') {
      return;
    }

    try {
      const result = cached.flag.exposeResult();
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        const tracked = (result as Promise<unknown>)
          .catch((error) => {
            const detail = error instanceof Error ? error.message : String(error);
            writeLog(
              logger,
              LogMessages.EXPOSE_RESULT_FAILED.level,
              LogMessages.EXPOSE_RESULT_FAILED.message(flagKey, detail),
            );
          })
          .finally(() => {
            this.pendingExposes.delete(tracked);
          });
        this.pendingExposes.add(tracked);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      writeLog(
        logger,
        LogMessages.EXPOSE_RESULT_FAILED.level,
        LogMessages.EXPOSE_RESULT_FAILED.message(flagKey, detail),
      );
    }
  }

  /**
   * Full-reloads flags into the cache (initialize / context change only).
   * Uses `fetchFlags` (no `vwo_variationShown` until `exposeResult` on read).
   *
   * - bumps `cacheGeneration`
   * - requires a user id before touching the cache (no id → leave cache alone and return)
   * - clears cache immediately so sync reads during reload do not show the previous user
   * - replaces the whole cache when the fetch finishes (if still current)
   *
   * If the user changes while a fetch is in flight, `isLoadCurrent` drops the stale write.
   * Failed keys stay out of the cache.
   *
   * @param featureKeys - Keys to fetch
   * @param logger - Optional logger for per-flag failures
   */
  private async loadFlags(featureKeys: string[], logger?: Logger): Promise<void> {
    const generationAtStart = ++this.cacheGeneration;
    const signatureAtStart = targetingSignature(this.context);
    this.activeLoadGeneration = generationAtStart;
    this.deferredExposures.clear();

    const sdkContext = toSdkContext(this.context);
    // Guard before any cache mutation: without a user id Wingify cannot evaluate.
    if (sdkContext.id === undefined || sdkContext.id === null || sdkContext.id === '') {
      if (this.activeLoadGeneration === generationAtStart) {
        this.activeLoadGeneration = null;
      }
      return;
    }

    if (this.isLoadCurrent(generationAtStart, signatureAtStart)) {
      this.cache = new Map();
    }

    const loaded = await this.loadFlagsViaFetch(featureKeys, sdkContext, logger);

    if (!this.isLoadCurrent(generationAtStart, signatureAtStart)) {
      return;
    }

    this.cache = loaded;
    this.flushDeferredExposures(logger);
    this.activeLoadGeneration = null;
  }

  /**
   * Sends impressions for flags that were read while this load still had an empty cache.
   * Only keys present in the new cache are exposed; missing keys stay silent.
   */
  private flushDeferredExposures(logger?: Logger): void {
    if (this.deferredExposures.size === 0) {
      return;
    }

    const keys = Array.from(this.deferredExposures);
    this.deferredExposures.clear();
    for (const flagKey of keys) {
      const cached = this.cache.get(flagKey);
      if (!cached) {
        continue;
      }
      this.exposeCachedFlag(cached, flagKey, logger);
    }
  }

  /**
   * Bulk-evaluates via `fetchFlags` (deferred impressions). Keeps the Flag instance
   * on each cache entry so sync reads can call `exposeResult()`.
   */
  private async loadFlagsViaFetch(
    featureKeys: string[],
    sdkContext: Record<string, unknown>,
    logger?: Logger,
  ): Promise<Map<string, CachedFlag>> {
    const loaded = new Map<string, CachedFlag>();
    if (featureKeys.length === 0) {
      return loaded;
    }

    try {
      const flags = await this.client.fetchFlags(featureKeys, sdkContext);
      // Keys that exist in current settings (missing / deleted / wrong-env keys are absent).
      const settingsKeys = new Set(readFeatureKeysFromSettings(this.client.settings));
      for (const featureKey of featureKeys) {
        const flag = flags?.[featureKey];
        if (!flag) {
          continue;
        }
        // SDK `fetchFlags` still returns a disabled Flag stub for unknown keys.
        // Do not cache those — reads should use the app default + "Feature not found".
        if (!settingsKeys.has(featureKey)) {
          continue;
        }
        loaded.set(featureKey, {
          enabled: flag.isEnabled() === true,
          variables: (flag.getVariables?.() ?? []).map(readVariable),
          flag,
        });
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      for (const featureKey of featureKeys) {
        writeLog(
          logger,
          LogMessages.FLAG_LOAD_FAILED.level,
          LogMessages.FLAG_LOAD_FAILED.message(featureKey, detail),
        );
      }
    }

    return loaded;
  }

  /**
   * True when this in-flight load still belongs to the current generation and user.
   * False means a newer reload (or a different targeting signature) won the race —
   * so this load must not write the cache.
   *
   * @param generationAtStart - `cacheGeneration` when the load began
   * @param signatureAtStart - Targeting signature when the load began
   */
  private isLoadCurrent(generationAtStart: number, signatureAtStart: string): boolean {
    return this.cacheGeneration === generationAtStart && targetingSignature(this.context) === signatureAtStart;
  }

  /**
   * Whether `featureKeys` allows this flag to be treated as loadable.
   * No allowlist configured → everything is allowed (still only loaded at init / context change).
   *
   * @param flagKey - Feature key
   */
  private isFeatureAllowed(flagKey: string): boolean {
    if (this.configuredFeatureKeys === undefined) {
      return true;
    }
    return this.configuredFeatureKeys.includes(flagKey);
  }

  /**
   * Keys for the next full reload:
   * the configured allowlist copy, or every key discovered on client settings.
   */
  private listFeatureKeys(): string[] {
    if (this.configuredFeatureKeys !== undefined) {
      return this.configuredFeatureKeys.slice();
    }

    return readFeatureKeysFromSettings(this.client.settings);
  }
}
