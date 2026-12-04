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

import { EvaluationContext, JsonValue } from '@openfeature/web-sdk';
import { ID_FIELD, TARGETING_KEY_FIELD, USER_FIELD, VARIABLE_KEY_FIELD } from './constants';
import { VariableType } from './enums';
import { SdkVariable, WingifyClient } from './types';

/** Settings feature entry that may expose its key as a field or a getter. */
type FeatureLike = {
  getKey?: () => string;
  key?: string;
};

/**
 * Raw variable shapes Wingify (or older SDKs) might return.
 * We accept short names (`i` / `k` / `val`) and getter methods so caching stays resilient.
 */
type VariableLike = {
  id?: number | string;
  i?: number | string;
  key?: string;
  k?: string;
  type?: string;
  value?: unknown;
  val?: unknown;
  getId?: () => number | string;
  getKey?: () => string;
  getType?: () => string;
  getValue?: () => unknown;
};

type ContextSource = Record<string, unknown> & {
  user?: { id?: unknown };
};

/**
 * Splits an OpenFeature flag key into Wingify feature key + optional variable name.
 * Uses the first `.` so `checkout.button_text` → feature `checkout`, variable `button_text`.
 * No `.` (or empty variable part) means "no specific variable" — boolean → on/off, object → all vars.
 *
 * @param flagKey - OpenFeature flag key from `get*Value` / `get*Details`
 * @returns Feature key for cache/allowlist, and variable key when present
 */
export function parseFlagKey(flagKey: string): { featureKey: string; variableKey?: string } {
  const separator = flagKey.indexOf('.');
  if (separator <= 0 || separator === flagKey.length - 1) {
    return { featureKey: flagKey };
  }
  return {
    featureKey: flagKey.slice(0, separator),
    variableKey: flagKey.slice(separator + 1),
  };
}

/**
 * Turns a raw Wingify variable into the small shape we keep in cache.
 * Tries several field/getter names because SDK payloads are not always identical.
 *
 * @param variable - One item from `fetchFlags` → `getVariables()`
 * @returns Normalized key, type, and value
 */
export function readVariable(variable: unknown): SdkVariable {
  const source = (variable ?? {}) as VariableLike;
  return {
    id: source.id ?? source.i ?? source.getId?.(),
    key: source.key ?? source.k ?? source.getKey?.(),
    type: source.type ?? source.getType?.(),
    value: source.value ?? source.val ?? source.getValue?.(),
  };
}

/**
 * Makes type strings easy to compare: trim + lowercase.
 * `"Boolean"` and `" boolean "` both become `"boolean"`.
 *
 * @param type - Type string from Wingify, if any
 * @returns Normalized type, or `""` when missing
 */
export function normalizeVariableType(type?: string): string {
  return (type ?? '').trim().toLowerCase();
}

/**
 * Finds one cached variable by API name only (ignores Wingify type).
 *
 * @param variables - Variables already cached for a feature
 * @param variableKey - Variable API name from a dotted flag key
 * @returns The matching variable, or undefined
 */
export function findVariableByKey(variables: SdkVariable[], variableKey: string): SdkVariable | undefined {
  return variables.find((variable) => variable.key === variableKey);
}

/**
 * Whether a variable's declared Wingify type is accepted by this OpenFeature call.
 * Missing type → true (caller still checks the runtime value kind).
 *
 * @param variable - Cached variable
 * @param types - Types this OpenFeature call accepts
 */
export function isVariableTypeAllowed(variable: SdkVariable, types: VariableType[]): boolean {
  const type = normalizeVariableType(variable.type);
  if (!type) {
    return true;
  }
  const allowed = new Set(types.map((allowedType) => normalizeVariableType(allowedType)));
  return allowed.has(type);
}

/**
 * Finds one cached variable by name, and optionally by allowed types.
 * If Wingify did not send a type, we still match on the name and let the caller
 * check that the runtime value is the right kind (string, number, …).
 *
 * @param variables - Variables already cached for a feature
 * @param types - Types this OpenFeature call accepts
 * @param variableKey - Variable API name from a dotted flag key
 * @returns The matching variable, or undefined
 */
export function findVariable(
  variables: SdkVariable[],
  types: VariableType[],
  variableKey: string,
): SdkVariable | undefined {
  const variable = findVariableByKey(variables, variableKey);
  if (!variable || !isVariableTypeAllowed(variable, types)) {
    return undefined;
  }
  return variable;
}

/**
 * Converts a Wingify value into something OpenFeature accepts as JSON.
 * Nested objects and arrays are walked recursively.
 * Functions, symbols, and similar unsupported values become `null`.
 *
 * @param value - Raw variable value
 * @returns JSON-safe value, or `null` when it cannot be represented
 */
export function toJsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
    return value as JsonValue;
  }
  if (Array.isArray(value)) {
    return value.map((item) => toJsonValue(item));
  }
  if (typeof value === 'object') {
    const result: { [key: string]: JsonValue } = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = toJsonValue(item);
    }
    return result;
  }
  return null;
}

/**
 * Picks the first usable user id from OpenFeature context candidates.
 * Empty strings are treated as missing so `{ targetingKey: '', id: 'u1' }` still maps to `u1`.
 *
 * @param candidates - Values in preference order (`targetingKey`, `id`, `user.id`)
 * @returns First non-empty string or number id, or undefined
 */
function firstUserId(...candidates: unknown[]): string | number | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) {
      return candidate;
    }
    if (typeof candidate === 'number') {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Builds the context object Wingify `fetchFlags` / `trackEvent` expect.
 *
 * Steps in plain words:
 * 1. Pass every context field through as-is (including `hasConsented`,
 *    `customVariables`, `customAttributes`, and other SDK fields).
 * 2. Map user id from non-empty `targetingKey`, else `id`, else `user.id` onto Wingify `id`.
 * 3. Drop OpenFeature-only fields (`targetingKey`, legacy `key`, `user`, and a bare
 *    `id` that was only used for mapping) so they are not double-sent.
 *
 * Callers must put targeting attrs in `customVariables` / `customAttributes`
 * themselves — leftovers are no longer auto-packed into `customVariables`.
 *
 * @param context - OpenFeature evaluation context
 * @returns Wingify-ready context with `id` when a user id was provided
 */
export function toSdkContext(context: EvaluationContext = {}): Record<string, unknown> {
  const source = context as ContextSource;
  const id = firstUserId(source[TARGETING_KEY_FIELD], source[ID_FIELD], source[USER_FIELD]?.id);
  const sdkContext: Record<string, unknown> = {};

  for (const [field, value] of Object.entries(source)) {
    if (
      field === TARGETING_KEY_FIELD ||
      field === VARIABLE_KEY_FIELD ||
      field === USER_FIELD ||
      field === ID_FIELD
    ) {
      continue;
    }
    sdkContext[field] = value;
  }

  if (id !== undefined) {
    sdkContext.id = id;
  }

  return sdkContext;
}

/** True when the mapped context has a usable user id for Wingify. */
export function hasUserId(context: EvaluationContext = {}): boolean {
  const id = toSdkContext(context).id;
  return (typeof id === 'string' && id.length > 0) || typeof id === 'number';
}

/**
 * Stable string for "who is being targeted right now".
 * If this string changes, the provider reloads flags for the new user / attributes.
 * Legacy context `key` is not part of this signature (and is ignored for reads).
 * Variable names live on the flag key (`feature.variable`), not in context.
 *
 * @param context - OpenFeature evaluation context
 * @returns JSON string of the mapped Wingify context
 */
export function targetingSignature(context: EvaluationContext = {}): string {
  return JSON.stringify(toSdkContext(context));
}

/**
 * Discovers feature keys from an initialized client's settings.
 * Tries `getFeatures()` first, then the `features` field.
 * Settings may be an array, a map, or a plain object — we handle each shape.
 *
 * @param settings - `client.settings` from Wingify `init()`
 * @returns Unique feature keys, or `[]` when none are found
 */
export function readFeatureKeysFromSettings(settings: WingifyClient['settings']): string[] {
  if (!settings || typeof settings !== 'object') {
    return [];
  }

  const bag = settings as { getFeatures?: () => unknown; features?: unknown };
  const candidates = [
    typeof bag.getFeatures === 'function' ? bag.getFeatures() : undefined,
    bag.features,
  ];

  for (const candidate of candidates) {
    const keys = Array.from(new Set(keysFromFeatures(candidate)));
    if (keys.length > 0) {
      return keys;
    }
  }

  return [];
}

/**
 * Pulls a feature key out of one settings entry.
 * Accepts a plain string, or an object with `key` / `getKey()`.
 *
 * @param feature - One settings value
 * @returns Feature key when we can read one
 */
function featureKeyOf(feature: unknown): string | undefined {
  if (typeof feature === 'string' && feature.length > 0) {
    return feature;
  }
  if (!feature || typeof feature !== 'object') {
    return undefined;
  }
  const source = feature as FeatureLike;
  const key = source.getKey?.() ?? source.key;
  return typeof key === 'string' && key.length > 0 ? key : undefined;
}

/**
 * Walks a settings collection (Map, array, or object) and collects feature keys.
 *
 * @param features - Settings feature collection
 * @returns Keys found on that collection
 */
function keysFromFeatures(features: unknown): string[] {
  if (!features) {
    return [];
  }
  if (features instanceof Map) {
    return keysFromCollection(Array.from(features.values()), Array.from(features.keys()));
  }
  if (Array.isArray(features)) {
    return keysFromValues(features);
  }
  if (typeof features === 'object') {
    const record = features as Record<string, unknown>;
    return keysFromCollection(Object.values(record), Object.keys(record));
  }
  return [];
}

/**
 * Maps a list of settings values to feature keys and drops empties.
 *
 * @param values - Feature models, strings, or unknown entries
 * @returns Feature keys found on the values
 */
function keysFromValues(values: unknown[]): string[] {
  return values.map(featureKeyOf).filter((key): key is string => Boolean(key));
}

/**
 * Prefer keys stored on the feature objects themselves.
 * Only if those are empty, fall back to the Map/object key names.
 *
 * @param values - Collection values that may be features
 * @param fallbackKeys - Map or object keys used when values have no feature key
 * @returns Feature keys from values, or string fallback keys
 */
function keysFromCollection(values: unknown[], fallbackKeys: unknown[]): string[] {
  const fromValues = keysFromValues(values);
  if (fromValues.length > 0) {
    return fromValues;
  }
  return fallbackKeys.filter((key): key is string => typeof key === 'string' && key.length > 0);
}

