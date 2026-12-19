---
name: doimus-plugin-troubleshooting
description: Diagnose a Doimus plugin — symptom-to-cause fixes for installs, device registration, controls, cameras and notifications, plus a catalog of real traps found across the plugin fleet.
version: 1.1.0
tags: [doimus, plugin, troubleshooting, debugging, pitfalls]
---

# Troubleshooting a Doimus plugin

Most plugin bugs are one of a dozen failure modes. This is the lookup table, the
tools to confirm the cause, and the real traps that have already cost the fleet time.

## Fast triage

1. **Read the plugin's own logs.** The hub streams `plugin_log` over the WebSocket;
   the log line usually names the cause (auth failure, HTTP status, a thrown error).
2. **Is the process even running?** `GET /api/v1/plugins/:id/health` → status,
   crash count, memory. A plugin in `error` is crash-looping (backoff 5 s → 120 s).
3. **Did it register anything?** If `device_count` is 0, the problem is in `start()`
   (config or discovery), not in the UI.
4. **Can the hub reach it?** `POST /api/v1/devices/:id/set` returns
   `unknown state key` for a capability you forgot, and 4xx for anything else.
5. **Reproduce without the hub.** Copy the integration test / fake transport and
   drive the same code path — a unit test isolates plugin logic from plumbing.

## Symptom → cause → fix

| Symptom | Most likely cause | Fix |
|---|---|---|
| Installed, but no devices appear | Missing `setConfig` — new config silently ignored | Implement `setConfig` (create-plugin → Entry Point) |
| " " | `start()` returns early on unconfigured/invalid config | Validate and **log an error** naming the missing field |
| " " | Discovery threw and was swallowed | Log the discovery error; retry on the next poll |
| Config changes have no effect | No `setConfig` | Same as above |
| Control taps do nothing, log shows `unknown state key` | Row/key not in the device's `capabilities` | Add the key to `capabilities` and handle it in `onCommand` |
| Control taps do nothing, no error | `onCommand` handler not registered, or key mismatch | Register in `start()`; log unknown keys at `debug` |
| Install fails | Invalid permission string in `doimus.permissions` | Use only `voice`/`notifications`/`location`/`camera`/`storage` |
| Custom device UI never appears | Invalid `metadata.ui` row type → descriptor dropped silently | Use only `toggle`/`value`/`stepper`/`slider`/`segment`/`button`; check `slider` has `min`/`max` |
| Device renders as a generic sensor | Unrecognised/misspelled `type` | Use an exact type name; the app coerces unknowns to `sensor` |
| Activity timeline always empty | Continuous keys not opted in | Declare them in `metadata.activity` (object form) |
| Password visible in plain text in the config form | A secret field missing `"format": "password"` or `"type": "secret"` | Add either one — the app masks it and the hub redacts it (`email`/`ipv4`/`textarea`/`text` are inert) |
| Required field silently ignored | Only fields visible under `showWhen` are enforced; fields inside arrays and legacy JS conditions are exempt by design | Check the field's visibility and validate in `start()` and log |
| Notification never arrives | `getPushToken()` called without `notifications` | Declare the permission; check the phone registered a token |
| Camera preview blank | Frame > 512 KB, or not a `Buffer` | Scale/subsample; pass a Buffer, not base64 |
| Camera frames 403/no-op with `permission_denied` | Missing `camera` permission | Declare `camera` |
| Live view never stops, battery drains | Not handling `{ event: "stream_idle" }` | Tear down on `stream_idle` and `disconnect` in `onCommand` |
| Plugin process won't exit / restarts constantly | A timer not `unref()`'d | `unref()` every `setTimeout`/`setInterval` |
| " " | Crash loop | Read the error log; the hub backs off 5 s → 120 s |
| " " | Auth failure hot-looping | Stop polling and `reportWarning` — the hub won't restart you out of it |
| Start refused after editing files | Integrity hash over `package.json` + `main` | Reinstall or restart cleanly |
| A state key never reaches the app | It was filtered on ingest | Avoid `_` prefix and the noise keys (`model`, `serial`, …) |
| Device disappears from the app | Unstable device id (random/time/fingerprint) | Derive from serial/MAC/cloud id |

## Debug toolkit

| What | Where |
|---|---|
| Live plugin logs | WebSocket `plugin_log` event (and the app's plugin screen) |
| Status, crash count, memory, co-tenants | `GET /api/v1/plugins/:id/health` |
| Fleet memory in Prometheus form | `GET /metrics` (`doimus_plugin_process_rss_bytes`) |
| The config form the app will render | `GET /api/v1/plugins/:id/config-schema` |
| Schema lint (local CLI) | `cd doimus-core && make schema-lint` |
| Install | `POST /api/v1/plugins/install` `{package, repository, config}` |
| Update / rollback / restart | `PUT /plugins/:id/update`, `POST /plugins/:id/rollback`, `POST /plugins/:id/restart` |
| Change config | `PATCH /plugins/:id/config` — pushes `set_config` live, restarts only if that fails |

Reading the logs is not optional: `uncaughtException` exits the process (backoff
restart) and `unhandledRejection` is reported but survivable, so the reported error
is usually the whole story.

## Fleet traps catalog

Real bugs from the sibling repos. They are the hazard for anyone copying that
pattern, and each one has a rule worth internalising.

| Trap | Where | What happens | Rule |
|---|---|---|---|
| Helper hoisted out of `start()` but reading a variable declared inside it | `doimus-ble-presence/index.js:54` vs `:96` | `runScanCycle` reads `debugEnabled` before it exists → `ReferenceError` on every scan, caught and logged as "Scan failed" — the plugin never reports presence | Pass dependencies as arguments; don't close over `start()` locals from module scope |
| Cache dir on `process.cwd()` | `doimus-zwave/index.js:283` | Driver cache lands wherever the process started | Use `DOIMUS_DATA` |
| Re-auth on every start, never persisted | `doimus-tradfri/index.js:90` | `{identity, psk}` re-derived each start, consuming gateway identity slots | Persist the credential under `DOIMUS_DATA` after pairing |
| Device id from a content fingerprint | `doimus-esphome/index.js:99` | `sha256(entity ids)` prefix → adding one entity re-registers every device under new ids, orphaning the old ones | Ids must come from stable hardware identity only |
| `/tmp` fallback for persistence | `doimus-tuya/src/cloud/appsession.js:22` | `DOIMUS_DATA \|\| "/tmp"` — the hub sweeps `/tmp/doimus-*`, so the cache is lost and the user must re-link | `DOIMUS_DATA \|\| ~/.doimus`, never `/tmp` |
| Rotated token only in memory | `doimus-ring/index.js:776` | Refresh-token rotation isn't persisted → a restart resurrects a dead token and re-trips the breaker | Persist a rotated credential, or ask the hub to own it (recipe 3) |
| Expiry computed but never read | `doimus-cloudedge/CloudEdgeClient.js:52` | `tokenExpiry` set, never consulted → no proactive refresh | If you compute an expiry, use it; otherwise delete it |
| Exact-string topic match | `doimus-mqtt/index.js:117` | `if (sub.topic !== topic) continue` — wildcard subscriptions never map to a device | Subscribe to exact topics or parse the topic into a key |
| Single-page device list | `doimus-airmega/iocare.js:212` | `pageSize=100`, no pagination loop → accounts over 100 devices lose the rest | Loop until exhausted |
| Timers not `unref()`'d | `doimus-ariston-heater/index.js:408,687` | `retryTimer`/`refreshTimer` keep the process alive | `unref()` every timer |
| No retry after a failed auth | `doimus-broadlink-rm/index.js:68` | A single auth miss logs `online: false` and never retries until restart | Retry with backoff, or surface a warning |
| 115-line HTTP helper copy-pasted 4× | `hue`, `bold`, `airmega`, `ariston-heater` | Four byte-identical `http.js` files drift over time | Take the canonical copy from `plugin-recipes`; don't fork your own |
| FFmpeg/relay kept alive by a vanished viewer | camera plugins without `stream_idle` handling | A client that disappears leaves the relay running and a battery camera awake | Tear down on `{event:"stream_idle"}` |
| `onCommand` handler left attached while stopped | `doimus-tapo-kasa/index.js:1626` | The old handler can receive commands between `stop()` and the next `start()` | Keep and call the `onCommand` disposer in `stop()` |

## Verifying a fix

For a plugin, "fixed" means the **user-visible outcome** changed, not that tests pass:

1. Reinstall/restart the plugin on the hub.
2. Re-read the logs after the restart — a fix that removes an error line is confirmed
   there (and a benign condition logged at `error` is itself a defect to clean up).
3. Exercise the real gesture: toggle the control, see the state change, watch the
   device physically respond where safe.
4. Add the unit test that pins the behaviour, so it can't regress.

State plainly what you could not verify (no hardware, no phone) rather than implying
it works.
