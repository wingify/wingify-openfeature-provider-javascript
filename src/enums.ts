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
 * Variable types Wingify can return on a feature.
 * We match these (case-insensitive) when OpenFeature asks for a typed value.
 */
export enum VariableType {
  BOOLEAN = 'boolean',
  STRING = 'string',
  INTEGER = 'integer',
  DOUBLE = 'double',
  FLOAT = 'float',
  NUMBER = 'number',
  JSON = 'json',
}

/**
 * How serious a log line is.
 * Maps to OpenFeature logger methods (`debug` / `warn` / `error`).
 */
export enum LogLevel {
  DEBUG = 'debug',
  WARN = 'warn',
  ERROR = 'error',
}

/**
 * Tells OpenFeature this provider is for the browser (client) SDK,
 * not a server-side provider.
 */
export enum ProviderRuntime {
  CLIENT = 'client',
}
