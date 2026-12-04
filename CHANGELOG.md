# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-04

### Added

- First release of the Wingify OpenFeature Provider for JavaScript (`wingify-openfeature-provider-js`).
- `WingifyProvider` connects the OpenFeature Web SDK to an already-initialized Wingify client from `wingify-fme-node-sdk`.
- Flag reads use `fetchFlags` and send impressions on read (`exposeResult`).
- Variable reads use a `feature.variable` flag key. Object reads without a variable return every variable on the feature.
- `client.track(...)` forwards to Wingify `trackEvent`.
- Resolution details include `flagMetadata` (`sessionId`, `uuid`) when the Wingify flag exposes them.

