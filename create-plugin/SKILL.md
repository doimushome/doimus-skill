---
name: doimus-create-plugin
description: Build a native Doimus smart home plugin from scratch — the hub plugin API, device/state contract, permissions, first-run setup and OAuth hooks, device UI descriptors, lifecycle, and memory guidance.
version: 2.4.0
tags: [doimus, plugin, sdk, native, nodejs]
---

# Create a Doimus Plugin

Build a native Doimus plugin — a lightweight Node.js module that talks to hardware
and registers devices with the hub.

## Start here

1. **Copy the scaffold** — don't type the skeleton by hand:

   ```bash
   cp -r create-plugin/templates/native-plugin ../doimus-mydevice
   cd ../doimus-mydevice && npm test
   ```

   It is the minimum a plugin repo needs, already following the lifecycle rules
   below. See [`templates/README.md`](./templates/README.md).

2. **Pick your transport** — `plugin-recipes` has a copy-from-a-real-plugin recipe
   per integration style (LAN HTTP, cloud REST/OAuth, first-run credential
   bootstrap, MQTT, BLE, Zigbee/Z-Wave, camera, LAN discovery, meter).

3. **Prove and ship it** — `plugin-test-and-ship` covers the `node:test` suite, the
   CI workflow, and the registry submission.

4. **When it breaks** — `plugin-troubleshooting` is a symptom → cause → fix table
   plus a catalog of traps that have actually bitten the fleet.

The runtime internals (protocol, sandbox, lifecycle) are specified in the hub's
[`PLUGIN.md`](https://github.com/doimushome/doimus-core/blob/main/PLUGIN.md) — use
this skill for authoring and that file for runtime internals.

## Project Structure

The ten files a plugin repo needs, and what each one is for, are listed in
[`templates/README.md`](./templates/README.md).

## package.json

```json
{
  "name": "doimus-foo",
  "version": "1.0.0",
  "description": "Doimus plugin for Foo devices",
  "license": "MIT",
  "main": "index.js",
  "doimus": {
    "type": "native",
    "test_action": "testConfig"
  },
  "scripts": { "test": "node --test test/*.test.js" }
}
```

| `doimus` key | Meaning |
|---|---|
| `type: "native"` | **Convention marker only.** There is a single runtime; the hub never reads this key. Keep it for consistency and for the registry's requirements. |
| `permissions: [...]` | Capability allowlist (see [Permissions](#permissions)). |
| `test_action: "testConfig"` | Names the action the app runs through the hub after every config save, showing the result before it closes the sheet. See [Declaring a connection test](#declaring-a-connection-test). |
| `host: "shared"` | Opt into co-hosting (see [Memory and Co-hosting](#memory-and-co-hosting)). |
| `oauth: {...}` | Hub-brokered OAuth provider descriptor (see [OAuth through the hub](#oauth-through-the-hub)). |
| `setup: {...}` | First-run setup page descriptor (see [First-run setup](#first-run-setup)). |
| `actions: [...]` | Actions the app can offer generically — e.g. a device-scoped **Refresh** (see [Declaring plugin actions](#declaring-plugin-actions)). |

- **Naming**: use unscoped `doimus-<name>`. The registry `id` is the directory the
  hub clones into and must match `^[a-z0-9][a-z0-9-]*$` — a scoped name like
  `@doimus/ring` is accepted by npm but is **not** a valid registry id.
- **Version**: start at `1.0.0`.
- **Commit a `package-lock.json`** if you ship tests — CI uses `npm ci`.

## Entry Point

```javascript
module.exports = {
  start(config, api) {
    // config = user settings from config.schema.json, plus an injected hub_id
    // api = plugin API object (see Plugin API)
  },
  setConfig(config) {
    // Called when the user saves new config in the app.
  },
  stop() {
    // Cleanup connections, intervals, timers
  },
};
```

`start` is required — a module without it is reported as "does not export a
start() function" and never runs. `setConfig` and `stop` are optional but you
almost always want both.

### setConfig(config) — required in practice

When the user saves new config, the hub sends a `set_config` message; the runner
updates its copy of the config and calls `pluginInstance.setConfig(config)`.

**If your plugin does not implement `setConfig`, the new config is silently
ignored** — the plugin keeps running with the original settings. This is the most
common cause of "plugin installed but no devices appear" after entering credentials.

The standard pattern saves the `api` reference during `start()` and re-initialises:

```javascript
let savedApi = null;

module.exports = {
  start(config, api) {
    savedApi = api;
    // ... normal initialization
  },
  setConfig(config) {
    const api = savedApi;
    if (!api) return;
    this.stop();
    this.start(config, api);
  },
  stop() {
    // ... cleanup
    savedApi = null;
  },
};
```

Plugins holding long-lived connections must tear them down in `stop()` before
re-initialising. An `async start()` needs an `async setConfig()`.

## Permissions

Declare the capabilities you need in the `doimus` block:

```json
{ "doimus": { "type": "native", "permissions": ["camera", "notifications"] } }
```

**Allowlist** (the only valid values): `voice`, `notifications`, `location`,
`camera`, `storage`, `devices:read`, `devices:write`, `devices:virtual`. An
unknown key **fails the whole install**.

**Enforcement is exact, and subtle:**

- A plugin that declares **nothing** — or declares **`[]`** — is treated as legacy
  and is **unrestricted**. An empty array and an omitted key behave identically.
- A plugin that declares a **non-empty** list is scoped to exactly those keys;
  calling anything outside the scope logs a `permission_denied` warning and the
  call no-ops.

So declare only the capabilities you actually need — but note that `[]` buys you
nothing, it is the same as omitting the block.

| Permission | Gates |
|---|---|
| `camera` | `api.sendMjpegFrame`, `api.updateDeviceImage`, `api.sendWebrtcSignaling` |
| `devices:read` | `api.subscribeDeviceEvents` — the event fan-out plus the `device_snapshot` it answers with |
| `devices:write` | `api.setDeviceValue` (commands to foreign devices), and `updateDeviceState` aimed at a device you do not own |
| `devices:virtual` | `api.registerDevice({ …, metadata: { virtual: true } })` — publishing computed devices |
| `voice`, `location`, `storage`, `notifications` | Reserved — no API is gated by these today |

**What the app actually asks the user for.** Permissions are per-plugin; the hub
resolves each key to a label/description and the app shows an informational dialog
at install, then requests the OS permission on first use. In practice only `voice`
(microphone) triggers a real OS prompt; `notifications` is handled by the push
settings screen; `camera`/`location` declared as plugin permissions do not open an
OS dialog, and iOS reports `camera` as denied. Declare them for correctness and
future-proofing, not as a guarantee of an OS prompt.

### Handling voice commands

A plugin that declares `voice` receives transcribed speech as a command with the
special key `"voice"`:

```javascript
api.registerDevice({
  id: "assistant-main",
  name: "AI Assistant",
  type: "ai_assistant",     // makes the app render mic controls
  capabilities: ["on", "voice"],
  state: { on: true },
});

api.onCommand((deviceId, key, value) => {
  if (key === "voice") handleVoiceCommand(value); // value = "turn on the lights"
});
```

The device must be registered with `type: "ai_assistant"` **and** declare `voice`
in its capabilities — a key the device does not declare is rejected by the hub
with `unknown state key`, so the command never arrives. Reply by pushing
`{ response: "Done" }`; the app shows and speaks it.

## Plugin API

The object passed as `start(config, api)` has exactly these 15 members. Nothing
else is provided — there is **no storage API, no timer helper, no HTTP helper, no
TTS/STT API**. Use Node builtins.

| Member | What it does |
|---|---|
| `registerDevice({ id, name, type, capabilities, state, metadata? })` | Register (or upsert) a device. Call once per device in `start()`. `metadata: { virtual: true }` publishes a computed device instead of hardware — requires `devices:virtual`. |
| `updateDeviceState(deviceId, { key: value, ... })` | Push state device → hub. Triggers UI, automations and timeline entries. Own devices only unless you hold `devices:write`. |
| `onCommand((deviceId, key, value) => {})` | Receive app commands. **Returns a disposer** — call it in `stop()`. |
| `onAction((action, params) => result)` | Handle hub actions (`doimus.setup` flows). Return value is the action result; may be async. Returns a disposer. |
| `onDeviceEvent(({ deviceId, sourcePluginId, name, type, capabilities, state }) => {})` | Receive events from other devices after `subscribeDeviceEvents()`. Returns a disposer. |
| `onDeviceSnapshot((devices) => {})` | Receive the full device graph, delivered once after an accepted `subscribeDeviceEvents()`. Returns a disposer. |
| `subscribeDeviceEvents()` | Opt in to cross-device events + the snapshot. Requires `devices:read`. Call in `start()`. |
| `setDeviceValue(deviceId, key, value)` | Command a **foreign** device. Requires `devices:write`. The hub mirrors the value, rate-limits foreign writes, and forwards the actuation to the owning plugin. Fire-and-forget; confirm via `onDeviceEvent`. |
| `getConfig()` | The current config object (includes injected `hub_id`, hub coordinates and `hub_timezone` when set). |
| `getOAuthToken(providerKey?)` | `{ access_token, refresh_token, token_type, expires_at }` or `null` for that provider (omit for a legacy / sole provider). Not permission-gated. |
| `requestBackup({ mode, passphrase })` | Ask the hub to build a hub archive into `DOIMUS_DATA`; resolves `{ path, filename, size, created_at, mode }`. Strictly requires the `backup` permission. Stream the file to its destination and delete it. |
| `sendMjpegFrame(deviceId, cameraId, jpegBuffer)` | Push a raw JPEG frame. Requires `camera`. ≤ 512 KB, Buffer only. |
| `updateDeviceImage(deviceId, key, imageBuffer, mime)` | Push a static/JPEG image. Requires `camera`. ≤ 512 KB, Buffer only. |
| `sendWebrtcSignaling(deviceId, data)` | Send WebRTC signalling to the app. Requires `camera`. |
| `reportWarning(code, message)` | Structured health warning surfaced in the app. `code` is a stable id, `message` is user-facing. |
| `log(level, message)` | Log. Also callable as `api.log.info(...)`, `.warn`, `.error`, `.debug`, `.log`. |

**`config.hub_id`** (and `hub_latitude` / `hub_longitude` / `hub_timezone` when the
hub has them) is injected into your config by the hub on every start. It is not
persisted and not in `config.schema.json` — read it as a normal field.

**`api` is a fixed object — do not attach your own properties to it.** It is exactly
the members above and nothing is persisted for you. If you need per-run state,
keep it in module-scope variables (as the lifecycle examples do). A plugin that
piggybacks on `api` (e.g. `api._myCache = …`) is relying on the object being a plain
mutable JS object and will break if the runtime freezes it.

**Lifecycle exports beyond `start`/`setConfig`/`stop`.** The runner only calls those
three, but attaching extra `__`-prefixed keys to `module.exports` for tests is
tolerated and is the recommended seam for injecting a fake transport
(`module.exports = { start, setConfig, stop, __setTransport, __pollOnce }`).

**`onCommand` disposes.** The handler is a single slot — registering a new one
replaces the previous. Call the disposer in `stop()` so a torn-down plugin stops
receiving commands (a command can arrive between `stop()` and the next `start()`):

```javascript
let disposeCommand = null;

function start(config, api) {
  disposeCommand = api.onCommand((deviceId, key, value) => { /* ... */ });
}

function stop() {
  if (disposeCommand) { disposeCommand(); disposeCommand = null; }
}
```

> **Re-registering**: calling `registerDevice` again with the same `id` upserts —
> name/room/user fields are preserved and `device_updated` is broadcast. Use it to
> push an updated `metadata.ui` at runtime.

### First-run setup

A plugin cannot ask a third-party user to run a CLI. The hub provides a setup page
for plugins that declare `doimus.setup` — it renders one input, calls your
`start_action`, shows whatever QR the status action returns, and polls until linked.

```json
{
  "doimus": {
    "type": "native",
    "setup": {
      "start_action": "vendor.link.start",
      "status_action": "vendor.link.status",
      "app_name": "Smart Life",
      "app_schemes": ["smartlife://"],
      "steps": ["Open the app and tap Add device", "Choose Scan QR code"],
      "param": "userCode",
      "param_label": "User Code",
      "prompt": "Enter the code from the vendor app (Me → Settings → Account)."
    }
  }
}
```

`start_action` and `status_action` are mandatory. `app_name`/`app_schemes` name the
vendor app and its URL scheme so the setup page can hand off to it; `steps` renders an
ordered walkthrough; `param`/`param_label` add a single free-text input (optional).

```javascript
api.onAction(async (action, params) => {
  switch (action) {
    case "vendor.link.start": return link.start(params || {});
    case "vendor.link.status": return link.status(); // { state, error?, qr? }
    default: throw new Error(`unknown action ${action}`);
  }
});
```

- `start_action` must return **fast** — do the long work in the background and
  report progress through `status_action`.
- `status_action` returns `{ state: "waiting" | "linked" | "error", error?, qr? }`.
- A QR is scanned with the vendor's own app, not a phone camera — so a code shown
  on the phone cannot be scanned by that same phone. Offer the hub setup page as a
  URL the user can open on a computer.

`doimus-tuya` is the reference implementation.

### OAuth through the hub

If your integration uses OAuth, do **not** run the refresh loop yourself — the hub
owns it and pushes fresh tokens to your process.

```json
{
  "doimus": {
    "type": "native",
    "oauth": {
      "authorization_url": "https://vendor/authorize",
      "token_url": "https://vendor/token",
      "client_id": "…",
      "client_secret_env": "VENDOR_CLIENT_SECRET",
      "redirect_uri": "https://doimus.com/callback",
      "scopes": ["read"]
    }
  }
}
```

Use `client_secret_env` (the hub reads the secret from that environment variable) for
anything that is genuinely per-deployment. A `client_secret` written inline is also
read — fine when the secret is a public, third-party "confidential client" value that
ships in the vendor's own open-source plugin anyway, but **never** put a real
per-deployment secret in the repo.

```javascript
const oauth = api.getOAuthToken();
const token = oauth?.access_token || config.accessToken; // manual fallback
```

Read the token on **every** request so a hub-side refresh is picked up; treat a 401
as "the hub will refresh shortly". `doimus-bold` is the reference implementation.

For a plugin that connects several providers, make `doimus.oauth` a map keyed by
provider name (`{ "google": {...}, "dropbox": {...} }`), add one `oauth_url` schema
field per provider with `"provider": "<key>"` and `showWhen`, and read the right
token with `api.getOAuthToken("google")` / `api.getOAuthToken("dropbox")`. Provider
blocks support `auth_params` (extra authorize query parameters, e.g. `access_type:
"offline"`) and `"pkce": true` for PKCE S256. The hub stores and refreshes each
provider separately.

## Device Types

| Type | Description | Common capabilities |
|---|---|---|
| `light` | Smart bulb, LED strip | `on`, `brightness`, `color_temp`, `hue`, `saturation` |
| `switch` | Relay, smart switch | `on` |
| `outlet` | Smart plug, power strip | `on`, `outlet_in_use`, `power`, `voltage`, `current`, `energy` |
| `fan` | Ceiling fan, air purifier | `on`, `active`, `rotation_speed` |
| `lock` | Smart lock | `locked` |
| `blind` | Motorized blinds, curtains | `position` (0=closed, 100=open), `control` |
| `thermostat` | Heat-only thermostat, heater | `temperature`, `target_temp`, `heating_state`, `heating_mode` |
| `air_conditioner` | Reversible AC / heat pump (cool and heat) | `on`, `temperature`, `target_temp`, `mode`, `heating_state`, `heating_mode` |
| `sensor` | Any sensor | `motion`, `contact`, `temperature`, `humidity`, `battery`, `battery_low`, `leak`, `smoke`, `gas`, `occupancy` |
| `presence_sensor` | Person / occupancy sensor | `occupancy`, `presence_feeder`, `rssi`, `battery` |
| `camera` | Security camera | `video`, `motion`, `p2p_start`, `battery` |
| `doorbell` | Doorbell | `video`, `doorbell`, `unlock`, `battery` |
| `meter` | Utility meter (electricity, gas, water) | `energy`, `tariff_price_per_kwh` |
| `ai_assistant` | Voice assistant — the app renders mic controls for it | `on`, `voice` |
| `speaker` | Speaker / media player | `on`, `volume`, `muted` |
| `bridge` | Protocol bridge / controller that fronts other devices | `on` |

**This is the complete set — use one of these strings.** Use `thermostat` for
heat-only devices and `air_conditioner` for reversible AC / heat pumps. The hub
does not validate `type` (any string is stored verbatim), but the app maps it to
its own enum and **coerces a misspelled or unrecognised type to `sensor`**, so a
typo (`themostat`, `airconditioner`) or an invented category silently renders the
wrong screen. If none of the types above fit, use `sensor` deliberately and render
the controls you need through `metadata.ui`.

## State Keys

| Key | Type | Description |
|---|---|---|
| `on` | boolean | Generic on/off |
| `brightness` | number (0-100) | Brightness |
| `color_temp` | number (K) | Color temperature (2700-6500K) |
| `hue` | number (0-360) | Hue |
| `saturation` | number (0-100) | Saturation |
| `temperature` | number (°C) | Current temperature reading |
| `humidity` | number (%) | Current humidity |
| `motion` | boolean | Motion detected |
| `contact` | boolean | Contact open (true) / closed (false) |
| `locked` | boolean | Lock engaged |
| `position` | number (0-100) | Blind position (0=closed, 100=open) |
| `battery` | number (%) | Battery level |
| `battery_low` | boolean | Battery below threshold |
| `leak` | boolean | Water leak detected |
| `smoke` | boolean | Smoke detected |
| `gas` | boolean | Gas detected |
| `power` | number (W) | Power consumption |
| `voltage` | number (V) | Voltage |
| `current` | number (A) | Current amperage |
| `energy` | number (kWh) | **Cumulative** counter. Never reset it between restarts |
| `tariff_price_per_kwh` | number | Optional per-device tariff, alongside `energy` |
| `target_temp` | number (°C) | Target thermostat temperature |
| `min_target_temp` / `max_target_temp` | number (°C) | Runtime bounds for a stepper |
| `heating_state` | number | 0=off, 1=heating, 2=cooling |
| `heating_mode` | number | 0=off, 1=heat, 2=cool, 3=auto |
| `outlet_in_use` | boolean | Something plugged in |
| `active` | boolean | Generic active state |
| `occupancy` | boolean | Room occupied |
| `online` | boolean | Device reachable |
| `doorbell` | boolean | Doorbell rang (event) |

**Energy meters**: register a `meter` device with the `energy` capability and push
the **cumulative** register value. The hub derives per-day and per-month kWh from
the deltas and the app renders a consumption summary. Only emit when the reading
changed — re-sending an identical counter spams the accumulator.

### Capabilities are the write allowlist

`POST /api/v1/devices/:id/set` rejects any key **not in that device's
`capabilities`** with `unknown state key` (400). A control you render but forget to
declare simply does nothing. Plugin → hub `updateDeviceState` is not checked, so
reads work either way — which is exactly why this fails silently on the write path.

### State hygiene

The hub filters state on ingest, so some things you send never reach the device:

- `null`/`undefined` values and empty-string keys are dropped.
- `_`-prefixed keys are stripped, **except** `_capture_id` (attach an image to a
  motion timeline entry) and `_remove_state` (remove keys from the device).
- These keys are dropped as noise: `manufacturer`, `model`, `name`,
  `serialnumber`, `serial_number`, `serial`, `firmware`, `firmwarerevision`,
  `statusactive`. Put identity in `metadata`, not `state`.
- Identical consecutive `updateDeviceState` payloads are de-duplicated.

## Presence detection and the people-at-home counter

A plugin that tracks whether **a person** is home (phone BLE/LAN, router
connected-device list) publishes one `presence_sensor` per person:

```javascript
api.registerDevice({
  id: `ble-${slug}`, name: person.name, type: "presence_sensor",
  capabilities: ["occupancy", "rssi", "presence_feeder"],
  state: { occupancy: 0, rssi: 0 },
  metadata: {
    person_id: slug,       // stable across feeders (BLE + LAN) for the same person
    source: "ble",         // where the observation came from
  },
});
```

- **`presence_feeder` is mandatory for a person tracker.** The hub's
  `people-at-home` aggregate counts only devices carrying that capability (with
  a legacy fallback for pre-marker feeders: `person_id`, or BLE's `rssi`).
  Generic PIR/motion occupancy sensors publish `occupancy` **without**
  `presence_feeder` — they stay useful for automations but must not inflate the
  household count. Declare `presence_feeder` only on genuine per-person
  trackers. The same predicate drives the push away-only filter and the mobile
  presence card.
- **`person_id` dedups across transports.** Use a stable slug of the person's
  name shared by every feeder for that person; devices sharing a `person_id`
  count once and are home when *any* feeder reports occupied.
- `occupancy` may be numeric `1`/`0` or boolean; the hub and app coerce both.
- Existing references: `doimus-ble-presence`, `doimus-lan-presence`,
  `doimus-iliadbox`.

## Lifecycle Patterns

### Polling

`setInterval(async () => { … })` overlaps itself on a slow link: each tick can start
before the previous one settles, producing duplicate commands. Guard every poll,
`unref()` the timer, back off while offline, and tear down in `stop()` **and**
`setConfig()`.

The scaffold already implements this — copy
[`templates/native-plugin/index.js`](./templates/native-plugin/index.js) rather than
re-deriving it. The rules it follows:

- **In-flight guard** plus a **recursive `setTimeout`** so the next poll starts only
  after the previous one settles, and the backoff chosen on failure is honoured.
- **Teardown guard.** The `stopped` flag set in teardown means an in-flight poll's
  `finally` cannot resurrect a timer that `clearTimeout` already dropped — the
  failure mode that bites across `setConfig()`. (`doimus-tapo-kasa` uses an
  `epoch` counter for the same job.)
- **`unref()` every timer.** A pending poll must never hold the process open. A few
  fleet plugins miss this today (switchbot, airmega, tuya `LocalDevice`).
- **Adaptive backoff** — reset on success, double up to a cap while offline, and
  surface `online: false`.
- **Dispose the command handler** in the same teardown.

### Event-driven (MQTT, WebSocket, push)

```javascript
module.exports = {
  start(config, api) {
    const mqtt = require("mqtt").connect(config.broker); // lazy: inside start()
    const deviceId = `device-${config.deviceId}`;

    api.registerDevice({
      id: deviceId, name: config.name, type: "light",
      capabilities: ["on", "brightness"], state: { on: false, brightness: 100 },
    });

    mqtt.subscribe(`device/${config.deviceId}/state`);
    mqtt.on("message", (topic, payload) => {
      const data = JSON.parse(payload);
      api.updateDeviceState(deviceId, { on: data.on, brightness: data.brightness });
    });

    api.onCommand((id, key, value) => {
      mqtt.publish(`device/${id}/set`, JSON.stringify({ [key]: value }));
    });
  },
  stop() { /* mqtt.end() */ },
};
```

### Multi-device (discovery)

```javascript
module.exports = {
  start(config, api) {
    const devices = new Map();
    const lastKnown = new Map(); // per-device meta kept alongside the device
    discover().forEach(registerOne);

    function registerOne(device) {
      const id = `device-${device.mac.replace(/:/g, "")}`;
      api.registerDevice({
        id, name: device.name, type: mapType(device.model),
        capabilities: device.capabilities, state: device.initialState,
      });
      devices.set(id, device);
      lastKnown.set(id, { ...device.initialState });
    }

    function prune(missingIds) {
      for (const id of missingIds) {
        if (!devices.has(id)) continue;
        devices.delete(id);
        lastKnown.delete(id); // prune the meta map in the SAME loop
      }
    }

    api.onCommand((deviceId, key, value) => {
      devices.get(deviceId)?.set(key, value);
    });

    return { prune };
  },
  stop() { /* cleanup */ },
};
```

> **Prune every map together.** A meta map that is only ever written grows without
> bound, and a stale entry silently resurfaces as "the current state" if a device
> with the same id returns.

### Event subscriber (push notifications, bridging)

For plugins that react to state changes from other devices rather than owning their
own, use `api.subscribeDeviceEvents()` + `api.onDeviceEvent()` + `api.getPushToken()`
(see [Plugin API](#plugin-api)).

## Memory and Co-hosting

Each plugin runs in its own Node process, and a Node process costs about **9 MiB PSS
before your code does anything**. Across a dozen plugins that floor dominates the
hub's memory, so four things are worth doing.

### Require heavy SDKs inside `start()`

The runner loads your module to read its metadata **even when the plugin is disabled
or has no config**, so anything `require`d at module top is paid on every hub start.
On the live fleet the empty-process floor is **40.3 MB RSS / 9.5 MB PSS**, but
plugins that pull their hardware SDK in at the top cost this much before serving a
single request:

| Plugin (unconfigured) | RSS | PSS |
|---|---|---|
| doimus-ring | 120.8 MB | 77.1 MB |
| doimus-zwave | 106.5 MB | 65.0 MB |
| doimus-roborock | 68.2 MB | 25.9 MB |
| doimus-xiaomi | 63.7 MB | 21.5 MB |
| doimus-sonos | 58.4 MB | 18.2 MB |
| doimus-tradfri | 56.3 MB | 17.7 MB |
| *floor (no plugin code)* | *40.3 MB* | *9.5 MB* |

`--max-old-space-size` does not help: it bounds V8 old space only, not the
native/code memory an SDK allocates outside the JS heap. doimus-ring runs a 27 MB V8
heap inside a 122 MB RSS process, so a heap cap would never touch the rest. The
lever is **when** the SDK loads, not the heap size.

```javascript
module.exports = {
  async start(config, api) {
    if (!config.host || !config.token) return; // bail out before touching the SDK

    const { Client } = require("heavy-sdk");        // CommonJS
    // const { Client } = await import("heavy-sdk"); // ESM-only SDK

    const client = new Client(config.host, config.token);
  },
};
```

For the worst case (doimus-ring) this returns an unconfigured plugin from ~120 MB
RSS to the ~40 MB floor.

### Prefer `node:https`/`node:http` over `fetch`

Global `fetch` is undici: a WASM HTTP parser, a connection pool and a dispatcher,
measured at **~13 MiB RSS / ~7 MiB PSS** added to a plugin process, against
~4 / ~1 MiB for the same request on `node:https` (measured in the plugin
container, 2026-10-20). If you want the fetch ergonomics,
use the vendored `httpFetch` wrapper carried in `plugin-recipes` rather than the
global.

### Cache `Intl.DateTimeFormat`

Building one per call is expensive ICU work — 5000 constructions measured ~146 MiB
RSS — and easy to do by accident inside a date helper:

```javascript
const formatters = new Map();

function dayKey(ts, tz) {
  let fmt = formatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    });
    formatters.set(tz, fmt);
  }
  return fmt.format(new Date(ts));
}
```

### Opt into co-hosting only when light

```json
{ "doimus": { "type": "native", "host": "shared" } }
```

Five trivial plugins cost 44 MiB PSS as five processes and 9 MiB PSS co-hosted.

**Do not opt in when the plugin:**

- holds a long-lived resource that should not share a crash domain — BLE
  (`@stoprocent/noble`), MQTT or socket sessions, USB serial
- loads a large SDK, or streams camera frames
- would be costly to restart alongside unrelated plugins

Co-hosted plugins share one process, so a crash takes the whole group down and the
`node_heap_mb` cap applies to the group. The hub must also have
`plugins.shared_host: true` (with `shared_host_max`, default 4); otherwise the
setting is ignored and the plugin keeps its own process.

## Config Schema

`config.schema.json` drives the app's config form and is now **enforced**: the hub
validates a saved config against it and rejects a bad one with a field-level error the
app renders under the offending field. Use the normalized object/`properties` shape:

```json
{
  "schema": {
    "type": "object",
    "required": ["ip"],
    "properties": {
      "ip": { "type": "string", "title": "IP Address", "required": true },
      "mode": {
        "type": "string", "title": "Mode",
        "oneOf": [
          { "title": "Auto", "enum": ["auto"] },
          { "title": "Manual", "enum": ["manual"] }
        ]
      }
    }
  }
}
```

Schema keywords fall into three groups — **only the first is enforced, so don't copy
keys from other platforms expecting them to work:**

**Honored by the hub** (validated on save, 422 on violation):

- `type` (`string`/`integer`/`number`/`boolean`/`array`/`object`), `required` (per
  field, or a top-level `required: [...]` array), `minimum`/`maximum`, `pattern`,
  `oneOf`/`enum` (labels come from `oneOf[].title`), nested `properties`, and `items`
  for arrays.
- The feature keys `advanced`, `showWhen`, and `format: "password"` (see below).
  `"type": "secret"` is masked in the app and redacted by the hub like `format: "password"`.

**Used by the app only** (the hub ignores them; they shape the form, not validation):

- `title`, `description`, `placeholder`, `default`, `helpUrl`, `discover`,
  `add` (the array "Add" button label), a field with `"type": "oauth_url"` (renders
  an Authenticate button for hub-brokered OAuth), and `"type": "web_auth_capture"`
  with `url`, `extractScript`, `successUrlContains`, `buttonLabel` and `doneLabel`
  (opens the browser capture flow and fills the target values).

**Used by the app only for grouping**: a schema-level `groups` map of section
`titles`/`descriptions`, with a matching `group` key on each field. Grouped fields
render as named steps with a completion check; ungrouped fields render as before.

**Ignored — do not use.** These are Home Assistant `config.schema.json` vestiges the
hub and app both skip. They look like they do something and do not:
`pluginAlias`, `pluginType`, `singular`, `headerDisplay`, `footerDisplay`, `form`,
`helpText`, `enumNames`. `anyOf` and `condition.functionBody` are also ignored by
the hub (and the linter rejects them). The `format` values `email`, `ipv4`, `textarea`
and `text` are inert, as are `minLength`/`maxLength` — only `format: "password"` and
`type: "secret"` hide and redact a value. Put any help text they were carrying into a
one-line `description` or a `helpUrl`.

These keys exist to keep the form small and safe for a non-technical user:

| Key | Effect |
|---|---|
| `"format": "password"` | The app masks the field, and **the hub redacts the value** from every API response and WebSocket event, sending the placeholder `__DOIMUS_KEEP__` instead. The app posts that placeholder back unchanged on save, so a secret the user did not touch is preserved. **Every secret must declare this.** |
| `"advanced": true` | The app collapses the field under an "Advanced" disclosure. Put every poll interval, timeout, debug flag and tuning knob here. |
| `"showWhen": { ... }` | Declarative visibility, evaluated by **both** the app and the hub: `{"field": "options.mode", "equals": "local"}`, and also `notEquals`, `in: [...]`, `notIn: [...]`. |
| `"discover": { ... }` | The app renders a "Scan" button: `{"action":"discover","params":{},"valueKey":"ip","labelKey":"name","hint":"Tap Scan to find it on your network"}`. Manual entry stays available as a fallback. |
| `groups` + `group` | The app groups fields into named steps with plain-language titles and a completion check. Use it when a schema has more than a handful of fields. |

Plus `"helpUrl": "https://…"`, which renders a "Where do I find this?" link — prefer
that over a paragraph of prose in `description`.

**Describe a credential truthfully.** A `description` on a secret field says *where the
credential goes*, not just that it is safe. If the plugin signs in to a vendor cloud, write
"Stored encrypted on your hub; used only to sign in to <Vendor>'s cloud." Never tell the user a
credential "never leaves your hub" on a cloud plugin — it does, to the vendor, and a claim the
plugin's own behaviour contradicts is exactly what a privacy review flags.

### Ask only what you must

A good setup form is one or two fields. Check every field against these rules:

- **Never mark a field required when you can find the value yourself.** Hue's bridge IP
  was required while its own description told the user to leave it empty for discovery —
  that contradiction is now a 422 at save time. Add a `discover` action instead.
- **Anything the user cannot reasonably obtain is `advanced`** — vendor project ids,
  plant ids, serial ports, channel/PAN settings, device lists they cannot enumerate.
- **Anything with a sane `default` is `advanced` and need not be required.** The app
  seeds the default on load and submits it.
- **Never ask the user to invent a secret you could generate.** Z-Wave's network key is
  now created by the plugin on first run and persisted with mode 0600.
- **One short `description` sentence** saying why you need the value, and a `helpUrl`
  for the walkthrough. Paragraphs are noise in a 390px-wide sheet.
- **A LAN address the user could discover is never required**, and the field needs a
  `discover` action. If your plugin genuinely cannot discover it, leave the field
  optional anyway and handle the empty case in `start()` with a clear log line.

### Declaring a connection test

Add `"test_action": "testConfig"` to the `doimus` block of `package.json` and register
that action with `api.onAction`. The app calls it after every config save and reports
the result before closing the sheet, so a wrong credential is caught at setup time
instead of surfacing later as "no devices". Resolve `{ok:true,message:"3 devices found"}` or
`{ok:false,message:"<the vendor's own reason>"}` — prefer resolving `ok:false` over
throwing, because the message is shown to the user verbatim. `plugin-recipes` has the
handler, and the paired discovery action, ready to paste.

### Declaring plugin actions

Add an `"actions"` array to the `doimus` block to expose actions the app renders
generically, so a client can offer a control without hardcoding your plugin or the
action name:

```json
"doimus": {
  "actions": [
    { "name": "tuya.status.refresh", "label": "Refresh", "scope": "device" }
  ]
}
```

- `name` — the action string your `api.onAction` handler switches on.
- `label` — the short caption the app shows (optional).
- `scope` — `"device"` means the action acts on one device and the app passes its
  id in `params.deviceId`. Anything else (or omitted) is plugin-scoped.

The hub returns the declared actions in `GET /api/v1/plugins`, so the app renders a
**Refresh** affordance on a device's detail screen when the owning plugin declares a
device-scoped action, and calls it via `POST /api/v1/plugins/:id/action` with
`{"action":"<name>","params":{"deviceId":"<id>"}}`. Provide one for a "re-read this
device now" escape hatch: a plugin that keeps device state fresh on its own (a
periodic re-read, a refresh after its own commands, a resync on reconnect) should
still expose this so the user never has to restart the plugin to recover stale state.

### Validation and failure behaviour

- On save the hub checks `type`, `enum`, `pattern`, `minimum`/`maximum`, and
  `required` — but **only for fields that are visible**. A field behind a `showWhen`
  that does not currently apply is not required.
- **`required` is not enforced inside arrays**, because an array row may be written by
  your plugin rather than typed by the user: Tapo persists the cameras it discovers and
  Tuya writes override rows carrying only the flags it changes, so both legitimately
  omit fields a hand-entered row would fill. Values inside array rows are still
  type-checked — validate the rest yourself in `start()` and `testConfig`.
- A field carrying the legacy `"condition": {"functionBody": "..."}` is **never**
  required-enforced: neither the hub nor the app evaluates it, and the schema linter
  rejects it. Use `showWhen`. A single `showWhen` cannot express an AND of two fields,
  so restructure the form around one field that carries the choice, or validate the
  combination in `start()` and leave those fields optional.
- A failed save returns `422` with
  `{"error":"config validation failed","details":[{"path","code","message"}]}`. `path`
  uses the same flattened form the app renders: `options.local.subnet`,
  `cameras[0].password`, `devices[0]`.
- Undeclared keys are logged as a warning and do **not** block the save, so a
  hand-edited config can always be re-saved.
- Install is **not** blocked on config — the app installs with an empty config and
  configures afterwards, so only the keys actually sent are checked at install time.
- A mistyped number is caught here: the app sends an unparseable integer as a string,
  and the hub rejects it with `expected integer, got text`.
- **Still validate in `start()` and log clearly.** The schema proves the shape, not that
  the credential works — that is what `test_action` is for.

Array rows are editable in the app, including rows added with the `add` label; a row
written by your plugin may legitimately omit fields marked `required`, so validate it
in `start()`. A missing or malformed schema falls back to a flat key/value editor behind
Advanced in the app.

Lint a schema before publishing: `cd doimus-core && make schema-lint` checks every
sibling plugin repo, or `cd doimus-core/backend && go run ./cmd/schema-lint path/to/config.schema.json`
checks one file. The linter rejects unknown keywords/types, inert `format` values,
`anyOf`, empty enum values and legacy conditions. CI enforces the same rules on the
contract fixtures in `backend/internal/registry/testdata/config_contract.json`.
`go run` reports exit 1 for any non-zero child exit; use the built binary if a script
needs to distinguish usage errors from lint failures.

## Device UI (`metadata.ui`)

Attach a declarative descriptor under `metadata.ui` at `registerDevice` time and the
app renders it generically — no per-plugin UI code. Use it for devices whose controls
don't fit the built-in type hero.

```javascript
api.registerDevice({
  id: deviceId,
  name: "Ariston Heater",
  type: "thermostat",
  capabilities: ["power", "target_temp", "boost"],
  state: { power: false, target_temp: 52, boost: false },
  metadata: {
    ui: {
      sections: [
        {
          title: "Water heater",
          rows: [
            { "type": "toggle", "key": "power", "label": "On/Off" },
            { "type": "value", "key": "available_showers", "label": "Available showers", "format": "count/max", "secondary_key": "max_showers" },
            { "type": "stepper", "key": "target_temp", "label": "Target temperature", "min_key": "min_target_temp", "max_key": "max_target_temp", "step": 0.5, "unit": "celsius" },
            { "type": "button", "key": "charge", "label": "Start charging" }
          ]
        }
      ]
    }
  }
});
```

### Contract

- Present → the app renders these rows **instead of** the built-in type hero.
  Absent or invalid → the built-in hero. Purely additive… but **authoritative**:
  if you re-register the same id without `ui`, the stored descriptor is **deleted**.
- Every **writable** row `key` must be in `capabilities` **and** handled in
  `api.onCommand`, or the write 400s. Read-only `value` rows need no capability.
- Descriptor-managed keys are hidden from the generic read-only list.
- Re-register the same id to push an updated descriptor at runtime.
- **A bad row is dropped silently.** An unknown `row.type`, a `slider` without
  `min`/`max`, or a `segment` with no valid options removes that row; if every row is
  bad the whole descriptor falls back to the built-in hero with no error. Test your
  descriptor on the device.

### Row types

| Type | Behaviour | Fields |
|---|---|---|
| `toggle` | Switch; sends `{ key: !current }` | `key`, `label`, `icon?` |
| `value` | Read-only readout | `key`, `label`, `unit?`, `format?`, `secondary_key?` |
| `table` | Read-only aligned rows in the Intelligence sheet | `key`, `label` |
| `stepper` | `−`/`+`; sends `{ key: newValue }` | `key`, `label`, `min?`, `max?`, `min_key?`, `max_key?`, `step` (default 1), `unit?` |
| `slider` | Slider; sends on release | `key`, `label`, `min` (required), `max` (required), `step?`, `unit?` |
| `segment` | Enumerated picker; sends `{ key: selected.value }` | `key`, `label`, `options: [{ value, label }]` |
| `button` | Momentary action; sends `{ key: value ?? true }` | `key`, `label`, `icon?`, `value?` (any JSON) |

`button` is for commands with no persistent state (charge dock, live-view
start/stop, intercom unlock). The key must be in `capabilities` and handled in
`onCommand`; the plugin typically does not persist it.

A `table` row reads `state[key]` as an array of objects with `room`, `now`, `set`,
`state`, `valve`, `reading`, `offset` and `detail` strings. The app shows four
aligned columns and the remaining fields when a row is tapped.

**`value` formats**: `raw` (default — value plus `unit`), `celsius` (honours the
app's °C/°F setting), `percent`, `count/max` (value over `state[secondary_key]`).

**Row `icon` is parsed but not rendered** on `toggle`/`button` rows — declaring it
has no visual effect.

### What the built-in hero renders (no descriptor needed)

The default hero is keyed off `type` **and** `capabilities`:

| Condition | Rendered |
|---|---|
| `capabilities ⊇ on` (not camera/doorbell/blind) | On/off hero, + brightness slider if `brightness` |
| `type: light` | Fine-tune sliders for `color_temp`, `hue`, `saturation` |
| `type: lock` + `locked` | Lock/unlock button (two-tap confirm) |
| `type: thermostat` + `target_temp` | Thermostat hero; `heating_mode` row if present |
| `type: air_conditioner` + `target_temp` | Air conditioner hero (cool/heat); `heating_mode` row if present |
| `type: blind` + `position` | Position slider + open/stop/close row (`control`) |
| `type: doorbell` + `unlock` | Two-tap unlock button |
| `type: camera`/`doorbell` + `video` | Camera section |

Everything else renders as a read-only label/value row with no formatting.

## Activity Timeline

The device-detail screen shows the last 24 h of state changes, but **only for a
small built-in set** (`on`, `motion`, `contact`, `locked`, `battery_low`,
`temperature`, `humidity`, `target_temp`, `position`, `power`). Continuous values
your plugin exposes show "Nothing to report" unless you opt them in:

```javascript
metadata: {
  activity: {
    pm25: { label: "PM2.5", threshold: 5 },  // log when |Δ| ≥ 5
    co2:  { label: "CO₂",   threshold: 50 },
  },
}
```

- Use the **object** form. The array form (`["pm25"]`) is accepted by the hub but the
  app renders no friendly labels for it.
- Numeric keys record when the absolute delta reaches `threshold` (default 0).
- Bool keys already record automatically; a label just makes the message nicer.
- A 10 s window after registration suppresses startup noise.

## Icon hints

`metadata: { icon: "<name>" }` suggests a Material icon. Known hints (unknown ones
fall back to a type/state icon): `bolt`/`electric`/`electricity`/`power`/`energy`,
`light`/`bulb`, `switch`/`toggle`, `thermostat`/`heater`/`temperature`, `camera`,
`doorbell`, `lock`, `fan`/`air`, `blind`/`blinds`/`curtain`, `outlet`/`plug`,
`motion`/`sensor`, `water`/`leak`/`drop`, `recycle`/`recycling`.

## Device ID Rules

**Every device ID must be stable across restarts** — the hub upserts by id and
deletes devices a plugin stops reporting.

```javascript
function makeDeviceId(device) {
  if (device.serial) return `device-${device.serial}`;
  if (device.mac)    return `device-${device.mac.replace(/:/g, "")}`;
  const hash = require("node:crypto").createHash("sha256")
    .update(String(device.name) + (device.serial || ""))
    .digest("hex").slice(0, 16);
  return `device-${hash}`;
}

// ❌ changes every restart — orphans the device
// `device-${Math.random()}`, `device-${Date.now()}`, `device-${crypto.randomUUID()}`
```

Never build an id from a **content fingerprint** of the device's entity list — add
one entity and every id changes, re-registering the whole device set.

**Ids are not claimable.** Registering an id that belongs to a *running* plugin, or
to the hub itself (`weather-core`, `people-at-home`), is refused — the registration
never lands, and the plugin gets a `device_register_refused` warning. An id whose
owner is not running can be adopted (replacing a retired plugin is a supported
flow), with the user's room/name assignments carried over.

## Orchestrators

The canonical guide — definition, scope boundary, worked example and user-facing
copy — is [doimus-core/docs/intelligence.md](https://github.com/doimushome/doimus-core/blob/main/docs/intelligence.md).

A plugin that owns no hardware but runs logic **over** other plugins' accessories —
adaptive lighting, a thermostat coordinator, an energy scheduler. The plugin model is
the orchestration model: three permissions, no new process type.

```json
{ "doimus": { "type": "native",
  "permissions": ["devices:read", "devices:write", "devices:virtual"] } }
```

The pattern, in five moves (see `doimus-adaptive-lighting` for a complete
implementation):

1. **Mirror.** `subscribeDeviceEvents()` answers with `onDeviceSnapshot()` — the
   whole graph once — and `onDeviceEvent()` keeps it live. Nothing from polling.
2. **Compute.** Run your algorithm on an interval (60 s is smooth and cheap) or in
   the event handler, from the mirror — never from a live API call.
3. **Command with bookkeeping.** `setDeviceValue(id, key, value)` for foreign
   devices. Record every value you issued (`lastIssued`); when an event shows a
   value that differs from your record, a **human** moved it — honour it and pause
   that device for a while rather than fighting it. Values that match your record
   are echoes of your own commands, not overrides.
4. **Only command what's declared.** Skip keys a device does not list in
   `capabilities` — the hub drops them silently, and a colour-temp write to a
   dimmable-only bulb is wasted effort.
5. **Publish a status card.** Register one `metadata: { virtual: true }` sensor
   carrying your computed state; automations can trigger on it like any device,
   and its `on` capability is an app-visible on/off switch for the whole feature
   (commands to it route back to your own `onCommand`).

Budgets and guards: cross-plugin commands are rate-limited per plugin (burst 60,
~2/s sustained — comfortable for 1 Hz loops over a handful of devices, hostile to
runaway ones); a denied capability surfaces as a `permission_denied` warning in the
app, so declare exactly what you use.

## Camera and Live View

The app's camera UI is driven by **images plus WebRTC signalling**, not by polling a
stream. Two things reach the client:

1. **Snapshots as images.** Push the latest JPEG under the well-known keys:

   ```javascript
   api.updateDeviceImage(deviceId, "snapshot_latest", jpegBuffer, "image/jpeg");
   api.updateDeviceImage(deviceId, "snapshot_live",   jpegBuffer, "image/jpeg");
   ```

   The hub broadcasts `frame_updated` (and `live_frame` for `snapshot_live`); the app
   refreshes on that event — there is no polling interval. `snapshot_latest` is the
   card/detail idle image, `snapshot_live` the full-screen live view.

2. **WebRTC** for low-latency live view via `api.sendWebrtcSignaling(deviceId, data)`
   (requires `camera`). The app offers to the plugin and falls back to relay snapshots
   after a **15 s** P2P timeout.

Raw frames for MJPEG subscribers go through
`api.sendMjpegFrame(deviceId, cameraId, buf)` (also `camera`-gated, also Buffer-only).

### Live-view commands

Live view arrives on your **command handler**, under the `webrtc` key, with the
device id — not through a dedicated callback:

```javascript
api.onCommand(async (deviceId, key, value) => {
  if (key === "webrtc" && value && typeof value === "object") {
    if (value.action === "start") startLiveView(deviceId);
    else if (value.action === "stop" || value.event === "disconnect" || value.event === "stream_idle") {
      stopLiveView(deviceId);
    }
    return;
  }
  if (key === "p2p_start") startLiveView(deviceId);
  else if (key === "p2p_stop") stopLiveView(deviceId);
});
```

`{ event: "stream_idle" }` is sent **by the hub** when the last MJPEG subscriber
leaves — including a client that vanished without disconnecting. Tear the relay down
on it immediately (release the camera, kill ffmpeg); this is what keeps a battery
camera from staying awake.

### Optional pre-warm hook (`warmup`)

Opening a camera sheet sends `{ action: "warmup" }` on the same `webrtc` key —
a hint the user may tap play soon, so a slow-to-wake device can start early.
It is **optional and side-effect-free by contract**:

- Handle it only if waking early buys something (battery cameras, sleepy radios).
  Anything else ignores the action entirely.
- Publish **no state**, spawn no ffmpeg, show nothing: a warmup must be
  invisible in the app, the timeline and the automations.
- Debounce per device (max ~once per 2 min), skip while a live view runs and
  while the device is masked/unreachable — a warmup must never wake something
  the user deliberately put to sleep.
- Fire-and-forget on both sides: the app never waits for it, the plugin never
  reports back.

```javascript
if (value.action === "warmup") {
  // Battery camera example: throwaway wake session, no ffmpeg, no state.
  warmUpCamera(deviceId).catch(() => {});
  return;
}
```

Reference: `doimus-tapo-kasa` opens a throwaway P2P preview on `warmup`, holds it
~5 s for the encoder to spin up, then closes it — the later `relay_start` then
starts on a warm camera.

### Register the camera so the app shows the section

```javascript
api.registerDevice({
  id: deviceId, name: "Front Door", type: "camera",
  capabilities: ["video", "motion", "p2p_start", "p2p_stop"],
  state: { motion: false },
  metadata: {
    ui: { sections: [{ title: "Camera", rows: [
      { type: "button", key: "p2p_start", label: "Live view" },
    ]}]},
  },
});
```

The camera section appears when the device type is `camera`/`doorbell` **and**
`capabilities` includes `video`. Camera ids are conventional: `main` for the primary
lens, `doorbell` for a doorbell.

### Limits

- **512 KB** per frame/image. Larger payloads are **dropped silently** — scale and
  subsample before pushing (the reference transcodes `-r 5 -vf scale=640:-1`).
- Payload must be a **`Buffer`** (or `ArrayBuffer`/typed array), not a base64 string.
- Snapshot TTL is 90 s; an idle MJPEG stream ends after 30 s with no frames.

`doimus-tapo-kasa` is the reference (TCP/8800 or RTSP → ffmpeg → MJPEG, on-demand
start, `stream_idle` teardown).

## Device Images

Static images (weather icons, device photos, status badges) use the same
`api.updateDeviceImage()` call and are served at
`GET /api/v1/plugins/:id/image/:deviceId/:key` (cache 60 s). Supported MIME types:
`image/png`, `image/jpeg`, `image/svg+xml`. Conventional keys: `condition`
(weather), `photo`, `logo`. SVG support is renderer-dependent — prefer PNG/JPEG.

## Data Persistence

The hub provides **no storage API**. Write to the hub's data directory yourself:
`process.env.DOIMUS_DATA`, defaulting to `~/.doimus`. Never `/tmp` — the hub sweeps
`/tmp/doimus-*` on boot and it is wiped between runs.

```javascript
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DATA_DIR = process.env.DOIMUS_DATA || path.join(os.homedir(), ".doimus");
const CACHE_FILE = path.join(DATA_DIR, "doimus-foo-cache.json");

function saveCache(data) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${CACHE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, CACHE_FILE); // atomic — never a half-written cache
  } catch (_) {
    // Best effort: a lost cache must not fail the plugin.
  }
}
```

- `mode: 0o600` for anything sensitive (sessions, tokens).
- Write tmp + `rename` so a crash mid-write can't leave a corrupt file.
- Add `data/` to `.gitignore`.
- A persisted cache is **not** a substitute for `setConfig()` — config still needs
  the re-init path.

## Logging

```javascript
function createLogger(api, prefix) {
  return (level, msg) => api.log(level, `[${prefix}] ${msg}`);
}

const log = createLogger(api, "MyPlugin");
log("info", "Connected");
log("warn", `Retry ${n}/${max}`);
log("error", `Command failed: ${err.message}`);
```

- Always use the wrapper — a bare `api.log()` loses the namespace.
- Levels: `"info"`, `"warn"`, `"error"`, `"debug"`.
- Template literals, not printf-style `%s`/`%d`.
- A benign condition logged at `error` on every shutdown is a defect — keep the
  runtime log quiet and honest.

For transient API failures:

```javascript
async function retryWithBackoff(fn, maxRetries = 4, baseDelayMs = 1000, log) {
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try { return await fn(); }
    catch (e) {
      lastErr = e;
      if (attempt < maxRetries) {
        const delay = baseDelayMs * Math.pow(2, attempt);
        log("warn", `Retry ${attempt + 1}/${maxRetries} after ${delay}ms: ${e.message}`);
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
  throw lastErr;
}
```

## Error Handling

The runtime catches uncaught exceptions and unhandled rejections, but wrapping gives
better messages:

```javascript
api.onCommand((deviceId, key, value) => {
  try {
    client.set(key, value);
  } catch (err) {
    log("error", `Failed to set ${key}: ${err.message}`);
  }
});
```

For a condition the user must act on (expired token, missing vendor API permission),
**stop polling and report it** rather than hot-looping:

```javascript
api.reportWarning("vendor_api_subscription_expired", "Renew the vendor API subscription, then restart the plugin.");
```

An `uncaughtException` exits the process (the hub restarts it with backoff); an
`unhandledRejection` is reported but the process survives.

## Unit Testing

Keep hardware I/O out of unit tests: mock the `api` object, inject a fake transport,
and test config parsing, state mapping and command mapping. Use the built-in runner
(`node --test`) — no framework dependency:

```javascript
const test = require("node:test");
const assert = require("node:assert");
```

The scaffold ships a working suite; `plugin-test-and-ship` covers the mocked-api
pattern, the CI workflow and the registry submission.
