# Plugin scaffold

A working native Doimus plugin you copy instead of typing from scratch. It is not
an example to read — it is the starting point: the files below are the minimum a
plugin repo needs to pass the fleet's CI, and the code already follows the
lifecycle rules (lazy requires, a guarded poller, `unref()`'d timers, the
`setConfig` re-init, an `onCommand` disposer).

## Use it

```bash
cp -r native-plugin ../doimus-mydevice     # or anywhere outside this repo
cd ../doimus-mydevice
```

Then:

1. **Rename.** Replace `doimus-foo` → `doimus-mydevice`, `Foo` → your device name,
   and `foo-` (the device-id prefix) everywhere. `grep -r foo .` should return
   nothing useful when you are done.
2. **Replace the transport.** `index.js` has a single `defaultTransport(config)`
   factory that currently speaks plain HTTP to a fake `/state` endpoint. Put your
   protocol there — see `plugin-recipes` for a recipe per transport (cloud REST,
   hub OAuth, MQTT, BLE, Zigbee/Z-Wave, camera, LAN discovery).
3. **Map the state.** Set the right `type` and `capabilities` in
   `registerDevice`, and translate the vendor's values into the Doimus state keys.
4. **Write the schema.** `config.schema.json` drives the app's config form and the
   hub validates a saved config against it. Keep the
   `{ "schema": { "type": "object", "properties": { … } } }` shape, mark every secret
   `"format": "password"`, and tuck tuning fields behind `"advanced": true`. See
   `create-plugin` → Config Schema for the four keys that keep the form small.
5. **Run it.**

   ```bash
   npm install      # no deps yet, but this creates the lockfile CI wants
   npm test
   node --check index.js
   ```

Each file:

| File | Why it is here |
|---|---|
| `package.json` | Manifest the hub reads; `main` entry, the `doimus` block, the `test` script |
| `index.js` | `start` / `setConfig` / `stop`, the transport seam, the guarded poller, and the `testConfig` setup action |
| `http.js` | The vendored `httpFetch` client over `node:http`/`node:https` — use it instead of the global `fetch` (undici costs ~35 MiB RSS a process) |
| `config.schema.json` | The app's config form (required) |
| `README.md` | What a plugin repo looks like for a visitor |
| `LICENSE` | MIT, the fleet default — **unless you derive from another project, in which case it is the upstream's licence**. See [Licensing](../../plugin-test-and-ship/SKILL.md#licensing) |
| `NOTICE` | Only when you derive from another project: the upstream's attribution, its licence text, and a statement of changes |
| `.gitignore` | Also ignores `data/`, where persistence lands |
| `.gitleaks.toml` | Secret scan config used by CI |
| `.github/workflows/ci.yml` | Manifest/schema/syntax check, tests, secret scan |
| `test/plugin.test.js` | `node:test` suite with a mocked hub API and a fake transport |

Once it works locally, follow `plugin-test-and-ship` to push it and add it to the
plugin registry.
