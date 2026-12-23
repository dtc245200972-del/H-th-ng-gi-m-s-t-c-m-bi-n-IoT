const assert = require("node:assert/strict");
const test = require("node:test");
const { Pool } = require("pg");
const { getLatestReading, searchReadings } = require("../database");

test("latest-reading query returns a reading or null", async (t) => {
  const reading = {
    id: "reading-1",
    sensorId: "sensor-1",
    value: 24,
    unit: "°C",
    recordedAt: "2026-12-23T00:00:00.000Z",
    thresholdStatus: "normal",
  };
  const calls = [];
  t.mock.method(Pool.prototype, "query", async function query(text, parameters) {
    calls.push({ text, parameters });
    return { rows: [reading] };
  });

  assert.deepEqual(await getLatestReading("sensor-1"), reading);
  assert.deepEqual(calls[0].parameters, ["sensor-1"]);
  assert.match(calls[0].text, /ORDER BY recorded_at DESC, processed_at DESC, id DESC/);
  assert.match(calls[0].text, /LIMIT 1/);
});

test("history search parameterizes filters and returns a page with total count", async (t) => {
  const reading = { id: "reading-2", value: 26, thresholdStatus: "normal" };
  const calls = [];
  t.mock.method(Pool.prototype, "query", async function query(text, parameters) {
    calls.push({ text, parameters });
    return text.includes("COUNT(*)")
      ? { rows: [{ total: "21" }] }
      : { rows: [reading] };
  });

  const result = await searchReadings("sensor-1", {
    start: "2026-12-01T00:00:00.000Z",
    end: "2026-12-23T23:59:59.000Z",
    minValue: 20,
    maxValue: 30,
    thresholdStatus: "normal",
    page: 2,
    limit: 10,
  });

  assert.deepEqual(result, { readings: [reading], total: 21 });
  assert.deepEqual(calls[1].parameters, [
    "sensor-1",
    "2026-12-01T00:00:00.000Z",
    "2026-12-23T23:59:59.000Z",
    20,
    30,
    "normal",
    10,
    10,
  ]);
  assert.match(calls[1].text, /recorded_at >= \$2/);
  assert.match(calls[1].text, /threshold_status = \$6/);
  assert.match(calls[1].text, /LIMIT \$7 OFFSET \$8/);
});
