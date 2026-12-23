const assert = require("node:assert/strict");
const test = require("node:test");
const { InvalidMessageError } = require("../queue");
const { classifyReading, createReadingProcessor } = require("../worker");

test("readings are classified below, within, and above inclusive thresholds", () => {
  const sensor = { minThreshold: 20, maxThreshold: 30 };

  assert.equal(classifyReading(sensor, 19.9), "below_threshold");
  assert.equal(classifyReading(sensor, 20), "normal");
  assert.equal(classifyReading(sensor, 30), "normal");
  assert.equal(classifyReading(sensor, 30.1), "above_threshold");
});

test("worker persists the threshold result and updates sensor status", async () => {
  const sensor = {
    id: "sensor-1",
    code: "TEMP-1",
    unit: "°C",
    minThreshold: 20,
    maxThreshold: 30,
    status: "offline",
  };
  const persisted = [];
  let savedSensorCount = 0;
  const realtimeEvents = [];
  const processReading = createReadingProcessor({
    sensors: [sensor],
    persistReading: async (reading, readingSensor) => {
      persisted.push({ reading, sensor: readingSensor });
      return [];
    },
    saveSensors: async () => { savedSensorCount += 1; },
    broadcastRealtime: (message) => realtimeEvents.push(message),
  });

  await processReading({
    messageId: "message-1",
    sensorId: "sensor-1",
    value: 31,
    unit: "°C",
    recordedAt: "2026-12-23T00:00:00.000Z",
  });

  assert.equal(persisted[0].reading.thresholdStatus, "above_threshold");
  assert.equal(persisted[0].reading.sensorId, "sensor-1");
  assert.equal(persisted[0].sensor, sensor);
  assert.equal(sensor.status, "online");
  assert.equal(sensor.lastSeenAt, "2026-12-23T00:00:00.000Z");
  assert.equal(savedSensorCount, 1);
  assert.deepEqual(realtimeEvents, [{
    type: "sensor.updated",
    data: {
      id: sensor.id,
      status: "online",
      lastSeenAt: "2026-12-23T00:00:00.000Z",
      value: 31,
      unit: "°C",
      recordedAt: "2026-12-23T00:00:00.000Z",
      thresholdStatus: "above_threshold",
    },
  }]);
});

test("worker publishes and marks pending threshold alerts after persistence", async () => {
  const sensor = {
    id: "sensor-1",
    code: "TEMP-1",
    name: "Temperature",
    unit: "°C",
    minThreshold: 20,
    maxThreshold: 30,
    status: "offline",
  };
  const event = { eventId: "event-1", sensorId: "sensor-1", severity: "warning" };
  const actions = [];
  const processReading = createReadingProcessor({
    sensors: [sensor],
    persistReading: async () => [{ eventId: event.eventId, payload: event }],
    saveSensors: async () => {},
    markAlertPublished: async (eventId) => actions.push(`marked:${eventId}`),
    broadcastRealtime: (message) => actions.push(message.type),
  });

  await processReading({
    messageId: "message-1",
    sensorId: sensor.id,
    value: 31,
    unit: sensor.unit,
    recordedAt: "2026-12-23T00:00:00.000Z",
  }, {
    publishAlert: async (publishedEvent) => actions.push(`published:${publishedEvent.eventId}`),
  });

  assert.deepEqual(actions, [
    "sensor.updated",
    "published:event-1",
    "marked:event-1",
    "alert.created",
  ]);
});

test("worker rejects a reading whose unit does not match the sensor", async () => {
  const processReading = createReadingProcessor({
    sensors: [{ id: "sensor-1", code: "TEMP-1", unit: "°C", minThreshold: null, maxThreshold: null }],
    persistReading: async () => assert.fail("Invalid readings must not be persisted."),
    saveSensors: async () => assert.fail("Invalid readings must not update a sensor."),
  });

  await assert.rejects(processReading({
    messageId: "message-1",
    sensorId: "sensor-1",
    value: 30,
    unit: "%",
    recordedAt: "2026-12-23T00:00:00.000Z",
  }), InvalidMessageError);
});
