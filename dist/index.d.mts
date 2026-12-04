import { Provider, OpenFeatureEventEmitter, EvaluationContext, Logger, ResolutionDetails, JsonValue, TrackingEventDetails } from '@openfeature/web-sdk';

/**
 * Tells OpenFeature this provider is for the browser (client) SDK,
 * not a server-side provider.
 */
declare enum ProviderRuntime {
    CLIENT = "client"
}

/**
 * Extra options you can pass when creating the provider.
 */
type WingifyProviderOptions = {
    /**
     * Which feature keys this provider is allowed to load.
     *
     * - Leave it out: load every feature found on the Wingify client settings.
     * - Pass `[]`: load nothing. Reads keep returning the default until you configure keys.
     * - Pass a non-empty list: only those keys are ever fetched — even on a later cache miss.
     */
    featureKeys?: string[];
};
/**
 * The smallest Wingify client surface this provider needs.
 * Your real `init()` client already has these methods; this type is for typing and mocks.
 */
type WingifyClient = {
    /**
     * Bulk-evaluates features without sending `vwo_variationShown`.
     * Call `flag.exposeResult()` later on the actual OpenFeature read.
     */
    fetchFlags(flagNames: string[] | null | undefined, context: Record<string, unknown>): Promise<Record<string, WingifyFlag>>;
    /** Optional. Used when OpenFeature `track` is called. */
    trackEvent?(eventName: string, context: Record<string, unknown>, eventProperties?: Record<string, unknown>): Promise<unknown>;
    /** Optional. Flushes the SDK batch event queue (no-op when batching is disabled). */
    flushEvents?(): Promise<unknown>;
    /**
     * Optional. SDK applies settings from poll / webhook here.
     * The provider wraps this (when present) so OpenFeature cache reloads after settings change.
     */
    updateSettings?(...args: unknown[]): Promise<unknown>;
    /**
     * Optional settings bag used when `featureKeys` is omitted,
     * so we can discover which features exist and load them all.
     * Typed as `unknown` so real SDK `SettingsModel` (private fields) stays assignable.
     */
    settings?: unknown;
    /**
     * Optional. `false` after a failed settings fetch (e.g. wrong sdkKey).
     * When present and false, provider `initialize` throws so OpenFeature stays ERROR.
     */
    isSettingsValid?: boolean;
};
/**
 * One flag object returned by Wingify `fetchFlags`.
 * We call `isEnabled`, `getVariables`, and (when present) `exposeResult`.
 * Optional `getSessionId` / `getUUID` are mapped into OpenFeature `flagMetadata`.
 */
type WingifyFlag = {
    isEnabled(): boolean;
    getVariables?: () => unknown[];
    /** Sends deferred `vwo_variationShown` payloads. Idempotent. */
    exposeResult?: () => Promise<boolean>;
    /** Optional. Mapped into OpenFeature `flagMetadata.sessionId`. */
    getSessionId?: () => number;
    /** Optional. Mapped into OpenFeature `flagMetadata.uuid`. */
    getUUID?: () => string;
};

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
declare class WingifyProvider implements Provider {
    readonly metadata: {
        readonly name: "wingify-openfeature-provider-js";
    };
    /** OpenFeature Web SDK needs this to know we run in the browser. */
    readonly runsOn = ProviderRuntime.CLIENT;
    /** Used to tell apps when cached flags change (e.g. after context reload). */
    readonly events: OpenFeatureEventEmitter;
    private readonly client;
    /**
     * Which features we are allowed to load.
     * - `undefined`: no allowlist → load keys from client settings on init / context change.
     * - `[]`: load nothing.
     * - non-empty: only these keys may be fetched.
     */
    private readonly configuredFeatureKeys;
    /** Latest OpenFeature context (user id + targeting attributes). */
    private context;
    /** In-memory flag results keyed by feature key. */
    private cache;
    /**
     * Goes up on every full reload.
     * Old in-flight fetches compare against this so they do not overwrite a newer user's cache.
     */
    private cacheGeneration;
    /** In-flight `exposeResult()` promises from sync reads; drained in `onClose`. */
    private pendingExposes;
    /**
     * Flags read while a reload still has an empty cache.
     * After that load finishes, we call `exposeResult()` once for each key
     * so a get right after `setContext` still sends the impression.
     */
    private deferredExposures;
    /** Generation of the in-flight load that owns `deferredExposures`, or null when idle. */
    private activeLoadGeneration;
    /** Serializes settings-driven reloads so overlapping polls still land the latest result. */
    private settingsReloadChain;
    /** True after `onClose` — ignore further settings-driven reloads. */
    private closed;
    /** True while subscribed to the shared client `updateSettings` registry. */
    private settingsHooked;
    /** Stable listener identity for subscribe/unsubscribe on the shared registry. */
    private readonly onSettingsUpdated;
    /**
     * Wraps a ready Wingify client.
     *
     * @param wingifyClient - Client from `init()`; must expose `fetchFlags`
     * @param options - Optional allowlist via `featureKeys`
     */
    constructor(wingifyClient: WingifyClient, options?: WingifyProviderOptions);
    /**
     * First load after OpenFeature sets this provider.
     * Saves context, then REPLACE-loads every allowed feature key into the cache.
     * Throws when the Wingify client reports invalid settings (e.g. wrong sdkKey)
     * so `setProviderAndWait` leaves OpenFeature in ERROR instead of READY.
     *
     * @param context - Starting evaluation context (often includes `targetingKey`)
     */
    initialize(context?: EvaluationContext): Promise<void>;
    /**
     * OpenFeature shutdown hook (`OpenFeature.close()` / `clearProviders()`).
     * Waits for in-flight `exposeResult()` calls, then flushes the SDK batch queue when available.
     * Does not call Wingify `shutdown()` — the app owns the shared client.
     */
    onClose(): Promise<void>;
    /**
     * OpenFeature calls this when `setContext` changes the global context.
     * Targeting signature ignores legacy `key` and variable names (those live on the flag key).
     * If the user id or targeting attributes changed → full cache reload.
     *
     * @param oldContext - Context before the change
     * @param newContext - Context after the change
     */
    onContextChange(oldContext: EvaluationContext, newContext: EvaluationContext): Promise<void>;
    /**
     * Subscribes to SDK `updateSettings` (poll / webhook) via the shared registry
     * so we reload the OpenFeature cache after settings are applied.
     * Safe across multiple providers on the same client — wrap once, many listeners.
     * No-ops when the client has no `updateSettings`, or when already subscribed.
     */
    private hookSettingsUpdates;
    /**
     * Unsubscribes from the shared settings registry.
     * Original `updateSettings` is restored only when no other provider is listening.
     */
    private unhookSettingsUpdates;
    /**
     * Queues a cache reload after settings update. Serialized so overlapping polls
     * still finish with the latest settings evaluation.
     */
    private enqueueSettingsReload;
    /**
     * Re-evaluates allowed flags for the current user after SDK settings change.
     * Emits `ConfigurationChanged` when the reload writes the cache.
     */
    private reloadAfterSettingsUpdate;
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
    resolveBooleanEvaluation(flagKey: string, defaultValue: boolean, context: EvaluationContext, logger: Logger): ResolutionDetails<boolean>;
    /**
     * String variable read. Needs `feature.variable` as the flag key.
     * Missing flag, missing variable part, wrong type, or non-string value → `defaultValue`.
     *
     * @param flagKey - `feature.variable`
     * @param defaultValue - Fallback
     * @param context - Evaluation context (user targeting only)
     * @param logger - OpenFeature logger
     */
    resolveStringEvaluation(flagKey: string, defaultValue: string, context: EvaluationContext, logger: Logger): ResolutionDetails<string>;
    /**
     * Number variable read. Accepts Wingify integer / double / float / number types.
     * Needs `feature.variable`. Wrong or missing value → `defaultValue`.
     *
     * @param flagKey - `feature.variable`
     * @param defaultValue - Fallback
     * @param context - Evaluation context (user targeting only)
     * @param logger - OpenFeature logger
     */
    resolveNumberEvaluation(flagKey: string, defaultValue: number, context: EvaluationContext, logger: Logger): ResolutionDetails<number>;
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
    resolveObjectEvaluation<T extends JsonValue>(flagKey: string, defaultValue: T, context: EvaluationContext, logger: Logger): ResolutionDetails<T>;
    /**
     * Forwards OpenFeature `track` to Wingify `trackEvent`.
     * No-ops quietly if the client has no `trackEvent`.
     * Promise failures are logged; they do not throw back into the app.
     *
     * @param trackingEventName - Event name
     * @param context - OpenFeature context (mapped to Wingify context)
     * @param trackingEventDetails - Extra properties; OpenFeature `value` is copied into properties
     */
    track(trackingEventName: string, context: EvaluationContext, trackingEventDetails: TrackingEventDetails): void;
    /**
     * When neither the evaluation context nor the provider context has a user id,
     * logs `TARGETING_KEY_MISSING` and returns OpenFeature ERROR details (same default
     * value). Otherwise returns undefined so the caller continues normal evaluation.
     */
    private targetingKeyMissingDetails;
    /** Logs when a variable exists but is the wrong type for this read (return value stays DEFAULT). */
    private logTypeMismatch;
    /** Logs when string/number is read without `feature.variable` (return value stays DEFAULT). */
    private logParseError;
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
    private readTypedVariable;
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
    private readCache;
    /**
     * Sends deferred visitor exposure for a cached flag without blocking the sync read.
     * No-ops when the SDK Flag has no `exposeResult`.
     *
     * @param cached - Cached flag entry
     * @param flagKey - Feature key (for logs)
     * @param logger - OpenFeature logger
     */
    private exposeCachedFlag;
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
    private loadFlags;
    /**
     * Sends impressions for flags that were read while this load still had an empty cache.
     * Only keys present in the new cache are exposed; missing keys stay silent.
     */
    private flushDeferredExposures;
    /**
     * Bulk-evaluates via `fetchFlags` (deferred impressions). Keeps the Flag instance
     * on each cache entry so sync reads can call `exposeResult()`.
     */
    private loadFlagsViaFetch;
    /**
     * True when this in-flight load still belongs to the current generation and user.
     * False means a newer reload (or a different targeting signature) won the race —
     * so this load must not write the cache.
     *
     * @param generationAtStart - `cacheGeneration` when the load began
     * @param signatureAtStart - Targeting signature when the load began
     */
    private isLoadCurrent;
    /**
     * Whether `featureKeys` allows this flag to be treated as loadable.
     * No allowlist configured → everything is allowed (still only loaded at init / context change).
     *
     * @param flagKey - Feature key
     */
    private isFeatureAllowed;
    /**
     * Keys for the next full reload:
     * the configured allowlist copy, or every key discovered on client settings.
     */
    private listFeatureKeys;
}

export { WingifyProvider, type WingifyProviderOptions };
