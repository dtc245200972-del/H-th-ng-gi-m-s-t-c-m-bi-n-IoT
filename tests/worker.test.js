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
  const processReading = createReadingProcessor({
    sensors: [sensor],
    persistReading: async (reading) => persisted.push(reading),
    saveSensors: async () => { savedSensorCount += 1; },
  });

  await processReading({
    messageId: "message-1",
    sensorId: "sensor-1",
    value: 31,
    unit: "°C",
    recordedAt: "2026-12-23T00:00:00.000Z",
  });

  assert.equal(persisted[0].thresholdStatus, "above_threshold");
  assert.equal(persisted[0].sensorId, "sensor-1");
  assert.equal(sensor.status, "online");
  assert.equal(sensor.lastSeenAt, "2026-12-23T00:00:00.000Z");
  assert.equal(savedSensorCount, 1);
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
