## Wingify OpenFeature Provider JavaScript

[![npm version](https://badge.fury.io/js/wingify-openfeature-provider-js.svg)](https://www.npmjs.com/package/wingify-openfeature-provider-js)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](http://www.apache.org/licenses/LICENSE-2.0)

### Requirements

- A modern browser (or bundler target)
- `@openfeature/web-sdk` 1.10+
- `wingify-fme-node-sdk` 1.85.0+ (Wingify client from `init()`)

### Installation

```bash
# via npm
npm install wingify-openfeature-provider-js @openfeature/web-sdk wingify-fme-node-sdk --save

# via yarn
yarn add wingify-openfeature-provider-js @openfeature/web-sdk wingify-fme-node-sdk
```

You can import the provider in two ways:

```js
// CommonJS
const { WingifyProvider } = require('wingify-openfeature-provider-js');

// ESM / TypeScript
import { WingifyProvider, type WingifyProviderOptions } from 'wingify-openfeature-provider-js';
```

### Example

```javascript
import { OpenFeature } from '@openfeature/web-sdk';
import { init } from 'wingify-fme-node-sdk';
import { WingifyProvider } from 'wingify-openfeature-provider-js';

async function start() {
  const wingifyClient = await init({
    sdkKey: '<enter-sdk-key-here>',
    accountId: '<account-id>',
  });

  const provider = new WingifyProvider(wingifyClient);
  await OpenFeature.setProviderAndWait(provider);

  // User id is required. Without it, flags are not loaded and you get defaults.
  await OpenFeature.setContext({
    targetingKey: 'unique-user-id',
  });

  const client = OpenFeature.getClient();

  // Feature on/off — flag key is the feature key only
  console.log('BOOLEAN', client.getBooleanValue('unique-feature-key', false));

  // Details include reason + flagMetadata (sessionId, uuid)
  const details = client.getBooleanDetails('unique-feature-key', false);
  console.log('DETAILS', details.reason, details.flagMetadata);

  // Named variables — encode as feature.variable on the flag key (per-read; does not leak)
  console.log('BOOLEAN VARIABLE', client.getBooleanValue('unique-feature-key.boolean_variable', false));
  console.log('STRING', client.getStringValue('unique-feature-key.string-variable', ''));
  console.log('NUMERIC', client.getNumberValue('unique-feature-key.number-variable', 10));
  console.log('FLOAT', client.getNumberValue('unique-feature-key.float-variable', 10.0));
  console.log('JSON', client.getObjectValue('unique-feature-key.json-variable', {}));

  // All variables on the feature (no `.variable` part)
  console.log('ALL VARIABLES', client.getObjectValue('unique-feature-key', []));
}

start();
```

Browser flag reads are synchronous. Wait for `setProviderAndWait` and `setContext` before reading flags.

**User id is required.** Set `targetingKey`, or `id`, or `user.id`. Without a user id, the provider skips `fetchFlags` and returns your default values.

The Wingify client from `init()` must support `fetchFlags` (deferred visitor exposure). Flags are evaluated on load; impressions are sent when you read a flag.

Flag rules:

- Boolean **without** `.variable` → feature on/off.
- Boolean **`feature.variable`** → that boolean **variable** (not on/off). If the variable is missing, you get the default.
- String / number need `feature.variable`. Without the variable part you get the default.
- Object **`feature.variable`** → that JSON variable. Object **without** `.variable` → all variables on the feature.

### Reading a variable (`feature.variable`)

The browser OpenFeature SDK has **no per-call context**. Put the Wingify variable API name in the flag key after the feature key, separated by `.`:

```js
await OpenFeature.setContext({ targetingKey: 'unique-user-id' });

// on/off
client.getBooleanValue('unique-feature-key', false);

// string variable — does not change later on/off reads
client.getStringValue('unique-feature-key.string-variable', '');
client.getBooleanValue('unique-feature-key', false); // still on/off
```

Do **not** put the variable name in `setContext`. A leftover context `key` is ignored for evaluation (and never sent to Wingify).

### setContext shape

Pass a context object to `OpenFeature.setContext(...)`. Useful fields:

```ts
{
  // User id — give at least one (required for flag loads / track)
  targetingKey?: string;     // preferred
  id?: string;               // alternate
  user?: { id?: string };    // alternate

  // Pass these yourself when you need them
  customVariables?: Record<string, string | number | boolean>;

  // Any other Wingify SDK context fields pass through as-is
  hasConsented?: boolean;
  userAgent?: string;
  ipAddress?: string;
  sessionId?: number;
  // ...
}
```

Examples:

```js
// Minimum
await OpenFeature.setContext({ targetingKey: 'unique-user-id' });

// Same user id via user.id
await OpenFeature.setContext({ user: { id: 'unique-user-id' } });

// User + custom variables
await OpenFeature.setContext({
  targetingKey: 'unique-user-id',
  customVariables: { plan: 'gold' },
});
```

What Wingify receives for the custom variables example:

```js
{
  id: 'unique-user-id',
  customVariables: { plan: 'gold' },
}
```

OpenFeature has no `setAttribute` API. Put targeting attrs in `customVariables` on `setContext` — leftover top-level fields are no longer moved into `customVariables` for you.

### featureKeys

To load only some features, pass `WingifyProviderOptions`:

```ts
const options: WingifyProviderOptions = { featureKeys: ['unique-feature-key'] };
new WingifyProvider(wingifyClient, options);
```

- Omit `featureKeys` to load every feature present on the client.
- Pass `featureKeys: []` to load none.
- With a non-empty list, other feature keys are never fetched (including on a later cache miss).

### trackEvent

`client.track(...)` sends a custom event to Wingify (`trackEvent`).

1. Create the event (and its properties) first in Wingify **Data Platform → Events**.
2. Set user context with `setContext` before `track`.
3. The 2nd argument is **event properties** only (not the user).

```javascript
await OpenFeature.setContext({
  targetingKey: 'unique-user-id',
});

const client = OpenFeature.getClient();
client.track('event-name', { value: 1, currency: 'USD' });
```

| OpenFeature | Wingify |
| --- | --- |
| 1st arg (`event-name`) | event name |
| user from `setContext` | user context (`id`) |
| 2nd arg object | event properties |

Event name and property keys must match the event in the Wingify dashboard.

### Flag metadata

When a Wingify flag is loaded, resolution details include `flagMetadata`:

| Key | Type | Source |
| --- | --- | --- |
| `sessionId` | number | `flag.getSessionId()` |
| `uuid` | string | `flag.getUUID()` |

Use the `get*Details` APIs (not only `get*Value`) to read it:

```js
const details = client.getBooleanDetails('unique-feature-key', false);
console.log(details.flagMetadata);
// { sessionId: 1700000000, uuid: '...' }
```

Cache miss / flag not loaded returns no flag metadata. Browser reads are synchronous — no `await` on `get*Details`.

### Scripts

1. Build - compile typescript

```
npm run build
```

2. Test - unit tests for the provider flow

```
npm test
```

3. Prettier - beautify code

```
npm run prettier
```

### Contributing

Please go through our [contributing guidelines](CONTRIBUTING.md)

### Code of Conduct

[Code of Conduct](CODE_OF_CONDUCT.md)

### License

[Apache License, Version 2.0](LICENSE)

Copyright 2026 Wingify Software Pvt. Ltd.
