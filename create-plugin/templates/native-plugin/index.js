"use strict";

// Doimus native plugin scaffold — a LAN switch.
//
// Copy the directory, rename every `doimus-foo` / `Foo` / `foo`, then replace
// the body of `defaultTransport()` with your device's protocol. Everything
// else (lifecycle, polling, command wiring, teardown) is the pattern the fleet
// settled on and can stay as-is.
//
// See ../../SKILL.md for the full API and the companion skills for
// transport-by-transport recipes.

const { httpFetch } = require("./http");

const MAX_POLL_MS = 60000; // ceiling while the device is offline
const REQUEST_TIMEOUT_MS = 5000;

let active = null;
let disposeCommand = null;
let disposeAction = null;
let log = null;

// ── Transport ────────────────────────────────────────────────────────────────
// All hardware access lives behind this factory, so the plugin logic can be
// tested with no device attached (see test/plugin.test.js). HTTP goes through
// ./http (httpFetch) rather than the global fetch — undici costs ~13 MiB RSS a
// process; see ../../SKILL.md.

function defaultTransport(config) {
  const base = `http://${config.ip}`;
  const auth = config.token ? { Authorization: `Bearer ${config.token}` } : {};
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return {
    async getState() {
      const res = await httpFetch(`${base}/state`, { headers: auth, signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    async setOn(value) {
      const res = await httpFetch(`${base}/state`, {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ on: value }),
        signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    },
  };
}

let transport = defaultTransport;

// Test seam: swap the transport factory. Never called by the hub.
function __setTransport(factory) {
  transport = factory || defaultTransport;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

// Stable across restarts — the LAN address is the identifier here. Swap in a
// serial, MAC or cloud id when the device has one: a random id orphans the
// device and the hub deletes it.
function makeDeviceId(config) {
  return `foo-${config.ip}`;
}

// ── Polling ──────────────────────────────────────────────────────────────────
// Recursive setTimeout with an in-flight guard, a teardown guard and unref'd
// timers: a slow poll can never overlap, an offline device backs off, and a
// pending poll can not resurrect a timer after stop()/setConfig().

async function refresh(state) {
  if (state.inflight || state.stopped) return;
  state.inflight = true;
  try {
    const device = await state.client.getState();
    state.backoff = state.baseMs;
    state.api.updateDeviceState(state.deviceId, {
      on: Boolean(device.on),
      online: true,
    });
  } catch (err) {
    log("warn", `Poll failed: ${err.message}`);
    state.api.updateDeviceState(state.deviceId, { online: false });
    state.backoff = Math.min(state.backoff * 2, MAX_POLL_MS);
  } finally {
    state.inflight = false;
    schedule(state, state.backoff);
  }
}

function schedule(state, delayMs) {
  if (state.stopped) return;
  state.timer = setTimeout(() => refresh(state), delayMs);
  state.timer.unref(); // a pending poll must not keep the process alive
}

// Test seam: run one poll deterministically instead of waiting on the timer.
function __pollOnce() {
  return active ? refresh(active) : Promise.resolve();
}

// ── Setup actions ────────────────────────────────────────────────────────────
// The app's config sheet drives these through the hub: `testConfig` backs the
// "Test connection" button (declared as `doimus.test_action` in package.json).

function wireActions(api) {
  return api.onAction(async (action) => {
    const config = api.getConfig() || {};

    if (action === "testConfig") {
      if (!config.ip) return { ok: false, message: "Enter the device IP address first." };
      try {
        const device = await transport(config).getState();
        return { ok: true, message: `Connected — switch is ${device.on ? "on" : "off"}.` };
      } catch (err) {
        // Resolved, not thrown: the message is shown to the user verbatim.
        return { ok: false, message: `Could not reach ${config.ip}: ${err.message}` };
      }
    }

    throw new Error(`unknown action: ${action}`);
  });
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

function start(config, api) {
  log = (level, msg) => api.log(level, `[Foo] ${msg}`);

  // Registered before the config check: an unconfigured plugin must still be
  // able to answer "Test connection" with a useful message instead of timing out.
  disposeAction = wireActions(api);

  // The one handle for the running plugin: the api (setConfig() re-initialises
  // against it), the client, the device and the timer. It stays `stopped` —
  // nothing polls — until the config below passes.
  active = {
    api,
    client: null,
    deviceId: null,
    timer: null,
    baseMs: 0,
    backoff: 0,
    inflight: false,
    stopped: true,
  };

  // Validate config BEFORE requiring any heavy SDK or opening a socket.
  if (!config.ip) {
    log("error", "Missing required config: ip");
    return;
  }

  const deviceId = makeDeviceId(config);
  const client = transport(config);
  // The schema already defaults poll_seconds to 10 — 10 is the fallback when
  // the field is absent.
  const baseMs = Math.max(2, Number(config.poll_seconds) || 10) * 1000;

  api.registerDevice({
    id: deviceId,
    name: config.name || "Foo Switch",
    type: "switch",
    capabilities: ["on", "online"],
    state: { on: false, online: true },
  });

  // onCommand returns a disposer — keep it so a re-start() after setConfig()
  // does not leave the previous handler attached.
  disposeCommand = api.onCommand(async (id, key, value) => {
    if (id !== deviceId || key !== "on") return;
    try {
      await client.setOn(value);
      api.updateDeviceState(deviceId, { on: value });
    } catch (err) {
      log("error", `Failed to set on=${value}: ${err.message}`);
    }
  });

  active.client = client;
  active.deviceId = deviceId;
  active.baseMs = baseMs;
  active.backoff = baseMs;
  active.stopped = false;
  schedule(active, baseMs);
}

function setConfig(config) {
  const api = active && active.api;
  if (!api) return;
  stop();
  start(config, api);
}

function stop() {
  if (active) {
    active.stopped = true; // a late refresh() in `finally` can no longer re-arm a timer
    if (active.timer) clearTimeout(active.timer);
    active = null;
  }
  if (disposeCommand) {
    disposeCommand();
    disposeCommand = null;
  }
  if (disposeAction) {
    disposeAction();
    disposeAction = null;
  }
  log = null;
}

module.exports = { start, setConfig, stop, __setTransport, __pollOnce };
