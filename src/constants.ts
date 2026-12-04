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

import sdkMeta from '../VERSION';

/** Name OpenFeature shows for this provider in logs and metadata. */
export const PROVIDER_NAME = 'wingify-openfeature-provider-js';

/** Package version reported on provider metadata. Read from VERSION, same as the Node SDK. */
export const SDK_VERSION = sdkMeta.version;

/**
 * Legacy OpenFeature context field that used to name a feature variable.
 * Variable selection is now encoded in the flag key (`feature.variable`).
 * Still stripped from Wingify context so a leftover `key` is never sent to the SDK.
 */
export const VARIABLE_KEY_FIELD = 'key';

/** OpenFeature's standard user id field. Mapped to Wingify `id`. */
export const TARGETING_KEY_FIELD = 'targetingKey';

/** Alternate user id field some callers put on context. */
export const ID_FIELD = 'id';

/** Nested user object; we also accept `user.id` as the user id. */
export const USER_FIELD = 'user';
