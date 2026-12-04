'use strict';

var webSdk = require('@openfeature/web-sdk');

var __defProp = Object.defineProperty;
var __defProps = Object.defineProperties;
var __getOwnPropDescs = Object.getOwnPropertyDescriptors;
var __getOwnPropSymbols = Object.getOwnPropertySymbols;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __propIsEnum = Object.prototype.propertyIsEnumerable;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __spreadValues = (a, b) => {
  for (var prop in b || (b = {}))
    if (__hasOwnProp.call(b, prop))
      __defNormalProp(a, prop, b[prop]);
  if (__getOwnPropSymbols)
    for (var prop of __getOwnPropSymbols(b)) {
      if (__propIsEnum.call(b, prop))
        __defNormalProp(a, prop, b[prop]);
    }
  return a;
};
var __spreadProps = (a, b) => __defProps(a, __getOwnPropDescs(b));
var __objRest = (source, exclude) => {
  var target = {};
  for (var prop in source)
    if (__hasOwnProp.call(source, prop) && exclude.indexOf(prop) < 0)
      target[prop] = source[prop];
  if (source != null && __getOwnPropSymbols)
    for (var prop of __getOwnPropSymbols(source)) {
      if (exclude.indexOf(prop) < 0 && __propIsEnum.call(source, prop))
        target[prop] = source[prop];
    }
  return target;
};
var __async = (__this, __arguments, generator) => {
  return new Promise((resolve, reject) => {
    var fulfilled = (value) => {
      try {
        step(generator.next(value));
      } catch (e) {
        reject(e);
      }
    };
    var rejected = (value) => {
      try {
        step(generator.throw(value));
      } catch (e) {
        reject(e);
      }
    };
    var step = (x) => x.done ? resolve(x.value) : Promise.resolve(x.value).then(fulfilled, rejected);
    step((generator = generator.apply(__this, __arguments)).next());
  });
};

// src/constants.ts
var PROVIDER_NAME = "wingify-openfeature-provider-js";
var VARIABLE_KEY_FIELD = "key";
var TARGETING_KEY_FIELD = "targetingKey";
var ID_FIELD = "id";
var USER_FIELD = "user";

// src/log-messages.ts
var LogMessages = {
  PROVIDER_REQUIRES_CLIENT: {
    level: "error" /* ERROR */,
    message: "WingifyProvider requires an initialized Wingify client with fetchFlags"
  },
  INVALID_OPTIONS: {
    level: "error" /* ERROR */,
    message: "WingifyProvider options must be an object"
  },
  INVALID_FEATURE_KEYS: {
    level: "error" /* ERROR */,
    message: "WingifyProvider options.featureKeys must be an array of non-empty strings"
  },
  INVALID_JSON_VARIABLE: {
    level: "warn" /* WARN */,
    message: (variableKey, flagKey) => `Variable "${variableKey}" on flag "${flagKey}" is not valid JSON`
  },
  INVALID_JSON_VARIABLE_ERROR: {
    level: "error" /* ERROR */,
    message: (variableKey) => `Variable "${variableKey}" is not valid JSON`
  },
  TYPE_MISMATCH: {
    level: "error" /* ERROR */,
    message: (variableKey, expected) => `TYPE_MISMATCH: Variable "${variableKey}" is not a valid ${expected} value. Returning the default value.`
  },
  /** String/number read without `feature.variable` in the flag key. */
  PARSE_ERROR: {
    level: "error" /* ERROR */,
    message: (flagKey, expected) => `Flag key "${flagKey}" must be "feature.variable" to read a ${expected} value. Returning the default value.`
  },
  TRACK_EVENT_FAILED: {
    level: "warn" /* WARN */,
    message: (eventName, detail) => `Failed to track event "${eventName}": ${detail}`
  },
  FLAG_LOAD_FAILED: {
    level: "warn" /* WARN */,
    message: (featureKey, detail) => `Failed to load flag "${featureKey}": ${detail}`
  },
  /** Cache miss / unknown key — wording aligned with Wingify SDK. */
  FEATURE_NOT_FOUND: {
    level: "error" /* ERROR */,
    message: (featureKey) => `Feature not found for the key:${featureKey}`
  },
  /** No user id on context — do not confuse with a missing feature. */
  TARGETING_KEY_MISSING: {
    level: "error" /* ERROR */,
    message: (flagKey) => `TARGETING_KEY_MISSING: No user id on context for flag "${flagKey}" (expected targetingKey, id, or user.id). Returning the default value.`
  },
  EXPOSE_RESULT_FAILED: {
    level: "warn" /* WARN */,
    message: (featureKey, detail) => `Failed to expose result for flag "${featureKey}": ${detail}`
  },
  SETTINGS_RELOAD_FAILED: {
    level: "warn" /* WARN */,
    message: (detail) => `Failed to reload flags after settings update: ${detail}`
  },
  INVALID_SETTINGS: {
    level: "error" /* ERROR */,
    message: "WingifyProvider cannot initialize: Wingify client settings are invalid (check sdkKey / accountId)"
  }
};
function writeLog(logger, level, message) {
  const logFn = logger == null ? void 0 : logger[level];
  if (typeof logFn === "function") {
    logFn.call(logger, message);
    return;
  }
  if (level === "warn" /* WARN */ || level === "error" /* ERROR */) {
    console.warn(`[${PROVIDER_NAME}] ${message}`);
  }
}

// src/settings-update-registry.ts
var registry = /* @__PURE__ */ new WeakMap();
function subscribeSettingsUpdates(client, listener) {
  const typed = client;
  if (typeof typed.updateSettings !== "function") {
    return;
  }
  let entry = registry.get(client);
  if (!entry) {
    const original = typed.updateSettings.bind(typed);
    const listeners = /* @__PURE__ */ new Set();
    const wrapped = (...args) => __async(null, null, function* () {
      const result = yield original(...args);
      for (const notify of Array.from(listeners)) {
        notify();
      }
      return result;
    });
    entry = { original, wrapped, listeners };
    registry.set(client, entry);
    typed.updateSettings = wrapped;
  }
  entry.listeners.add(listener);
}
function unsubscribeSettingsUpdates(client, listener) {
  const entry = registry.get(client);
  if (!entry) {
    return;
  }
  entry.listeners.delete(listener);
  if (entry.listeners.size > 0) {
    return;
  }
  const typed = client;
  if (typed.updateSettings === entry.wrapped) {
    typed.updateSettings = entry.original;
  }
  registry.delete(client);
}

// src/utils.ts
function parseFlagKey(flagKey) {
  const separator = flagKey.indexOf(".");
  if (separator <= 0 || separator === flagKey.length - 1) {
    return { featureKey: flagKey };
  }
  return {
    featureKey: flagKey.slice(0, separator),
    variableKey: flagKey.slice(separator + 1)
  };
}
function readVariable(variable) {
  var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j, _k;
  const source = variable != null ? variable : {};
  return {
    id: (_c = (_a = source.id) != null ? _a : source.i) != null ? _c : (_b = source.getId) == null ? void 0 : _b.call(source),
    key: (_f = (_d = source.key) != null ? _d : source.k) != null ? _f : (_e = source.getKey) == null ? void 0 : _e.call(source),
    type: (_h = source.type) != null ? _h : (_g = source.getType) == null ? void 0 : _g.call(source),
    value: (_k = (_i = source.value) != null ? _i : source.val) != null ? _k : (_j = source.getValue) == null ? void 0 : _j.call(source)
  };
}
function normalizeVariableType(type) {
  return (type != null ? type : "").trim().toLowerCase();
}
function findVariableByKey(variables, variableKey) {
  return variables.find((variable) => variable.key === variableKey);
}
function isVariableTypeAllowed(variable, types) {
  const type = normalizeVariableType(variable.type);
  if (!type) {
    return true;
  }
  const allowed = new Set(types.map((allowedType) => normalizeVariableType(allowedType)));
  return allowed.has(type);
}
function toJsonValue(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => toJsonValue(item));
  }
  if (typeof value === "object") {
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = toJsonValue(item);
    }
    return result;
  }
  return null;
}
function firstUserId(...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.length > 0) {
      return candidate;
    }
    if (typeof candidate === "number") {
      return candidate;
    }
  }
  return void 0;
}
function toSdkContext(context = {}) {
  var _a;
  const source = context;
  const id = firstUserId(source[TARGETING_KEY_FIELD], source[ID_FIELD], (_a = source[USER_FIELD]) == null ? void 0 : _a.id);
  const sdkContext = {};
  for (const [field, value] of Object.entries(source)) {
    if (field === TARGETING_KEY_FIELD || field === VARIABLE_KEY_FIELD || field === USER_FIELD || field === ID_FIELD) {
      continue;
    }
    sdkContext[field] = value;
  }
  if (id !== void 0) {
    sdkContext.id = id;
  }
  return sdkContext;
}
function hasUserId(context = {}) {
  const id = toSdkContext(context).id;
  return typeof id === "string" && id.length > 0 || typeof id === "number";
}
function targetingSignature(context = {}) {
  return JSON.stringify(toSdkContext(context));
}
function readFeatureKeysFromSettings(settings) {
  if (!settings || typeof settings !== "object") {
    return [];
  }
  const bag = settings;
  const candidates = [
    typeof bag.getFeatures === "function" ? bag.getFeatures() : void 0,
    bag.features
  ];
  for (const candidate of candidates) {
    const keys = Array.from(new Set(keysFromFeatures(candidate)));
    if (keys.length > 0) {
      return keys;
    }
  }
  return [];
}
function featureKeyOf(feature) {
  var _a, _b;
  if (typeof feature === "string" && feature.length > 0) {
    return feature;
  }
  if (!feature || typeof feature !== "object") {
    return void 0;
  }
  const source = feature;
  const key = (_b = (_a = source.getKey) == null ? void 0 : _a.call(source)) != null ? _b : source.key;
  return typeof key === "string" && key.length > 0 ? key : void 0;
}
function keysFromFeatures(features) {
  if (!features) {
    return [];
  }
  if (features instanceof Map) {
    return keysFromCollection(Array.from(features.values()), Array.from(features.keys()));
  }
  if (Array.isArray(features)) {
    return keysFromValues(features);
  }
  if (typeof features === "object") {
    const record = features;
    return keysFromCollection(Object.values(record), Object.keys(record));
  }
  return [];
}
function keysFromValues(values) {
  return values.map(featureKeyOf).filter((key) => Boolean(key));
}
function keysFromCollection(values, fallbackKeys) {
  const fromValues = keysFromValues(values);
  if (fromValues.length > 0) {
    return fromValues;
  }
  return fallbackKeys.filter((key) => typeof key === "string" && key.length > 0);
}

// src/provider.ts
function buildFlagMetadata(flag) {
  const metadata = {};
  if (typeof flag.getSessionId === "function") {
    const sessionId = flag.getSessionId();
    if (typeof sessionId === "number") {
      metadata.sessionId = sessionId;
    }
  }
  if (typeof flag.getUUID === "function") {
    const uuid = flag.getUUID();
    if (typeof uuid === "string" && uuid.length > 0) {
      metadata.uuid = uuid;
    }
  }
  return Object.keys(metadata).length > 0 ? metadata : void 0;
}
function withFlagMetadata(flag, details) {
  if (!flag) {
    return details;
  }
  const flagMetadata = buildFlagMetadata(flag);
  return flagMetadata ? __spreadProps(__spreadValues({}, details), { flagMetadata }) : details;
}
var WingifyProvider = class {
  /**
   * Wraps a ready Wingify client.
   *
   * @param wingifyClient - Client from `init()`; must expose `fetchFlags`
   * @param options - Optional allowlist via `featureKeys`
   */
  constructor(wingifyClient, options = {}) {
    this.metadata = {
      name: PROVIDER_NAME
    };
    /** OpenFeature Web SDK needs this to know we run in the browser. */
    this.runsOn = "client" /* CLIENT */;
    /** Used to tell apps when cached flags change (e.g. after context reload). */
    this.events = new webSdk.OpenFeatureEventEmitter();
    /** Latest OpenFeature context (user id + targeting attributes). */
    this.context = {};
    /** In-memory flag results keyed by feature key. */
    this.cache = /* @__PURE__ */ new Map();
    /**
     * Goes up on every full reload.
     * Old in-flight fetches compare against this so they do not overwrite a newer user's cache.
     */
    this.cacheGeneration = 0;
    /** In-flight `exposeResult()` promises from sync reads; drained in `onClose`. */
    this.pendingExposes = /* @__PURE__ */ new Set();
    /**
     * Flags read while a reload still has an empty cache.
     * After that load finishes, we call `exposeResult()` once for each key
     * so a get right after `setContext` still sends the impression.
     */
    this.deferredExposures = /* @__PURE__ */ new Set();
    /** Generation of the in-flight load that owns `deferredExposures`, or null when idle. */
    this.activeLoadGeneration = null;
    /** Serializes settings-driven reloads so overlapping polls still land the latest result. */
    this.settingsReloadChain = Promise.resolve();
    /** True after `onClose` — ignore further settings-driven reloads. */
    this.closed = false;
    /** True while subscribed to the shared client `updateSettings` registry. */
    this.settingsHooked = false;
    /** Stable listener identity for subscribe/unsubscribe on the shared registry. */
    this.onSettingsUpdated = () => {
      this.enqueueSettingsReload();
    };
    if (!wingifyClient || typeof wingifyClient.fetchFlags !== "function") {
      throw new Error(LogMessages.PROVIDER_REQUIRES_CLIENT.message);
    }
    if (options === null || typeof options !== "object" || Array.isArray(options)) {
      throw new Error(LogMessages.INVALID_OPTIONS.message);
    }
    this.client = wingifyClient;
    if (options.featureKeys !== void 0) {
      if (!Array.isArray(options.featureKeys)) {
        throw new Error(LogMessages.INVALID_FEATURE_KEYS.message);
      }
      this.configuredFeatureKeys = Array.from(
        new Set(options.featureKeys.filter((key) => typeof key === "string" && key.length > 0))
      );
    } else {
      this.configuredFeatureKeys = void 0;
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
  initialize(context) {
    return __async(this, null, function* () {
      if (this.client.isSettingsValid === false) {
        throw new Error(LogMessages.INVALID_SETTINGS.message);
      }
      this.closed = false;
      this.hookSettingsUpdates();
      this.context = context != null ? context : {};
      yield this.loadFlags(this.listFeatureKeys());
    });
  }
  /**
   * OpenFeature shutdown hook (`OpenFeature.close()` / `clearProviders()`).
   * Waits for in-flight `exposeResult()` calls, then flushes the SDK batch queue when available.
   * Does not call Wingify `shutdown()` — the app owns the shared client.
   */
  onClose() {
    return __async(this, null, function* () {
      this.closed = true;
      this.unhookSettingsUpdates();
      const exposes = Array.from(this.pendingExposes);
      this.pendingExposes.clear();
      if (exposes.length > 0) {
        yield Promise.allSettled(exposes);
      }
      yield this.settingsReloadChain.catch(() => void 0);
      if (typeof this.client.flushEvents === "function") {
        try {
          yield this.client.flushEvents();
        } catch (e) {
        }
      }
      this.cacheGeneration += 1;
      this.activeLoadGeneration = null;
      this.deferredExposures.clear();
      this.cache = /* @__PURE__ */ new Map();
    });
  }
  /**
   * OpenFeature calls this when `setContext` changes the global context.
   * Targeting signature ignores legacy `key` and variable names (those live on the flag key).
   * If the user id or targeting attributes changed → full cache reload.
   *
   * @param oldContext - Context before the change
   * @param newContext - Context after the change
   */
  onContextChange(oldContext, newContext) {
    return __async(this, null, function* () {
      this.context = newContext != null ? newContext : {};
      if (targetingSignature(oldContext) === targetingSignature(newContext)) {
        return;
      }
      const featureKeys = this.listFeatureKeys();
      const sdkContext = toSdkContext(this.context);
      if (sdkContext.id === void 0 || sdkContext.id === null || sdkContext.id === "") {
        this.cacheGeneration += 1;
        this.activeLoadGeneration = null;
        this.deferredExposures.clear();
        this.cache = /* @__PURE__ */ new Map();
        return;
      }
      yield this.loadFlags(featureKeys);
    });
  }
  /**
   * Subscribes to SDK `updateSettings` (poll / webhook) via the shared registry
   * so we reload the OpenFeature cache after settings are applied.
   * Safe across multiple providers on the same client — wrap once, many listeners.
   * No-ops when the client has no `updateSettings`, or when already subscribed.
   */
  hookSettingsUpdates() {
    if (this.settingsHooked) {
      return;
    }
    if (typeof this.client.updateSettings !== "function") {
      return;
    }
    subscribeSettingsUpdates(this.client, this.onSettingsUpdated);
    this.settingsHooked = true;
  }
  /**
   * Unsubscribes from the shared settings registry.
   * Original `updateSettings` is restored only when no other provider is listening.
   */
  unhookSettingsUpdates() {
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
  enqueueSettingsReload() {
    this.settingsReloadChain = this.settingsReloadChain.then(() => this.reloadAfterSettingsUpdate()).catch(() => void 0);
  }
  /**
   * Re-evaluates allowed flags for the current user after SDK settings change.
   * Emits `ConfigurationChanged` when the reload writes the cache.
   */
  reloadAfterSettingsUpdate() {
    return __async(this, null, function* () {
      if (this.closed) {
        return;
      }
      const featureKeys = this.listFeatureKeys();
      const sdkContext = toSdkContext(this.context);
      if (sdkContext.id === void 0 || sdkContext.id === null || sdkContext.id === "") {
        return;
      }
      try {
        yield this.loadFlags(featureKeys);
        if (!this.closed) {
          this.events.emit(webSdk.ProviderEvents.ConfigurationChanged, { flagsChanged: featureKeys });
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        writeLog(void 0, LogMessages.SETTINGS_RELOAD_FAILED.level, LogMessages.SETTINGS_RELOAD_FAILED.message(detail));
      }
    });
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
  resolveBooleanEvaluation(flagKey, defaultValue, context, logger) {
    const { featureKey, variableKey } = parseFlagKey(flagKey);
    const missingUser = this.targetingKeyMissingDetails(featureKey, defaultValue, context, logger);
    if (missingUser) {
      return missingUser;
    }
    const cached = this.readCache(featureKey, logger);
    if (!cached) {
      return { value: defaultValue, reason: webSdk.StandardResolutionReasons.DEFAULT };
    }
    if (!variableKey) {
      return withFlagMetadata(cached.flag, {
        value: cached.enabled,
        reason: cached.enabled ? webSdk.StandardResolutionReasons.TARGETING_MATCH : webSdk.StandardResolutionReasons.DISABLED
      });
    }
    const typed = this.readTypedVariable(featureKey, variableKey, ["boolean" /* BOOLEAN */], logger, cached);
    if (typed.typeMismatch) {
      this.logTypeMismatch(logger, variableKey, "boolean");
      return withFlagMetadata(cached.flag, { value: defaultValue, reason: webSdk.StandardResolutionReasons.DEFAULT });
    }
    if (!typed.variable || typeof typed.variable.value !== "boolean") {
      if (typed.variable) {
        this.logTypeMismatch(logger, variableKey, "boolean");
      } else {
        writeLog(logger, LogMessages.FEATURE_NOT_FOUND.level, LogMessages.FEATURE_NOT_FOUND.message(variableKey));
      }
      return withFlagMetadata(cached.flag, { value: defaultValue, reason: webSdk.StandardResolutionReasons.DEFAULT });
    }
    return withFlagMetadata(cached.flag, {
      value: typed.variable.value,
      reason: webSdk.StandardResolutionReasons.TARGETING_MATCH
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
  resolveStringEvaluation(flagKey, defaultValue, context, logger) {
    const { featureKey, variableKey } = parseFlagKey(flagKey);
    const missingUser = this.targetingKeyMissingDetails(featureKey, defaultValue, context, logger);
    if (missingUser) {
      return missingUser;
    }
    if (!variableKey) {
      this.logParseError(logger, flagKey, "string");
      return { value: defaultValue, reason: webSdk.StandardResolutionReasons.DEFAULT };
    }
    const result = this.readTypedVariable(featureKey, variableKey, ["string" /* STRING */], logger);
    if (result.typeMismatch) {
      this.logTypeMismatch(logger, variableKey, "string");
      return withFlagMetadata(result.flag, { value: defaultValue, reason: webSdk.StandardResolutionReasons.DEFAULT });
    }
    if (!result.variable || typeof result.variable.value !== "string") {
      if (result.variable) {
        this.logTypeMismatch(logger, variableKey, "string");
      } else if (result.flag) {
        writeLog(logger, LogMessages.FEATURE_NOT_FOUND.level, LogMessages.FEATURE_NOT_FOUND.message(variableKey));
      }
      return withFlagMetadata(result.flag, { value: defaultValue, reason: webSdk.StandardResolutionReasons.DEFAULT });
    }
    return withFlagMetadata(result.flag, {
      value: result.variable.value,
      reason: webSdk.StandardResolutionReasons.TARGETING_MATCH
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
  resolveNumberEvaluation(flagKey, defaultValue, context, logger) {
    const { featureKey, variableKey } = parseFlagKey(flagKey);
    const missingUser = this.targetingKeyMissingDetails(featureKey, defaultValue, context, logger);
    if (missingUser) {
      return missingUser;
    }
    if (!variableKey) {
      this.logParseError(logger, flagKey, "number");
      return { value: defaultValue, reason: webSdk.StandardResolutionReasons.DEFAULT };
    }
    const result = this.readTypedVariable(
      featureKey,
      variableKey,
      ["integer" /* INTEGER */, "double" /* DOUBLE */, "float" /* FLOAT */, "number" /* NUMBER */],
      logger
    );
    if (result.typeMismatch) {
      this.logTypeMismatch(logger, variableKey, "number");
      return withFlagMetadata(result.flag, { value: defaultValue, reason: webSdk.StandardResolutionReasons.DEFAULT });
    }
    if (!result.variable || typeof result.variable.value !== "number") {
      if (result.variable) {
        this.logTypeMismatch(logger, variableKey, "number");
      } else if (result.flag) {
        writeLog(logger, LogMessages.FEATURE_NOT_FOUND.level, LogMessages.FEATURE_NOT_FOUND.message(variableKey));
      }
      return withFlagMetadata(result.flag, { value: defaultValue, reason: webSdk.StandardResolutionReasons.DEFAULT });
    }
    return withFlagMetadata(result.flag, {
      value: result.variable.value,
      reason: webSdk.StandardResolutionReasons.TARGETING_MATCH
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
  resolveObjectEvaluation(flagKey, defaultValue, context, logger) {
    const { featureKey, variableKey } = parseFlagKey(flagKey);
    const missingUser = this.targetingKeyMissingDetails(featureKey, defaultValue, context, logger);
    if (missingUser) {
      return missingUser;
    }
    const cached = this.readCache(featureKey, logger);
    if (!cached) {
      return { value: defaultValue, reason: webSdk.StandardResolutionReasons.DEFAULT };
    }
    if (!variableKey) {
      return withFlagMetadata(cached.flag, {
        value: cached.variables.map((variable2) => {
          var _a, _b, _c;
          return {
            id: (_a = variable2.id) != null ? _a : null,
            key: (_b = variable2.key) != null ? _b : null,
            type: (_c = variable2.type) != null ? _c : null,
            value: toJsonValue(variable2.value)
          };
        }),
        reason: webSdk.StandardResolutionReasons.TARGETING_MATCH
      });
    }
    const typed = this.readTypedVariable(featureKey, variableKey, ["json" /* JSON */], logger, cached);
    if (typed.typeMismatch) {
      this.logTypeMismatch(logger, variableKey, "object");
      return withFlagMetadata(cached.flag, { value: defaultValue, reason: webSdk.StandardResolutionReasons.DEFAULT });
    }
    if (!typed.variable) {
      writeLog(logger, LogMessages.FEATURE_NOT_FOUND.level, LogMessages.FEATURE_NOT_FOUND.message(variableKey));
      return withFlagMetadata(cached.flag, { value: defaultValue, reason: webSdk.StandardResolutionReasons.DEFAULT });
    }
    const variable = typed.variable;
    const value = toJsonValue(variable.value);
    if (value === null && variable.value !== null) {
      writeLog(
        logger,
        LogMessages.INVALID_JSON_VARIABLE.level,
        LogMessages.INVALID_JSON_VARIABLE.message(variableKey, featureKey)
      );
      return withFlagMetadata(cached.flag, {
        value: defaultValue,
        reason: webSdk.StandardResolutionReasons.ERROR,
        errorCode: webSdk.ErrorCode.TYPE_MISMATCH,
        errorMessage: LogMessages.INVALID_JSON_VARIABLE_ERROR.message(variableKey)
      });
    }
    return withFlagMetadata(cached.flag, {
      value,
      reason: webSdk.StandardResolutionReasons.TARGETING_MATCH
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
  track(trackingEventName, context, trackingEventDetails) {
    if (typeof this.client.trackEvent !== "function") {
      return;
    }
    const _a = trackingEventDetails != null ? trackingEventDetails : {}, { value } = _a, rest = __objRest(_a, ["value"]);
    const eventProperties = __spreadValues({}, rest);
    if (value !== void 0) {
      eventProperties.value = value;
    }
    const result = this.client.trackEvent(trackingEventName, toSdkContext(context), eventProperties);
    if (result && typeof result.then === "function") {
      void result.catch((error) => {
        const detail = error instanceof Error ? error.message : String(error);
        writeLog(
          void 0,
          LogMessages.TRACK_EVENT_FAILED.level,
          LogMessages.TRACK_EVENT_FAILED.message(trackingEventName, detail)
        );
      });
    }
  }
  /**
   * When neither the evaluation context nor the provider context has a user id,
   * logs `TARGETING_KEY_MISSING` and returns OpenFeature ERROR details (same default
   * value). Otherwise returns undefined so the caller continues normal evaluation.
   */
  targetingKeyMissingDetails(flagKey, defaultValue, context, logger) {
    if (hasUserId(context) || hasUserId(this.context)) {
      return void 0;
    }
    const errorMessage = LogMessages.TARGETING_KEY_MISSING.message(flagKey);
    writeLog(logger, LogMessages.TARGETING_KEY_MISSING.level, errorMessage);
    return {
      value: defaultValue,
      reason: webSdk.StandardResolutionReasons.ERROR,
      errorCode: webSdk.ErrorCode.TARGETING_KEY_MISSING,
      errorMessage
    };
  }
  /** Logs when a variable exists but is the wrong type for this read (return value stays DEFAULT). */
  logTypeMismatch(logger, variableKey, expected) {
    writeLog(logger, LogMessages.TYPE_MISMATCH.level, LogMessages.TYPE_MISMATCH.message(variableKey, expected));
  }
  /** Logs when string/number is read without `feature.variable` (return value stays DEFAULT). */
  logParseError(logger, flagKey, expected) {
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
  readTypedVariable(featureKey, variableKey, types, logger, cachedFlag) {
    if (!variableKey) {
      return {};
    }
    const cached = cachedFlag != null ? cachedFlag : this.readCache(featureKey, logger);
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
      variable: byKey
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
  readCache(flagKey, logger) {
    const cached = this.cache.get(flagKey);
    if (cached) {
      this.exposeCachedFlag(cached, flagKey, logger);
      return cached;
    }
    if (!this.isFeatureAllowed(flagKey)) {
      writeLog(logger, LogMessages.FEATURE_NOT_FOUND.level, LogMessages.FEATURE_NOT_FOUND.message(flagKey));
      return void 0;
    }
    if (this.activeLoadGeneration !== null && this.activeLoadGeneration === this.cacheGeneration) {
      this.deferredExposures.add(flagKey);
      return void 0;
    }
    writeLog(logger, LogMessages.FEATURE_NOT_FOUND.level, LogMessages.FEATURE_NOT_FOUND.message(flagKey));
    return void 0;
  }
  /**
   * Sends deferred visitor exposure for a cached flag without blocking the sync read.
   * No-ops when the SDK Flag has no `exposeResult`.
   *
   * @param cached - Cached flag entry
   * @param flagKey - Feature key (for logs)
   * @param logger - OpenFeature logger
   */
  exposeCachedFlag(cached, flagKey, logger) {
    var _a;
    if (typeof ((_a = cached.flag) == null ? void 0 : _a.exposeResult) !== "function") {
      return;
    }
    try {
      const result = cached.flag.exposeResult();
      if (result && typeof result.then === "function") {
        const tracked = result.catch((error) => {
          const detail = error instanceof Error ? error.message : String(error);
          writeLog(
            logger,
            LogMessages.EXPOSE_RESULT_FAILED.level,
            LogMessages.EXPOSE_RESULT_FAILED.message(flagKey, detail)
          );
        }).finally(() => {
          this.pendingExposes.delete(tracked);
        });
        this.pendingExposes.add(tracked);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      writeLog(
        logger,
        LogMessages.EXPOSE_RESULT_FAILED.level,
        LogMessages.EXPOSE_RESULT_FAILED.message(flagKey, detail)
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
  loadFlags(featureKeys, logger) {
    return __async(this, null, function* () {
      const generationAtStart = ++this.cacheGeneration;
      const signatureAtStart = targetingSignature(this.context);
      this.activeLoadGeneration = generationAtStart;
      this.deferredExposures.clear();
      const sdkContext = toSdkContext(this.context);
      if (sdkContext.id === void 0 || sdkContext.id === null || sdkContext.id === "") {
        if (this.activeLoadGeneration === generationAtStart) {
          this.activeLoadGeneration = null;
        }
        return;
      }
      if (this.isLoadCurrent(generationAtStart, signatureAtStart)) {
        this.cache = /* @__PURE__ */ new Map();
      }
      const loaded = yield this.loadFlagsViaFetch(featureKeys, sdkContext, logger);
      if (!this.isLoadCurrent(generationAtStart, signatureAtStart)) {
        return;
      }
      this.cache = loaded;
      this.flushDeferredExposures(logger);
      this.activeLoadGeneration = null;
    });
  }
  /**
   * Sends impressions for flags that were read while this load still had an empty cache.
   * Only keys present in the new cache are exposed; missing keys stay silent.
   */
  flushDeferredExposures(logger) {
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
  loadFlagsViaFetch(featureKeys, sdkContext, logger) {
    return __async(this, null, function* () {
      var _a, _b;
      const loaded = /* @__PURE__ */ new Map();
      if (featureKeys.length === 0) {
        return loaded;
      }
      try {
        const flags = yield this.client.fetchFlags(featureKeys, sdkContext);
        const settingsKeys = new Set(readFeatureKeysFromSettings(this.client.settings));
        for (const featureKey of featureKeys) {
          const flag = flags == null ? void 0 : flags[featureKey];
          if (!flag) {
            continue;
          }
          if (!settingsKeys.has(featureKey)) {
            continue;
          }
          loaded.set(featureKey, {
            enabled: flag.isEnabled() === true,
            variables: ((_b = (_a = flag.getVariables) == null ? void 0 : _a.call(flag)) != null ? _b : []).map(readVariable),
            flag
          });
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        for (const featureKey of featureKeys) {
          writeLog(
            logger,
            LogMessages.FLAG_LOAD_FAILED.level,
            LogMessages.FLAG_LOAD_FAILED.message(featureKey, detail)
          );
        }
      }
      return loaded;
    });
  }
  /**
   * True when this in-flight load still belongs to the current generation and user.
   * False means a newer reload (or a different targeting signature) won the race —
   * so this load must not write the cache.
   *
   * @param generationAtStart - `cacheGeneration` when the load began
   * @param signatureAtStart - Targeting signature when the load began
   */
  isLoadCurrent(generationAtStart, signatureAtStart) {
    return this.cacheGeneration === generationAtStart && targetingSignature(this.context) === signatureAtStart;
  }
  /**
   * Whether `featureKeys` allows this flag to be treated as loadable.
   * No allowlist configured → everything is allowed (still only loaded at init / context change).
   *
   * @param flagKey - Feature key
   */
  isFeatureAllowed(flagKey) {
    if (this.configuredFeatureKeys === void 0) {
      return true;
    }
    return this.configuredFeatureKeys.includes(flagKey);
  }
  /**
   * Keys for the next full reload:
   * the configured allowlist copy, or every key discovered on client settings.
   */
  listFeatureKeys() {
    if (this.configuredFeatureKeys !== void 0) {
      return this.configuredFeatureKeys.slice();
    }
    return readFeatureKeysFromSettings(this.client.settings);
  }
};

exports.WingifyProvider = WingifyProvider;
//# sourceMappingURL=index.js.map
//# sourceMappingURL=index.js.map