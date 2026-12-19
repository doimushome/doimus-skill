---
name: doimus-plugin-test-and-ship
description: Test, wire CI for, and publish a Doimus plugin — node:test against a mocked hub API, the fleet's GitHub Actions workflow and secret scan, and submission to the plugin registry.
version: 1.1.0
tags: [doimus, plugin, testing, ci, release, registry]
---

# Test and ship a Doimus plugin

Writing the plugin is half the job. This covers proving it works without hardware,
keeping CI green, and getting it into the registry where users can install it.

## Unit tests

Use Node's built-in runner — no jest/vitest. The fleet convention:

```json
{ "scripts": { "test": "node --test test/*.test.js" } }
```

```
test/
├── plugin.test.js        # start/registration/command behaviour
├── state-mapper.test.js  # pure value → state-key mapping
└── local/helpers.js      # (optional) shared fakes/fixtures
```

**Two seams make everything testable:** a mocked `api` object and an injected
transport. The scaffold has both; `doimus-octopus` is the smallest clean example,
`doimus-tuya` (42 files) the richest.

### Mock the hub API

```javascript
function makeFakeApi() {
  const registered = [];
  const updates = [];
  const logs = [];
  const commands = [];
  return {
    registered, updates, logs, commands,
    log: (level, msg) => logs.push({ level, msg }),
    registerDevice: (d) => registered.push(d),
    updateDeviceState: (deviceId, state) => updates.push({ deviceId, state }),
    onCommand(handler) { this.commandHandler = handler; return () => { this.commandHandler = null; }; },
    // Cross-device members, for orchestrator/intelligence plugins. A fake
    // without them lets a plugin that calls them pass only by accident
    // (the old always-true onAction guard hid exactly that).
    subscribeDeviceEvents() { this.subscribed = true; },
    onDeviceSnapshot(handler) { this.snapshotHandler = handler; return () => { this.snapshotHandler = null; }; },
    onDeviceEvent(handler) { this.deviceEventHandler = handler; return () => { this.deviceEventHandler = null; }; },
    setDeviceValue(deviceId, key, value) { commands.push({ deviceId, key, value }); },
    onAction(handler) { this.actionHandler = handler; return () => { this.actionHandler = null; }; },
    getConfig() { return this.config ?? {}; },
  };
}
```

### Inject the transport

Keep all hardware I/O behind one factory so a test can swap it:

```javascript
function makeFakeTransport({ state = { on: false }, fail = null } = {}) {
  const calls = [];
  return {
    calls,
    async getState() { if (fail) throw new Error(fail); return { ...state }; },
    async setOn(v) { calls.push(["setOn", v]); state.on = v; },
  };
}

plugin.__setTransport(() => makeFakeTransport({ state: { on: true } }));
plugin.start({ ip: "192.168.1.50" }, api);
await plugin.__pollOnce();                       // deterministic, no timer wait
assert.strictEqual(api.updates.at(-1).state.on, true);
plugin.stop();
```

### What to cover

- `start()` registers the expected device(s) — the right `type`, `capabilities`.
- Command mapping: `onCommand` → the right transport call, and the state confirmation.
- Config parsing/validation — a missing required field logs an error and registers nothing.
- State mapping tables (unit scaling, enum→number, `heating_state` derivation).
- Offline path: transport throws → `online: false` and a warn log.
- `setConfig()` → old instance torn down, new one built with the new config.
- `stop()` is idempotent and safe before `start()`.

Keep hardware I/O out of unit tests. Test protocol framing (handshakes, packet
building) with captured fixtures — `doimus-tuya/test/local/helpers.js` shows the
pattern.

## Local smoke test against a real hub

Unit tests can't prove the plugin installs. Before publishing:

```bash
# From the hub host — install straight from your working copy's git URL
curl -X POST http://<hub-ip>:8080/api/v1/plugins/install \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" \
  -d '{"package":"doimus-foo","repository":"https://github.com/you/doimus-foo","config":{}}'
```

Then load the plugin in the app and watch its logs (the hub streams `plugin_log`
over the WebSocket; `GET /api/v1/plugins/:id/health` gives status + memory). Check
that: the devices appear, a command actually moves the hardware, and the state
comes back. A green test suite with a plugin that never registered a device is the
most common "done" that isn't.

## CI

This is the workflow the scaffold ships (`.github/workflows/ci.yml`) and the shape
every plugin repo should have. In practice the fleet has drifted: most repos carry the
manifest/schema/syntax and secret-scan steps but **not** the test step below, so copy the
scaffold rather than an existing repo.

> The canonical workflow is not reproduced here — copy the scaffold's
> [`create-plugin/templates/native-plugin/.github/workflows/ci.yml`](../create-plugin/templates/native-plugin/.github/workflows/ci.yml).

- The default branch is `main` — adjust `on.push.branches` if yours is `master`.
- **Commit a `package-lock.json`** whenever you have dependencies, or `npm ci` fails.
- The test step runs `npm ci && npm test` unguarded: a plugin with no `test` script
  fails CI, so add the script and the lockfile before the first push.

### `.gitleaks.toml`

> Base config: copy the scaffold's
> [`create-plugin/templates/native-plugin/.gitleaks.toml`](../create-plugin/templates/native-plugin/.gitleaks.toml).

If your tests carry synthetic keys or captured protocol fixtures, add a rule
allowlist rather than removing the scan:

```toml
[[rules]]
id = "generic-api-key"
  [rules.allowlist]
  description = "Test fixtures carry synthetic keys, not real credentials"
  paths = ['''^test/''']
```

## Repo hygiene

Every plugin repo carries the same small set of files:

| File | Content |
|---|---|
| `.gitignore` | `node_modules/`, `*.log`, `.env`, and `data/` (persistence lands there) |
| `LICENSE` | The licence of the upstream you derive from — see **Licensing** below |
| `NOTICE` | Only when you derive from another project — see **Licensing** below |
| `README.md` | Title + one line, `## Setup` (numbered, with where each credential comes from), `## Config` table, `## Devices` table, `## Tests`, `## License` |
| `.gitleaks.toml` | as above |
| `.github/workflows/ci.yml` | as above |
| `SECURITY.md` | Private-disclosure contact (`https://doimus.com/support`) pointing at `doimus.com/security` |

## Licensing

**A plugin's licence is the licence of the upstream it derives from.** A blanket MIT is
only right when you wrote everything yourself.

| Upstream's licence | Your plugin ships | What you must add |
|---|---|---|
| MIT / ISC / BSD | **MIT** | `NOTICE` with the upstream's copyright notice and its licence text |
| **Apache-2.0** | **Apache-2.0** | `NOTICE`, the upstream's licence text, a per-file header on the ported files |
| **GPL / AGPL** | **MIT** — but only if you reimplement the derived surface | `NOTICE` recording that no upstream code is included |
| none | **MIT** | nothing |

The copyright holder is the individual, not the project name: `Copyright (c) <years> Matteo
Crippa`. A brand name is not a legal person.

**When you port from another project** — a Homebridge plugin, a reference library —
you owe it four things, and a README credit is not one of them:

1. A `NOTICE` file naming the upstream, its licence, its copyright line, its URL, and a
   **statement of changes** ("the HomeKit accessory layer was replaced by the Doimus native
   plugin API; …").
2. A copy of the upstream's licence text, in the `NOTICE` file.
3. A per-file header on each ported file:

   ```javascript
   // SPDX-License-Identifier: Apache-2.0
   //
   // Ported from homebridge-foo (Apache-2.0) — https://github.com/someone/homebridge-foo
   // Copyright (c) 2020 Someone
   // Modified for Doimus: the accessory layer was replaced by the Doimus native plugin API.
   //
   // Full attribution and the upstream licence text: see NOTICE.
   ```

   A `"use strict"` directive must stay the first statement in the file — put the header
   *after* it, or the directive silently stops applying.
4. The upstream's licence in `package.json`'s `license` field, matching the `LICENSE` file.

**Never copy a GPL upstream's code into a plugin you ship as MIT.** Either reimplement the
derived surface independently — device model identifiers and protocol constants are facts
and interfaces, not copyrightable expression — or ship the plugin under the GPL. If you
reimplement, say so plainly in the `NOTICE`: *"No code from this project is included; the
implementation was written independently against the documented protocol."*

**Check what you actually copied.** A `Based on` line in a README is an assertion you have
to back up. Compare your source against the upstream before claiming derivation — and
before you trust a claim someone else made about your repo. The fleet's own policy lives in
[`doimus-plugins/policy/licenses.json`](https://github.com/doimushome/doimus-plugins) and
`scripts/check-licenses.mjs` enforces it.

Setup docs are a deliverable, not an afterthought: name the exact app, menu and
field a credential comes from. "Get your token from the vendor dashboard" is not
followable.

## Publish to the registry

The hub reads [`doimus-plugins/plugins.json`](https://github.com/doimushome/doimus-plugins)
and installs by **cloning the `repository` URL** — so your plugin must be pushed to
a public git repo first. npm publishing is optional and legacy; the git URL is what
matters.

1. Push your plugin repo to GitHub.
2. Fork `doimus-plugins` and add one entry, keeping the array **sorted by `id`**:

   ```json
   {
     "id": "doimus-foo",
     "repository": "https://github.com/you/doimus-foo",
     "display_name": "Foo",
     "description": "One line on what it does",
     "category": "Lighting",
     "icon": "💡",
     "tags": ["light", "bulb"]
   }
   ```

3. Run the validator locally before opening the PR:

   ```bash
   node scripts/validate-registry.js   # → OK: N plugin(s) validated
   ```

4. Open the PR — the template has the checklist.

### Validator rules (CI enforces these)

- `plugins.json` is a JSON array; entries sorted by `id`; no duplicate `id`.
- Required, non-empty strings: `id`, `repository`, `display_name`, `category`.
- `icon` is a required, non-empty string (a single emoji).
- `tags` is a required array of at least **2** lowercase strings, each matching
  `^[a-z0-9][a-z0-9-]*$`.
- `repository` starts with `https://`.
- `id` matches `^[a-z0-9][a-z0-9-]*$` — it is the **directory the hub clones into**,
  never an npm scope. `@doimus/foo` is invalid; `doimus-foo` is correct.

### Categories

`Air Quality`, `Appliances`, `Climate`, `Energy`, `Hub`, `Lighting`, `Security`,
`Sensor`, `Switches`, `Utility`.

### Requirements the PR template checks

- `package.json` contains a `doimus` block (`"type": "native"`).
- `config.schema.json` exists and parses.
- CI is present and passing (manifest/schema/syntax, tests, secret scan).
- The performance checklist: heavy SDKs required inside `start()`, `node:https` over
  `fetch`, `Intl` formatters cached, pollers guarded and `unref()`'d, `host: "shared"`
  only for socket-less plugins.

## Versioning

- Start at `1.0.0`; `version` must be valid semver (CI checks it).
- There are no tags or GitHub Releases to cut. The hub tracks your git `HEAD` and
  updates/rolls back a plugin by commit: a push to your default branch **is** a
  release, and the hub detects an available update by comparing the installed commit
  with the repository's remote `HEAD` (`GET /api/v1/plugins/updates`), not by version
  strings. Do not add a version field to `plugins.json` — the repo is the source of
  truth.
- Bump the version for a behaviour change users would notice so the version shown in
  the app stays honest. A breaking change (removed capability/device, changed config
  shape) means installed hubs may need a re-configure, so say so in the README.
- The hub hashes `package.json` and your `main` file for integrity — a hand-edit on a
  running hub can block the next start; reinstall or restart cleanly.

## Coupling to note

`doimus-core` embeds a fallback mirror of the registry
(`backend/internal/catalog/catalog.json`) synced by `make sync-catalog`, and its own
CI asserts the fallback still covers every catalogued plugin. Adding a plugin to
`plugins.json` may require running that sync in the hub repo to keep **its** CI green
— it is not part of this repo's CI, but it will fail if ignored.
