"use strict";

// Unit tests for the plugin. No device and no hub: the hub API is a plain
// object that records calls, and the transport is swapped for a fake through
// the plugin's `__setTransport` seam.
//
// Run with: npm test   (node --test test/*.test.js)

const test = require("node:test");
const assert = require("node:assert");

const plugin = require("../index");

function makeFakeApi() {
  const registered = [];
  const updates = [];
  const logs = [];
  return {
    registered,
    updates,
    logs,
    config: {},
    log(level, msg) {
      logs.push({ level, msg });
    },
    registerDevice(device) {
      registered.push(device);
    },
    updateDeviceState(deviceId, state) {
      updates.push({ deviceId, state });
    },
    getConfig() {
      return this.config;
    },
    onCommand(handler) {
      this.commandHandler = handler;
      return () => {
        this.commandHandler = null;
      };
    },
    onAction(handler) {
      this.actionHandler = handler;
      return () => {
        this.actionHandler = null;
      };
    },
  };
}

function makeFakeTransport({ state = { on: false }, fail = null } = {}) {
  const calls = [];
  return {
    calls,
    async getState() {
      if (fail) throw new Error(fail);
      return { ...state };
    },
    async setOn(value) {
      calls.push(["setOn", value]);
      state.on = value;
    },
  };
}

// The setup every test needs: a fake api, a fake transport, a started plugin.
// Teardown is handled once, by the hook below.
function setup(config, fake = makeFakeTransport()) {
  const api = makeFakeApi();
  api.config = config;
  plugin.__setTransport(() => fake);
  plugin.start(config, api);
  return api;
}

test.afterEach(() => plugin.stop());

test("registers a switch and publishes the polled state", async () => {
  const fake = makeFakeTransport({ state: { on: true } });
  const api = setup({ ip: "192.168.1.50", name: "Desk lamp" }, fake);

  assert.strictEqual(api.registered.length, 1);
  assert.strictEqual(api.registered[0].type, "switch");
  assert.strictEqual(api.registered[0].name, "Desk lamp");
  assert.ok(api.registered[0].capabilities.includes("on"));

  await plugin.__pollOnce();

  const last = api.updates.at(-1);
  assert.strictEqual(last.deviceId, api.registered[0].id);
  assert.strictEqual(last.state.on, true);
  assert.strictEqual(last.state.online, true);
});

test("maps an app command onto the transport and confirms it", async () => {
  const fake = makeFakeTransport();
  const api = setup({ ip: "192.168.1.51" }, fake);
  const deviceId = api.registered[0].id;

  await api.commandHandler(deviceId, "on", true);

  assert.deepStrictEqual(fake.calls, [["setOn", true]]);
  assert.strictEqual(api.updates.at(-1).state.on, true);
});

test("ignores commands for other devices and other keys", async () => {
  const fake = makeFakeTransport();
  const api = setup({ ip: "192.168.1.53" }, fake);

  await api.commandHandler("some-other-device", "on", true);
  await api.commandHandler(api.registered[0].id, "brightness", 50);

  assert.deepStrictEqual(fake.calls, []);
});

test("reports offline when the device is unreachable", async () => {
  const api = setup({ ip: "192.168.1.52" }, makeFakeTransport({ fail: "ECONNREFUSED" }));

  await plugin.__pollOnce();

  assert.strictEqual(api.updates.at(-1).state.online, false);
  assert.ok(api.logs.some((entry) => entry.level === "warn"));
});

test("logs an error and registers nothing when a required field is missing", () => {
  const api = setup({ name: "No address" });

  assert.strictEqual(api.registered.length, 0);
  assert.ok(api.logs.some((entry) => entry.level === "error"));
});

test("setConfig tears down and re-initialises against the new config", () => {
  const api = setup({ ip: "10.0.0.1" });

  plugin.setConfig({ ip: "10.0.0.2", name: "Renamed" });

  assert.strictEqual(api.registered.length, 2);
  assert.strictEqual(api.registered[0].id, "foo-10.0.0.1");
  assert.strictEqual(api.registered[1].id, "foo-10.0.0.2");
  assert.strictEqual(api.registered[1].name, "Renamed");
});

// ── Setup actions ────────────────────────────────────────────────────────────
// These back the app's "Test connection" button, declared outside this file
// (package.json `doimus.test_action`), so the action name and result shape are
// a contract with the app.

test("testConfig reports the device state through the setup action", async () => {
  const api = setup({ ip: "192.168.1.50" }, makeFakeTransport({ state: { on: true } }));

  const result = await api.actionHandler("testConfig");

  assert.strictEqual(result.ok, true);
  assert.match(result.message, /on/);
});

test("testConfig explains what is missing instead of timing out", async () => {
  const api = setup({});

  // No address: the plugin does not start polling, but it must still answer the
  // action with a sentence the user can act on.
  const result = await api.actionHandler("testConfig");

  assert.strictEqual(api.registered.length, 0);
  assert.strictEqual(result.ok, false);
  assert.match(result.message, /IP address/);
});

test("testConfig surfaces the transport failure verbatim", async () => {
  const api = setup({ ip: "192.168.1.9" }, makeFakeTransport({ fail: "ECONNREFUSED" }));

  const result = await api.actionHandler("testConfig");

  assert.strictEqual(result.ok, false);
  assert.match(result.message, /ECONNREFUSED/);
});

test("an unknown action is rejected", async () => {
  const api = setup({ ip: "192.168.1.50" });

  await assert.rejects(() => api.actionHandler("nope"), /unknown action/);
});
