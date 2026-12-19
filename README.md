# Doimus Skills

A collection of opencode skills for the [Doimus](https://github.com/doimushome/doimus-core) smart home platform.

## Skills

The Doimus runtime targets native plugins only.

| Skill | Description |
|---|---|
| [`create-plugin`](./create-plugin/SKILL.md) | Build a native Doimus plugin: hub plugin API, device/state contract, permissions, config schema, first-run setup and OAuth hooks, `metadata.ui` descriptors, lifecycle, memory and co-hosting. Ships a [scaffold](./create-plugin/templates/README.md). |
| [`plugin-recipes`](./plugin-recipes/SKILL.md) | Copy-paste recipes per transport — LAN HTTP, cloud REST/OAuth, credential bootstrap, MQTT, BLE, Zigbee/Z-Wave, cameras, LAN discovery, energy meters, setup actions. |
| [`plugin-test-and-ship`](./plugin-test-and-ship/SKILL.md) | Test with `node:test` and a mocked hub API, the fleet's GitHub Actions workflow and secret scan, repo hygiene, and submission to the plugin registry. |
| [`plugin-troubleshooting`](./plugin-troubleshooting/SKILL.md) | Symptom → cause → fix for installs, devices, controls, cameras and notifications, plus a debug toolkit and real traps from the plugin fleet. |
| [`migrate-homebridge`](./migrate-homebridge/SKILL.md) | One-time migration guide: convert a Homebridge npm plugin to native Doimus. |

### Where to start

New plugin → `create-plugin`, copy `create-plugin/templates/native-plugin`, then pick your transport in `plugin-recipes`. Before publishing, run through `plugin-test-and-ship`. When something misbehaves, `plugin-troubleshooting`.

Building an intelligence service — a plugin that coordinates other plugins' devices, like adaptive lighting? Read the [intelligence guide](https://github.com/doimushome/doimus-core/blob/main/docs/intelligence.md) first. It is still a native plugin; no new skill or process type.

## Usage

Install in any opencode-compatible project:

```bash
# From a repo clone or submodule
ln -s <path-to>/doimus-skill/* <target>/.opencode/skills/

# Or copy individual skills
cp -r create-plugin <target>/.opencode/skills/
```

Or reference from `opencode.json`:

```json
{
  "skills": {
    "paths": ["plugin/doimus-skill"]
  }
}
```

### Using the scaffold

```bash
cp -r <path-to>/doimus-skill/create-plugin/templates/native-plugin ../doimus-mydevice
cd ../doimus-mydevice && npm test
```

See [`create-plugin/templates/README.md`](./create-plugin/templates/README.md) for rename steps and file purposes.

## Contributing

Each skill is a directory with a `SKILL.md` carrying `name`, `description`, `version` and `tags` frontmatter. **Bump the frontmatter `version` on every material change** — that is the only release signal authors get. Keep measured numbers (memory, timings) identical across skills and `doimus-core/PLUGIN.md`; if they change, update all of them in the same pass.

## License

Released under the [Apache License 2.0](LICENSE.md).
The Doimus name and logo are trademarks and are not licensed under this license.