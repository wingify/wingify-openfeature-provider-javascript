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
 * Shared `updateSettings` hook for Wingify clients.
 *
 * Multiple `WingifyProvider` instances can share one client (re-setProvider,
 * multi-domain, close-then-set-again). Nesting per-provider wraps breaks when
 * the previous provider restores `updateSettings` on close.
 *
 * Instead: wrap the client once, fan out to a listener set, and unwrap only
 * when the last listener unsubscribes.
 */

type UpdateSettingsFn = (...args: unknown[]) => Promise<unknown>;

export type SettingsUpdateListener = () => void;

type ClientWithUpdateSettings = {
  updateSettings?: UpdateSettingsFn;
};

type RegistryEntry = {
  original: UpdateSettingsFn;
  wrapped: UpdateSettingsFn;
  listeners: Set<SettingsUpdateListener>;
};

const registry = new WeakMap<object, RegistryEntry>();

/**
 * Subscribes a listener to SDK settings updates on `client`.
 * Wraps `updateSettings` on first subscriber; later subscribers only join the set.
 * No-ops when the client has no `updateSettings`.
 */
export function subscribeSettingsUpdates(client: object, listener: SettingsUpdateListener): void {
  const typed = client as ClientWithUpdateSettings;
  if (typeof typed.updateSettings !== 'function') {
    return;
  }

  let entry = registry.get(client);
  if (!entry) {
    const original = typed.updateSettings.bind(typed) as UpdateSettingsFn;
    const listeners = new Set<SettingsUpdateListener>();
    const wrapped: UpdateSettingsFn = async (...args: unknown[]) => {
      const result = await original(...args);
      // Snapshot so a listener that unsubscribes mid-notify does not skip others.
      for (const notify of Array.from(listeners)) {
        notify();
      }
      return result;
    };
    entry = { original, wrapped, listeners };
    registry.set(client, entry);
    typed.updateSettings = wrapped;
  }

  entry.listeners.add(listener);
}

/**
 * Removes a listener. When none remain, restores the original `updateSettings`
 * (only if our wrap is still installed) and drops the registry entry.
 */
export function unsubscribeSettingsUpdates(client: object, listener: SettingsUpdateListener): void {
  const entry = registry.get(client);
  if (!entry) {
    return;
  }

  entry.listeners.delete(listener);
  if (entry.listeners.size > 0) {
    return;
  }

  const typed = client as ClientWithUpdateSettings;
  if (typed.updateSettings === entry.wrapped) {
    typed.updateSettings = entry.original;
  }
  registry.delete(client);
}
