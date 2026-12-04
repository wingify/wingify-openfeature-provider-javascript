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

import { Logger } from '@openfeature/web-sdk';
import { PROVIDER_NAME } from './constants';
import { LogLevel } from './enums';

/**
 * All provider log text lives here so wording stays consistent.
 * Each entry has a default severity and either a fixed string or a small message builder.
 */
export const LogMessages = {
  PROVIDER_REQUIRES_CLIENT: {
    level: LogLevel.ERROR,
    message: 'WingifyProvider requires an initialized Wingify client with fetchFlags',
  },
  INVALID_OPTIONS: {
    level: LogLevel.ERROR,
    message: 'WingifyProvider options must be an object',
  },
  INVALID_FEATURE_KEYS: {
    level: LogLevel.ERROR,
    message: 'WingifyProvider options.featureKeys must be an array of non-empty strings',
  },
  INVALID_JSON_VARIABLE: {
    level: LogLevel.WARN,
    message: (variableKey: string, flagKey: string): string =>
      `Variable "${variableKey}" on flag "${flagKey}" is not valid JSON`,
  },
  INVALID_JSON_VARIABLE_ERROR: {
    level: LogLevel.ERROR,
    message: (variableKey: string): string => `Variable "${variableKey}" is not valid JSON`,
  },
  TYPE_MISMATCH: {
    level: LogLevel.ERROR,
    message: (variableKey: string, expected: string): string =>
      `TYPE_MISMATCH: Variable "${variableKey}" is not a valid ${expected} value. Returning the default value.`,
  },
  /** String/number read without `feature.variable` in the flag key. */
  PARSE_ERROR: {
    level: LogLevel.ERROR,
    message: (flagKey: string, expected: string): string =>
      `Flag key "${flagKey}" must be "feature.variable" to read a ${expected} value. Returning the default value.`,
  },
  TRACK_EVENT_FAILED: {
    level: LogLevel.WARN,
    message: (eventName: string, detail: string): string => `Failed to track event "${eventName}": ${detail}`,
  },
  FLAG_LOAD_FAILED: {
    level: LogLevel.WARN,
    message: (featureKey: string, detail: string): string => `Failed to load flag "${featureKey}": ${detail}`,
  },
  /** Cache miss / unknown key — wording aligned with Wingify SDK. */
  FEATURE_NOT_FOUND: {
    level: LogLevel.ERROR,
    message: (featureKey: string): string => `Feature not found for the key:${featureKey}`,
  },
  /** No user id on context — do not confuse with a missing feature. */
  TARGETING_KEY_MISSING: {
    level: LogLevel.ERROR,
    message: (flagKey: string): string =>
      `TARGETING_KEY_MISSING: No user id on context for flag "${flagKey}" (expected targetingKey, id, or user.id). Returning the default value.`,
  },
  EXPOSE_RESULT_FAILED: {
    level: LogLevel.WARN,
    message: (featureKey: string, detail: string): string =>
      `Failed to expose result for flag "${featureKey}": ${detail}`,
  },
  SETTINGS_RELOAD_FAILED: {
    level: LogLevel.WARN,
    message: (detail: string): string => `Failed to reload flags after settings update: ${detail}`,
  },
  INVALID_SETTINGS: {
    level: LogLevel.ERROR,
    message:
      'WingifyProvider cannot initialize: Wingify client settings are invalid (check sdkKey / accountId)',
  },
} as const;

/**
 * Sends a log through OpenFeature's logger when one is available.
 * If not, warn/error lines still go to `console.warn` so problems are not silent.
 *
 * @param logger - OpenFeature logger from the evaluation call, if any
 * @param level - How serious the message is
 * @param message - Ready-to-print text
 */
export function writeLog(logger: Logger | undefined, level: LogLevel, message: string): void {
  const logFn = logger?.[level];
  if (typeof logFn === 'function') {
    logFn.call(logger, message);
    return;
  }

  if (level === LogLevel.WARN || level === LogLevel.ERROR) {
    console.warn(`[${PROVIDER_NAME}] ${message}`);
  }
}
