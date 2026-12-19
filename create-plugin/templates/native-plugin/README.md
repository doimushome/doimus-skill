# doimus-foo

Doimus plugin for Foo devices — one line on what it controls and how it reaches
it (cloud API, local LAN, MQTT, BLE, a hub).

## Setup

1. Install the plugin from the Doimus app's **Add plugin** catalog (or paste this
   repo's git URL under **Manual**).
2. Open the plugin's **Configure** screen and fill in the fields below.
3. Save — the devices appear in the dashboard within a few seconds.

<!-- If this plugin needs credentials, say exactly where to get them: which app,
     which menu, which field. "Get your token from the vendor dashboard" is not
     followable — name the screen and the button. -->

## Config

| Field | Required | Description |
|---|---|---|
| IP Address | yes | The device's LAN address. Reserve it in your router so it does not change. |
| Device name | no | Shown in the app. Defaults to `Foo Switch`. |
| Local API token | no | Only needed if you enabled auth on the device. |
| Poll interval | no | How often to read the device, in seconds (default 10). |

## Devices

| Device | Type | Capabilities |
|---|---|---|
| Foo Switch | `switch` | `on`, `online` |

## Tests

```bash
npm test
```

## License

MIT — see [LICENSE](./LICENSE).

If this plugin is derived from another project, its licence is **the upstream's**, not
MIT by default: ship that licence, add a `NOTICE` file with the upstream's attribution and
a statement of changes, and put a header on each ported file. See
[Licensing](../../plugin-test-and-ship/SKILL.md#licensing).
