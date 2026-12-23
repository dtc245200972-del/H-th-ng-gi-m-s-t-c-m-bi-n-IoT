const fs = require("node:fs/promises");
const path = require("node:path");
const { Pool } = require("pg");

const DATA_DIR = path.join(__dirname, "data");
const LEGACY_READINGS_FILE = path.join(DATA_DIR, "readings.json");
const LEGACY_MIGRATION = "legacy-readings-json-to-postgresql-v1";
const MAX_READINGS_PER_SENSOR = 500;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || "postgres://sensorhub:sensorhub-local@localhost:5433/sensorhub",
});

pool.on("error", (error) => {
  console.error("Unexpected PostgreSQL connection error:", error);
});

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS sensor_readings (
      id TEXT PRIMARY KEY,
      sensor_id TEXT NOT NULL,
      value DOUBLE PRECISION NOT NULL,
      unit TEXT NOT NULL,
      recorded_at TIMESTAMPTZ NOT NULL,
      threshold_status TEXT NOT NULL
        CHECK (threshold_status IN ('normal', 'below_threshold', 'above_threshold')),
      processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS sensor_readings_sensor_recorded_idx
    ON sensor_readings (sensor_id, recorded_at DESC)
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

async function saveReading(reading) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO sensor_readings
        (id, sensor_id, value, unit, recorded_at, threshold_status)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO NOTHING`,
      [reading.id, reading.sensorId, reading.value, reading.unit, reading.recordedAt, reading.thresholdStatus],
    );
    await client.query(
      `DELETE FROM sensor_readings
       WHERE sensor_id = $1
         AND id NOT IN (
           SELECT id FROM sensor_readings
           WHERE sensor_id = $1
           ORDER BY recorded_at DESC, processed_at DESC, id DESC
           LIMIT $2
         )`,
      [reading.sensorId, MAX_READINGS_PER_SENSOR],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function getReadings(sensorId, limit) {
  const result = await pool.query(
    `SELECT id, sensor_id AS "sensorId", value, unit,
            recorded_at AS "recordedAt", threshold_status AS "thresholdStatus"
     FROM sensor_readings
     WHERE sensor_id = $1
     ORDER BY recorded_at DESC
     LIMIT $2`,
    [sensorId, limit],
  );
  return result.rows.reverse();
}

async function deleteReadings(sensorId) {
  await pool.query("DELETE FROM sensor_readings WHERE sensor_id = $1", [sensorId]);
}

async function migrateLegacyReadings(sensors, classifyReading) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query("SELECT 1 FROM app_migrations WHERE name = $1", [LEGACY_MIGRATION]);
    if (existing.rowCount) {
      await client.query("COMMIT");
      return;
    }

    let legacyReadings = {};
    try {
      const contents = await fs.readFile(LEGACY_READINGS_FILE, "utf8");
      legacyReadings = JSON.parse(contents);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (!legacyReadings || Array.isArray(legacyReadings) || typeof legacyReadings !== "object") {
      throw new Error("Legacy reading data must be a JSON object.");
    }

    const sensorsById = new Map(sensors.map((sensor) => [sensor.id, sensor]));
    for (const [sensorId, entries] of Object.entries(legacyReadings)) {
      if (!Array.isArray(entries)) throw new Error(`Legacy readings for sensor ${sensorId} must be an array.`);
      const sensor = sensorsById.get(sensorId);
      for (const entry of entries.slice(-MAX_READINGS_PER_SENSOR)) {
        if (
          !entry ||
          typeof entry.id !== "string" ||
          typeof entry.value !== "number" ||
          !Number.isFinite(entry.value) ||
          typeof entry.unit !== "string" ||
          typeof entry.recordedAt !== "string" ||
          !Number.isFinite(Date.parse(entry.recordedAt))
        ) {
          throw new Error(`Legacy reading for sensor ${sensorId} has invalid fields.`);
        }

        const status = sensor ? classifyReading(sensor, entry.value) : "normal";
        await client.query(
          `INSERT INTO sensor_readings
            (id, sensor_id, value, unit, recorded_at, threshold_status)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (id) DO NOTHING`,
          [entry.id, sensorId, entry.value, entry.unit, entry.recordedAt, status],
        );
      }
    }

    await client.query("INSERT INTO app_migrations (name) VALUES ($1)", [LEGACY_MIGRATION]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function closeDatabase() {
  await pool.end();
}

module.exports = {
  closeDatabase,
  deleteReadings,
  getReadings,
  initializeDatabase,
  migrateLegacyReadings,
  saveReading,
};
