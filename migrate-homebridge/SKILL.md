---
name: doimus-migrate-homebridge
description: One-time migration guide to convert a Homebridge npm plugin to a native Doimus plugin.
version: 1.3.0
tags: [doimus, homebridge, migration, conversion, hap]
---

# Migrate Homebridge → Doimus

> Migration-only skill: Doimus runtime supports native plugins only. This skill exists to help move legacy Homebridge plugins to native Doimus.

Convert Homebridge plugins to the native Doimus format — drop the 1800-line HAP shim and all homebridge/hap-nodejs dependencies. Result: ~15-30 MB memory, ~30-80 ms startup, hardware-client deps only.

The target layout is the `create-plugin` scaffold — copy
[`create-plugin/templates`](../create-plugin/templates/README.md) and
replace its transport with the hardware code you preserved below. For the hub
contract, transports and pitfalls, see the companion skills: `plugin-recipes`,
`plugin-test-and-ship`, `plugin-troubleshooting`.

## Before/After Comparison

| Layer | Homebridge plugin | Doimus native |
|---|---|---|
| Runtime | runner.js (1800 lines HAP emulation) | runner-native.js (~140 lines) |
| API | `api.registerPlatform()` + HAP services | `api.registerDevice()` |
| Dependencies | homebridge + hap-nodejs tree | Hardware client only |
| Memory | ~100 MB | ~15-30 MB |
| Startup | 200-500ms | 30-80ms |

## Mapping Tables

### HAP Service → Doimus DeviceType

| HAP Service | Doimus type |
|---|---|
| `Lightbulb` | `light` |
| `Switch` | `switch` |
| `Outlet` | `outlet` |
| `Fan` / `Fanv2` | `fan` |
| `LockMechanism` | `lock` |
| `WindowCovering` | `blind` |
| `Thermostat` | `thermostat` (heat-only) |
| `HeaterCooler` (reversible, cool + heat) | `air_conditioner` |
| `MotionSensor`, `ContactSensor`, `LeakSensor`, `TemperatureSensor`, `HumiditySensor` | `sensor` |
| `Camera` | `camera` |
| `Doorbell` | `doorbell` |
| `Speaker` / `TelevisionSpeaker` | `speaker` |

> Whole-home energy monitors have no clean HAP equivalent — map them to `meter` with
> the `energy` capability (and optionally `tariff_price_per_kwh`), pushing the
> cumulative register value. See `plugin-recipes` → Energy meter.

### Service Priority (multi-service devices)

When a device exposes multiple HAP services, the highest priority determines the type:

```
Thermostat:                100  → thermostat
HeaterCooler (reversible): 100  → air_conditioner
Lightbulb:                90
Switch/Outlet:            80
Fan:                      70
LockMechanism:            70
WindowCovering:           70
Camera/Doorbell:          60
MotionSensor:             50
ContactSensor:            50
LeakSensor:               45
TemperatureSensor:        40
HumiditySensor:           40
```

### HAP Characteristic → Doimus State Key

| HAP Characteristic | Doimus key | Notes |
|---|---|---|
| `On` | `on` | |
| `Brightness` | `brightness` | |
| `ColorTemperature` | `color_temp` | K = 1,000,000 / mired |
| `Hue` | `hue` | |
| `Saturation` | `saturation` | |
| `CurrentTemperature` | `temperature` | |
| `CurrentRelativeHumidity` | `humidity` | |
| `MotionDetected` | `motion` | Already boolean |
| `ContactSensorState` | `contact` | 1→true, 0→false |
| `LockCurrentState` | `locked` | |
| `BatteryLevel` | `battery` | |
| `StatusLowBattery` | `battery_low` | 1→true, 0→false |
| `TargetTemperature` | `target_temp` | |
| `CurrentHeatingCoolingState` | `heating_state` | 0=off, 1=heat, 2=cool |
| `TargetHeatingCoolingState` | `heating_mode` | 0=off, 1=heat, 2=cool, 3=auto |
| `CurrentPosition` / `TargetPosition` | `position` | 0=closed, 100=open |
| `LeakDetected` | `leak` | 1→true, 0→false |
| `SmokeDetected` | `smoke` | 1→true, 0→false |
| `OccupancyDetected` | `occupancy` | 1→true, 0→false |
| `OutletInUse` | `outlet_in_use` | 1→true, 0→false |
| `Active` | `active` | |

### Power/Energy Eve Characteristics

| Eve characteristic | Doimus key |
|---|---|
| `Watts`, `cur_power`, `power_w`, `E863F10D` | `power` |
| `Voltage`, `Volts`, `cur_voltage` | `voltage` |
| `Amperes`, `cur_current`, `E863F126` | `current` |
| `TotalConsumption`, `kWh`, `E863F10C` | `energy` |

## Conversion Steps

### Step 1 — Read the source
- Check `package.json` → `main` field for entry point
- Read the entry point file
- Identify: `registerPlatform()` or `registerAccessory()`?

### Step 2 — Identify Platform/Accessory classes
```javascript
// Platform pattern:
api.registerPlatform("homebridge-foo", FooPlatform);
// → Look for: class FooPlatform { configureAccessory(accessory) { ... } }

// Accessory pattern:
api.registerAccessory("homebridge-foo", FooAccessory);
// → Look for: class FooAccessory { getServices() { ... } }
```

### Step 3 — Extract hardware communication
**PRESERVE** everything that talks to the device:
- HTTP/MQTT/WebSocket connections
- Authentication and token handling
- Command sending
- Event listening

**DISCARD** everything that deals with HAP:
- `api.hap.Service.*` creation
- `Characteristic.on("set"/"get")` handlers
- `getServices()` method
- `homebridge.registerPlatform` / `registerAccessory`

### Step 4 — Map services to registerDevice calls
```javascript
// BEFORE (Homebridge):
class FooPlatform {
  configureAccessory(accessory) {
    const service = accessory.getService(api.hap.Service.Lightbulb);
    service.getCharacteristic(api.hap.Characteristic.On)
      .on("set", (value, callback) => client.setOn(value));
  }
}

// AFTER (Doimus):
api.registerDevice({
  id: "foo-abc123",
  name: "Foo Light",
  type: "light",
  capabilities: ["on", "brightness"],
  state: { on: false, brightness: 100 },
});

api.onCommand((deviceId, key, value) => {
  if (key === "on") client.setOn(value);
  if (key === "brightness") client.setBrightness(value);
});

client.on("stateChange", (data) => {
  api.updateDeviceState(deviceId, { on: data.power, brightness: data.level });
});
```

### Step 5 — Write config.schema.json
Extract from Homebridge plugin's `config.schema.json` if it exists, or build from `config` usage in the source. See the create-plugin skill for the schema format.

### Step 6 — Set version and add hygiene files
- Set `"version": "1.0.0"` in package.json (fresh lifecycle under Doimus)
- The rest is the `create-plugin` scaffold's hygiene files — the rules are in
  `plugin-test-and-ship` → [Repo hygiene](../plugin-test-and-ship/SKILL.md#repo-hygiene)
  and [Versioning](../plugin-test-and-ship/SKILL.md#versioning).

### Step 7 — Carry the upstream's licence across

**A port does not get a fresh licence.** The upstream's terms travel with its code, and
Step 3 preserves "everything that talks to the device" — which is where the upstream's
implementation lives.

1. **Read the upstream's licence.** `LICENSE` in its repo, or its `package.json` `license`
   field if it ships none. Record the exact SPDX id, the copyright line, and the URL.
2. **Set the plugin's licence to the upstream's**, and put the same value in
   `package.json`'s `license` field:
   - upstream **MIT / ISC / BSD** → the plugin ships **MIT**, with a `NOTICE` carrying the
     upstream's copyright notice and its licence text.
   - upstream **Apache-2.0** → the plugin ships **Apache-2.0** — you cannot relicense
     Apache-2.0 code to MIT, and Apache-2.0 §4 obliges you to ship the licence, the
     upstream's `NOTICE` attribution, and a notice on every file you changed.
   - upstream **GPL / AGPL** → **stop.** You cannot ship GPL code inside an MIT plugin.
     Reimplement the derived surface independently — the device model identifiers and
     protocol constants are facts and interfaces, not copyrightable expression — and
     record that no upstream code is included. If you cannot, the plugin ships under the
     GPL, and that is a decision for the maintainer, not for you.
3. **Write the `NOTICE`**: the upstream's name, licence, copyright line, URL, the files
   carried across, and a statement of changes.
4. **Put a header on every ported file** — after any `"use strict"` directive, or the
   directive stops applying:

   ```javascript
   // SPDX-License-Identifier: Apache-2.0
   //
   // Ported from homebridge-foo (Apache-2.0) — https://github.com/someone/homebridge-foo
   // Copyright (c) 2020 Someone
   // Modified for Doimus: the accessory layer was replaced by the Doimus native plugin API.
   //
   // Full attribution and the upstream licence text: see NOTICE.
   ```

5. **Fix the README's credit line.** "Based on X (MIT)" is an assertion you have to back
   up — name the upstream's *actual* licence, and say "ported from" only if you really
   ported it.

A `Based on` line in a README is not attribution that discharges the upstream's terms.
The rules are in `plugin-test-and-ship` → [Licensing](../plugin-test-and-ship/SKILL.md#licensing).

## Edge Cases

### Multi-service device (light + temperature sensor)
```javascript
api.registerDevice({
  type: "light",  // Lightbulb priority 90 > TemperatureSensor 40
  capabilities: ["on", "brightness", "temperature"],
  state: { on: false, brightness: 100, temperature: 22.5 },
});
```

### AccessoryInformation
Ignore. Metadata (Model, Manufacturer, SerialNumber) is not state data. Use serial for device ID only.

### Image / Visual assets

Homebridge plugins that push images with base64 — `characteristic.updateValue(base64Data)` for
snapshots, or a custom characteristic for weather icons — use
[`api.updateDeviceImage()`](../create-plugin/SKILL.md#device-images) instead (pass a raw `Buffer`,
not a base64 string; the create-plugin skill documents the signature and the endpoint it serves).

### Push-based plugins (updateCharacteristic / setValue)
```javascript
// Before: characteristic.updateValue(newValue)
// After:
api.updateDeviceState(deviceId, { key: newValue });
```

## Verification

Map every HAP service to a Doimus `type` and every characteristic to a state
key with the tables above, keep only the non-HAP dependencies from Step 3, and
check the result against the API contract in `create-plugin` →
[Plugin API](../create-plugin/SKILL.md#plugin-api).
