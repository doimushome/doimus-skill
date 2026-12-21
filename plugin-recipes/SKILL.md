---
name: doimus-plugin-recipes
description: Copy-paste recipes for every Doimus plugin transport — LAN HTTP, cloud REST and OAuth, first-run credential bootstrap, MQTT, BLE, Zigbee/Z-Wave, cameras and LAN discovery — plus the fleet's reusable helpers and reference implementations.
version: 1.2.0
tags: [doimus, plugin, recipes, transports, integrations]
---

# Doimus Plugin Recipes

The fleet has already solved most integration shapes. Each recipe below says when
to use it, **which repo to copy from**, the skeleton, and the traps — so a new
plugin starts from a working pattern instead of a blank file.

Build the skeleton with `create-plugin`'s scaffold first; these recipes replace only
its `defaultTransport()`.

## Which recipe?

| Your device… | Recipe | Copy from |
|---|---|---|
| has a local HTTP API and a known IP | [1. LAN HTTP](#1-lan-device-over-http) | `doimus-hue`, `doimus-shelly` |
| talks to a cloud REST API with an API key | [2. Cloud REST](#2-cloud-rest-with-a-static-keytoken) | `doimus-govee`, `doimus-switchbot` |
| uses OAuth (authorize + refresh) | [3. OAuth via the hub](#3-cloud-oauth-through-the-hub) | `doimus-bold` |
| needs the user to link an account once | [4. First-run bootstrap](#4-first-run-credential-bootstrap) | `doimus-tuya` |
| needs email/password login | [5. Session login](#5-session-login-with-reactive-re-login) | `doimus-cloudedge`, `doimus-octopus` |
| speaks MQTT | [6. MQTT](#6-mqtt--event-driven) | `doimus-mqtt` |
| is a BLE beacon/device | [7. BLE](#7-ble) | `doimus-ble-presence` |
| is Zigbee or Z-Wave | [8. Serial mesh](#8-serial-mesh-zigbee--z-wave) | `doimus-zigbee`, `doimus-zwave` |
| is a camera | [9. Camera](#9-camera--live-view) | `doimus-tapo-kasa` |
| must be found on the LAN | [10. LAN discovery](#10-lan-discovery) | `doimus-tapo-kasa`, `doimus-wemo` |
| is a utility meter | [11. Energy meter](#11-energy-meter) | `doimus-octopus` |
| is many devices at once | [12. Multi-device](#12-multi-device-registration) | `doimus-tapo-kasa`, `doimus-govee` |
| needs a Test button / LAN Scan button | [13. Setup actions](#13-setup-actions-test-the-connection-offer-discovery) | `doimus-hue`, `doimus-tapo-kasa`, `doimus-octopus` |

Every recipe assumes: **validate config first**, **require heavy SDKs inside
`start()`**, and **`node:http`/`node:https` over global `fetch`** — see
`create-plugin` for the why and the measured numbers.

## 1. LAN device over HTTP

**When**: the device exposes a local HTTP API (Hue bridge, Shelly, WeMo, ESPHome,
most relays). The most reliable integrations in the fleet are the boring ones that
take an IP from config and never try to be clever.

**Copy from**: `doimus-hue` (also has the pairing flow), `doimus-shelly` (static
IPs — zero discovery failure modes), `doimus-wemo` (SOAP).

```javascript
function defaultTransport(config) {
  const base = `http://${config.ip}`;
  return {
    async getState() {
      const res = await httpFetch(`${base}/status`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    async setOn(value) {
      await httpFetch(`${base}/relay/0?turn=${value ? "on" : "off"}`, {
        signal: AbortSignal.timeout(5000),
      });
    },
  };
}
```

**Pairing / key creation** (Hue-style link button — the user presses a physical
button, you request a key):

```javascript
const res = await httpFetch(`http://${ip}/api`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ devicetype: "doimus", generateclientkey: true }),
  signal: AbortSignal.timeout(5000),
});
const [data] = await res.json();
if (data.success) return data.success.username;   // store it
if (data.error?.type === 101) return null;        // link button not pressed yet
```

**Traps**

- Always set a timeout — `AbortSignal.timeout(ms)` with `httpFetch`, or
  `req.setTimeout` with raw `node:http`. A hung LAN request without a timeout wedges
  the poll.
- Hue's bridge discovery goes through `discovery.meethue.com` (the internet) and
  only returns the *first* bridge — that is why Hue also accepts a manual IP and
  never auto-refreshes it. If you need discovery, do it on the LAN (recipe 10).
- Do not retry a failed auth in a tight loop: `doimus-broadlink-rm` logs
  `online: false` once and never retries until restart.

## 2. Cloud REST with a static key/token

**When**: a vendor cloud API with a long-lived API key or access token.

**Copy from**: `doimus-govee` (header key), `doimus-aprica`, `doimus-octopus`
(GraphQL).

**Device list → register → poll** is uniform across the fleet:

```javascript
async function discover(client, api) {
  const seen = new Set();
  const body = await client.get("/v1/devices");      // { data: { devices: [...] } }
  for (const d of body.data.devices) {
    const id = `vendor-${d.mac.replace(/:/g, "").toLowerCase()}`;
    seen.add(id);
    if (!devices.has(id)) {
      api.registerDevice({
        id, name: d.name, type: mapType(d),
        capabilities: ["on", "online"],
        state: { on: false, online: true },
      });
      devices.set(id, d);
    }
  }
  for (const [id] of devices) {
    if (!seen.has(id)) { devices.delete(id); /* and every companion map */ }
  }
}
```

**Request signing** — copy per vendor, never invent:

| Vendor | Scheme |
|---|---|
| SwitchBot | `HMAC-SHA256(secret, token + t + nonce)`, headers `Authorization`, `t`, `nonce` |
| Meross | `md5(messageId + userKey + timestamp)` in the JSON header |
| Xiaomi | `sha1(uri + "?" + sha1(ssecurity + nonce) + "&" + body)` + `Cookie: userId=…; serviceToken=…` |
| Roborock | AES-128-ECB password + a per-request Hawk header |

**Traps**

- **Paginate.** `doimus-airmega` hardcodes `pageSize=100` with no loop — an account
  with more devices silently loses them. Follow the cursor/`sum` until exhausted.
- Guard oversize responses (`doimus-octopus` destroys the request past 1 MiB) — an
  untrusted endpoint can otherwise buffer you out of memory.
- Keep the API key in `config` with `format: "password"` for consistency, but note
  the app renders it in plain text.

## 3. Cloud OAuth through the hub

**When**: the vendor uses OAuth2 and the hub can run the authorize/refresh flow.

**Copy from**: `doimus-bold`.

Declare the provider in `package.json`; the hub runs the browser hand-off, stores
the token encrypted, and **refreshes it on its own timer**.

The `doimus.oauth` provider block and the token read are in `create-plugin` →
[OAuth through the hub](../create-plugin/SKILL.md#oauth-through-the-hub).

Add an `"authenticate"` field of `"type": "oauth_url"` to `config.schema.json` — the
app renders it as an Authenticate button. A plugin with several providers declares
`doimus.oauth` as a map keyed by provider and sets `"provider": "<key>"` on each
`oauth_url` field; read its token with `api.getOAuthToken("<key>")`.

**Traps**

- Do **not** implement a refresh loop in the plugin; the hub owns expiry. Two
  refreshers fight over the token.
- Don't cache the token across calls — read it each time.

## 4. First-run credential bootstrap

**When**: a third-party user must obtain a credential you cannot ask them to
generate with a CLI. This is the difference between a plugin only you can install
and one anyone can.

**Copy from**: `doimus-tuya` (the canonical implementation).

Declare the flow in `package.json` — the `doimus.setup` descriptor and the
`onAction` handler that answers it are in `create-plugin` →
[First-run setup](../create-plugin/SKILL.md#first-run-setup).

The hub renders the prompt + one input, calls `start_action`, then polls
`status_action` while showing whatever `qr` it returns.

- `start_action` must return **fast** — the hub has an action timeout. Do the long
  polling/linking in the background and let `status_action` report progress.
- `status_action` returns `{ state: "waiting" | "linked" | "error", error?, qr? }`.

**Traps**

- **A QR cannot be scanned by the phone displaying it.** The hub setup page lives at
  `http://<hub-ip>/setup` — tell the user to open it on a computer so the phone's
  vendor app can scan the screen. Print that URL in your README and the prompt.
- Don't make the user create a vendor developer project, subscribe to API scopes, or
  run `npx something` — that is the dead end this recipe exists to avoid. The fleet's
  weakest bootstraps (Ring's `npx -p ring-client-api ring-auth-cli`, Meross's
  hand-typed `ip:model` list, Google Nest's static token) are the anti-patterns.
- Keep the long work cancellable and idempotent; the user may retry.

## 5. Session login with reactive re-login

**When**: email/password (or similar) login yielding a session/token that expires.

**Copy from**: `doimus-cloudedge` (re-login on session code), `doimus-octopus`
(re-auth on 401/GQL error), `doimus-airmega` (refresh token + retry once on 401),
`doimus-ring` (circuit breaker).

```javascript
async function request(path, init) {
  let res = await raw(path, init);
  if (res.status === 401) {          // re-login once, then retry
    await login();
    res = await raw(path, init);
  }
  return res;
}
```

On a **permanent** auth failure, stop the poll and report it — do not hot-loop:

```javascript
authBroken = true;
stopPolling();
api.reportWarning(
  "vendor_invalid_credentials",
  "Sign-in failed. Re-enter your credentials in the plugin settings.",
);
```

**Traps**

- Don't compute an expiry and never read it — `doimus-cloudedge` sets `tokenExpiry`
  and never consults it, so it only re-logs-in reactively. Either check it or delete it.
- Don't rely on the hub's crash-restart to clear auth: the only log pattern that
  triggers a restart is `Connection refused: Not authorized`. Own a circuit breaker.
- Back off on login failures (`doimus-tuya` caps init backoff at 300 s); a rejected
  login hammered in a loop gets the account rate-limited.

## 6. MQTT / event-driven

**When**: the device or broker publishes state and accepts commands over MQTT.

**Copy from**: `doimus-mqtt`.

```javascript
start(config, api) {
  const mqtt = require("mqtt");                       // lazy, inside start()
  const client = mqtt.connect(config.broker, { reconnectPeriod: 5000, connectTimeout: 10000 });
  client.on("message", (topic, buf) => {
    const device = byTopic.get(topic);                // exact topic → device
    if (device) api.updateDeviceState(device.id, parse(buf, device));
  });
  api.onCommand((id, key, value) => {
    client.publish(setTopic(id), applyTemplate(setTemplate, key, value));
  });
  stopFn = () => client.end(true);
}
```

**Traps**

- **Exact topic match.** `doimus-mqtt` compares `if (sub.topic !== topic) continue` —
  a wildcard subscription (`home/+/state`) never maps to a device. Subscribe to exact
  topics or parse the topic into a lookup key.
- Reconnect is the library's job; set `reconnectPeriod` and don't hand-roll a
  reconnect loop. For a hand-rolled one, cap the backoff (`doimus-tuya`:
  `Math.min(retryDelay * 2, MAX)`).
- Always `client.end(true)` in `stop()`.

## 7. BLE

**When**: the device advertises over Bluetooth (presence, sensors, locks).

**Copy from**: `doimus-ble-presence`.

```javascript
const noble = require("@stoprocent/noble");           // lazy, inside start()
this._noble = noble.withBindings("dbus");             // BlueZ over D-Bus
await this._noble.waitForPoweredOnAsync();
```

One scan at a time, self-closing, with a hard timeout:

```javascript
if (this._scanning) return [];                         // re-entrancy guard
this._noble.on("discover", onDiscover);
await this._noble.startScanningAsync([], true);
const timeout = setTimeout(() => {
  this._noble.stopScanningAsync().catch(() => {});
  cleanup();
}, durationMs);
```

Presence needs smoothing: a rolling RSSI window (10 samples), a threshold
(≈ −70 dBm), and debounce timers in both directions (home after ~5 s, away after
~120 s) so a dropped advertisement doesn't flap the state. Register each tracked
person as a `presence_sensor` carrying the `presence_feeder` capability and a
shared `person_id` metadata slug — see `create-plugin/SKILL.md` § "Presence
detection and the people-at-home counter".

**Traps**

- **Never co-host.** BLE needs a privileged container, `network_mode: host` and a
  mounted dbus socket — none of which a shared host provides. Keep it in its own
  process.
- **Don't hoist a helper out of `start()` if it reads a variable declared inside
  `start()`.** `doimus-ble-presence` does exactly this: `runScanCycle` reads
  `debugEnabled`, which is declared *inside* `start()`, so every scan throws
  `ReferenceError` and is swallowed as "Scan failed" — the plugin never reports
  presence. Pass dependencies as arguments.
- There is no adapter-loss handler in the fleet — rebuild the scanner on
  `start()`/`setConfig()` and surface a warning if the adapter is off.

## 8. Serial mesh (Zigbee / Z-Wave)

**When**: you are a coordinator for Zigbee or Z-Wave devices.

**Copy from**: `doimus-zigbee` (zigbee-herdsman + converters), `doimus-zwave`
(zwave-js). Both are large SDKs — always lazy-require and never co-host.

```javascript
async start(config, api) {
  if (!config.port) return;                            // validate before the SDK
  const { Controller } = require("zigbee-herdsman");
  const controller = new Controller({
    serialPort: { path: config.port },
    databasePath: path.join(process.env.DOIMUS_DATA || os.homedir(), ".doimus", "zigbee.db"),
    network: { panId: config.panId, channelList: [config.channel] },
  });
  controller.on("deviceJoined", (d) => { /* wait for the DB sync, then register */ });
  controller.on("message", (msg) => { /* run the matching fromZigbee converter */ });
  await controller.start();
}
```

- Network config and the device list persist **inside the herdsman DB**, not your
  config — put that DB under `DOIMUS_DATA`.
- Map the device's `exposes` to a Doimus `type` + `capabilities`, then translate
  values (mireds↔Kelvin, XY→HSB, enum→number) in a state mapper.
- Poll sparingly; battery devices sleep.

**Traps**

- **Never ship a default network key.** Generate one on first run and persist it with
  mode `0600` (as `doimus-zwave` now does), or require the user's key. What it must
  not do is invent a fixed literal in the source. Note that one key is reused across
  all S2 security classes.
- Put caches under `DOIMUS_DATA`, not `process.cwd()` — `doimus-zwave`'s
  `cache/zwave` lands wherever the process started.
- Z-Wave node ids are small integers that **change on re-inclusion** — a device id
  built from the node id is not stable across a re-pair.
- Zigbee converters are called with a hand-built, minimal `meta`; converters that
  consult `meta.state` or other devices will misbehave. Endpoint selection falls back
  to `endpoints[0]`, which is wrong for multi-endpoint devices.

## 9. Camera / live view

**When**: the device is a camera or doorbell.

**Copy from**: `doimus-tapo-kasa` — the only full camera implementation in the
fleet (TCP/8800 or RTSP → ffmpeg → MJPEG, on-demand, `stream_idle` teardown).

The camera `registerDevice` and the `onCommand` handler behind the live-view
buttons are in `create-plugin` →
[Camera and Live View](../create-plugin/SKILL.md#camera-and-live-view).

Publish a snapshot to both well-known image keys after every capture:

```javascript
api.sendMjpegFrame(deviceId, "main", frame);
api.updateDeviceImage(deviceId, "snapshot_latest", frame, "image/jpeg");
api.updateDeviceImage(deviceId, "snapshot_live",   frame, "image/jpeg");
```

Start ffmpeg only on demand and scale the output so frames stay small:

```
ffmpeg -loglevel error -i <input> -vcodec mjpeg -q:v 10 -r 5 -vf scale=640:-1 -f mjpeg pipe:1
```

**Traps**

- **512 KB per frame — dropped silently.** Scale/subsample; don't debug a mysterious
  blank preview before checking the size.
- Payload must be a **`Buffer`**, not base64 or a string.
- Declare the **`camera`** permission or every frame push no-ops with a
  `permission_denied` warning.
- Tear down on `{ event: "stream_idle" }` — the hub sends it when the last viewer
  leaves, including one that vanished. This is what keeps a battery camera asleep.
- The app displays your cost-free `snapshot_latest`/`snapshot_live` images; it does
  **not** poll the `/mjpeg/...` endpoints. The image/WebRTC path is the product.
- Split the MPEG-TS stream on the 188-byte packet boundary and extract JPEGs between
  `FFD8`/`FFD9`; feed ffmpeg from stdin for P2P, read from stdout for MJPEG.

## 10. LAN discovery

**When**: you must find devices whose addresses you don't know.

**Copy from**: `doimus-tapo-kasa/TapoDiscovery.js` (best in fleet), `doimus-wemo`
(SSDP), `doimus-tuya/src/local/TuyaDiscovery.js`.

```javascript
// 1. Work out the subnet from the route table (skip virtual ifaces, keep RFC1918).
const subnet = detectSubnet();          // reads /proc/net/route
// 2. Broadcast first — cheap and catches most devices.
const found = await broadcastDiscover(timeoutMs);
// 3. Fall back to a chunked unicast sweep — broadcast is blocked in Docker and on
//    some macOS setups. Chunk so you don't flood the NIC.
for (const chunk of expandSubnet(subnet).chunks(64)) {
  await Promise.all(chunk.map(probe));
  await new Promise(setImmediate);
}
```

WeMo's SSDP M-SEARCH (`ST: urn:Belkin:device:**`, `MX: 3`, 4 s timeout, parse
`LOCATION`) is the canonical multicast variant.

**Traps**

- **Broadcast is not reliable across Docker/macOS** — always keep a unicast-sweep
  fallback, and probe a small list of known ports (WeMo tries 49152–49155).
- Pick the reply interface from a non-loopback IPv4 (`os.networkInterfaces()`), not
  the first entry — the first is often `lo` or a docker bridge.
- Don't sweep a /24 synchronously; chunk + `setImmediate` or you'll starve the poll.

## 11. Energy meter

**When**: a utility meter or whole-home monitor.

**Copy from**: `doimus-octopus`.

```javascript
api.registerDevice({
  id: "octopus-energy", name: "Electricity", type: "meter",
  capabilities: ["energy", "tariff_price_per_kwh"],
  state: { energy: 0, tariff_price_per_kwh: 0.25 },
});
```

- Push the **cumulative** register under `energy`; the hub derives daily/monthly kWh
  from deltas and the app renders the summary. Never reset it.
- **Only emit when it changed** — a guard like
  `if (Math.abs(value - last) < 0.001) return;` stops re-sending a static counter and
  spamming the accumulator.
- `tariff_price_per_kwh` is optional; without it, cost falls back to the hub tariff.

## 12. Multi-device registration

Most real integrations register many devices from one account. The shape is always
the same: a `Map` of known devices, a discovery pass that upserts, and a prune pass
that deletes what's gone — **including every companion map**.

```javascript
const devices = new Map();     // id → device
const meta = new Map();        // id → last-known state / driver handle

function registerOne(d) {
  const id = stableId(d);
  devices.set(id, d);
  meta.set(id, { ...d.initialState });
  api.registerDevice({ id, name: d.name, type: mapType(d), capabilities: capsFor(d), state: d.initialState });
}

function prune(seen) {
  for (const [id] of devices) {
    if (seen.has(id)) continue;
    devices.delete(id);
    meta.delete(id);           // ← the same loop, or meta grows forever
  }
}
```

**Stable ids per vendor** — copy the shape, keep it deterministic:

| Source | Shape |
|---|---|
| MAC | `vendor-${mac.replace(/[:-]/g, "").toLowerCase()}` |
| Cloud id | `vendor-${device.device_id}` |
| Serial | `vendor-${serial}` |
| Better: hash | `sha256(name + serial).slice(0, 16)` |

**Traps**

- **Never fingerprint the device list into the id.** `doimus-esphome` builds a
  `sha256(sorted entity ids)` prefix, so adding one entity re-registers every device
  under a new id and orphans the old ones in the app.
- Prune in the same loop as the device map, always.

## 13. Setup actions: test the connection, offer discovery

**When**: every plugin that has a config form. `testConfig` is what makes a wrong
credential fail *at setup time* instead of "no devices" an hour later; `discover` is
what stops a non-technical user from hunting for an IP address.

Two declarations turn them on (see `create-plugin` → Config Schema):

- `package.json` → `"doimus": { "test_action": "testConfig" }` — the app runs it after
  every config save and shows the result before closing the sheet.
- `config.schema.json` → `"discover": { "action": "discover", "valueKey": "ip", "labelKey": "name" }`
  on the address field — the app shows a **Scan** button.

Both are driven through `api.onAction`, and both must be registered **before** the
"no config yet" early return, or the save-time check and the Scan button time out on a
fresh install:

```javascript
function wireActions(api) {
  return api.onAction(async (action) => {
    const config = api.getConfig() || {};
    if (action === "testConfig") return testConfig(config);
    if (action === "discover") return discover(config);
    throw new Error(`unknown action: ${action}`);
  });
}
```

**`testConfig` — resolve, don't throw.** The resolved `message` is rendered to the user
verbatim, so it is where the vendor's own reason belongs:

```javascript
async function testConfig(config) {
  if (!config.username || !config.password) {
    return { ok: false, message: "Enter your account email and password first." };
  }
  try {
    const client = new Client(config);
    await client.login();                       // the real credential check
    const devices = await client.listDevices();
    return { ok: true, message: `Signed in — ${devices.length} device(s) found.` };
  } catch (err) {
    return { ok: false, message: err.message || "Could not sign in." };
  }
}
```

Cost rule: make it **one** cheap authenticated call. A test that re-enumerates a whole
account or opens the camera stream is a nuisance at the exact moment the user is still
typing. If the vendor needs a step you cannot drive (a 2FA code), resolve
`{ ok: false, message: "…needs a verification code…" }` rather than failing opaquely.

**`discover` — return candidates, never require them.** Reuse the discovery code the
poll loop already needs; do not write a second scanner:

```javascript
async function discover(config) {
  const found = await discoverOnLan({ timeoutMs: 4000 });   // SSDP / mDNS / broadcast
  return {
    candidates: found.map((d) => ({ name: d.friendlyName || d.model || d.ip, ip: d.ip })),
  };
}
```

The app offers those as a pick list and keeps manual entry available, so an empty list
is a fine answer for a protocol you cannot scan. `valueKey` names the property written
into the field (`ip`), `labelKey` the one shown (`name`). The action name is yours —
just keep the schema's `discover.action` in sync (`doimus-tapo-kasa` calls its action
`discoverHubs`).

Traps, all seen in the fleet:

- **Register the handlers before the config guard.** A request that arrives while the
  plugin is unconfigured must get a sentence, not a 20-second timeout.
- **Return an object.** A bare array mostly works, but `{ candidates: [...] }` is the
  documented shape; an accidental throw becomes an opaque 502.
- **Discovery is a convenience, not a precondition.** Hue/Sonos/WeMo/TRADFRI can be
  found by SSDP/mDNS; ESPHome and Meross cannot be scanned at all — their address field
  stays optional and the plugin logs a clear line when it is empty.
- **Never mark a field required because discovery usually fills it.** If discovery
  fails, the user is stuck at save time with a 422 naming that field.

## Reusable helpers

These are the fleet's copies of a small set of helpers. Reuse them instead of adding
a dependency.

### `httpFetch` — fetch-compatible over `node:http`

The canonical 115-line helper, byte-identical in `doimus-hue`, `doimus-bold`,
`doimus-airmega` and `doimus-ariston-heater`. The `create-plugin` scaffold ships it as
`http.js`, so a new plugin already has it — copy the file into an existing repo, or
`require` the local copy. Do **not** reach for global `fetch`/undici.

(Not every HTTP plugin vendors it: `doimus-shelly`, `doimus-wemo`, `doimus-esphome`,
`doimus-govee`, `doimus-aprica` and `doimus-switchbot` call `node:http`/`node:https`
directly, which is fine — the rule is "not global `fetch`", not "must use this file".)

> The full 115-line source lives with the scaffold —
> [`create-plugin/templates/native-plugin/http.js`](../create-plugin/templates/native-plugin/http.js).
> Copy that file into your repo; it is not reproduced here.

### Everything else

`createLogger`, `retryWithBackoff`, the guarded/epoch poller, `makeDeviceId` and the
`Intl` formatter cache all live in `create-plugin` — reuse those rather than
reinventing them.

## Reference implementations

| What you're building | Read this repo | Why |
|---|---|---|
| Local API + pairing | `doimus-hue` | `httpFetch`, link-button key creation |
| Local, zero-discovery | `doimus-shelly` | static IPs, Gen1 RPC |
| Cloud key + HMAC | `doimus-switchbot` | request signing, device list |
| Cloud GraphQL + meter | `doimus-octopus` | clean tests, energy change-guard, response-size guard |
| Hub OAuth | `doimus-bold` | `doimus.oauth` + `getOAuthToken` |
| First-run account linking | `doimus-tuya` | `doimus.setup` + `onAction` + QR |
| Huge multi-protocol plugin | `doimus-tuya` | 42-file test suite, `retryWithBackoff`, local+cloud |
| Adaptive polling + `metadata.ui` | `doimus-ariston-heater` | in-flight guard, backoff, descriptor |
| MQTT | `doimus-mqtt` | subscribe/publish, payload templates |
| BLE | `doimus-ble-presence` | noble scan lifecycle, RSSI debounce |
| Zigbee | `doimus-zigbee` | herdsman + converters, expose→capability mapping |
| Z-Wave | `doimus-zwave` | zwave-js driver lifecycle |
| Camera / live view | `doimus-tapo-kasa` | ffmpeg relay, epoch poller, `stream_idle` teardown, LAN sweep |
| LAN discovery | `doimus-tapo-kasa/TapoDiscovery.js` | subnet detect, broadcast + unicast sweep |
