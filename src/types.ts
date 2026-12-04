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
 * One feature variable stored in our cache after a Wingify flag load.
 * `id` is the Wingify variable id when present, `key` is the API name,
 * `type` is what Wingify said it is, `value` is the raw value.
 */
export type SdkVariable = {
  id?: number | string;
  key?: string;
  type?: string;
  value?: unknown;
};

/**
 * What we remember for one feature key after loading it.
 * `enabled` is feature on/off; `variables` are the typed settings on that feature.
 * `flag` is the SDK Flag instance kept so sync reads can call `exposeResult()`.
 */
export type CachedFlag = {
  enabled: boolean;
  variables: SdkVariable[];
  flag?: WingifyFlag;
};

/**
 * Extra options you can pass when creating the provider.
 */
export type WingifyProviderOptions = {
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
export type WingifyClient = {
  /**
   * Bulk-evaluates features without sending `vwo_variationShown`.
   * Call `flag.exposeResult()` later on the actual OpenFeature read.
   */
  fetchFlags(
    flagNames: string[] | null | undefined,
    context: Record<string, unknown>,
  ): Promise<Record<string, WingifyFlag>>;
  /** Optional. Used when OpenFeature `track` is called. */
  trackEvent?(
    eventName: string,
    context: Record<string, unknown>,
    eventProperties?: Record<string, unknown>,
  ): Promise<unknown>;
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
export type WingifyFlag = {
  isEnabled(): boolean;
  getVariables?: () => unknown[];
  /** Sends deferred `vwo_variationShown` payloads. Idempotent. */
  exposeResult?: () => Promise<boolean>;
  /** Optional. Mapped into OpenFeature `flagMetadata.sessionId`. */
  getSessionId?: () => number;
  /** Optional. Mapped into OpenFeature `flagMetadata.uuid`. */
  getUUID?: () => string;
};
