const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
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
  await pool.query(`
    CREATE TABLE IF NOT EXISTS alert_events (
      id TEXT PRIMARY KEY,
      sensor_id TEXT NOT NULL,
      sensor_code TEXT NOT NULL,
      sensor_name TEXT NOT NULL,
      alert_type TEXT NOT NULL CHECK (alert_type IN ('below_threshold', 'above_threshold')),
      severity TEXT NOT NULL CHECK (severity IN ('warning', 'critical')),
      value DOUBLE PRECISION NOT NULL,
      unit TEXT NOT NULL,
      threshold_value DOUBLE PRECISION NOT NULL,
      status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'acknowledged', 'resolved')),
      created_at TIMESTAMPTZ NOT NULL,
      acknowledged_at TIMESTAMPTZ,
      resolved_at TIMESTAMPTZ,
      last_value DOUBLE PRECISION NOT NULL,
      last_seen_at TIMESTAMPTZ NOT NULL,
      occurrences INTEGER NOT NULL DEFAULT 1
    )
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS alert_events_active_sensor_type_idx
    ON alert_events (sensor_id, alert_type)
    WHERE status IN ('open', 'acknowledged')
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS alert_outbox (
      event_id TEXT PRIMARY KEY REFERENCES alert_events(id) ON DELETE CASCADE,
      payload JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      published_at TIMESTAMPTZ
    )
  `);
}

async function saveReading(reading, sensor) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const inserted = await client.query(
      `INSERT INTO sensor_readings
        (id, sensor_id, value, unit, recorded_at, threshold_status)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [reading.id, reading.sensorId, reading.value, reading.unit, reading.recordedAt, reading.thresholdStatus],
    );
    if (inserted.rowCount) {
      if (reading.thresholdStatus === "normal") {
        await client.query(
          `UPDATE alert_events
           SET status = 'resolved', resolved_at = $2, last_value = $3, last_seen_at = $2
           WHERE sensor_id = $1 AND status IN ('open', 'acknowledged')`,
          [reading.sensorId, reading.recordedAt, reading.value],
        );
      } else {
        const alertType = reading.thresholdStatus;
        const thresholdValue = alertType === "below_threshold" ? sensor.minThreshold : sensor.maxThreshold;
        const active = await client.query(
          `SELECT id FROM alert_events
           WHERE sensor_id = $1 AND alert_type = $2 AND status IN ('open', 'acknowledged')
           FOR UPDATE`,
          [reading.sensorId, alertType],
        );

        if (active.rowCount) {
          await client.query(
            `UPDATE alert_events
             SET last_value = $2, last_seen_at = $3, occurrences = occurrences + 1
             WHERE id = $1`,
            [active.rows[0].id, reading.value, reading.recordedAt],
          );
        } else {
          const eventId = randomUUID();
          const event = {
            eventId,
            eventType: "sensor.threshold_exceeded",
            sensorId: sensor.id,
            sensorCode: sensor.code,
            sensorName: sensor.name,
            alertType,
            severity: "warning",
            value: reading.value,
            unit: sensor.unit,
            thresholdValue,
            createdAt: reading.recordedAt,
          };
          const created = await client.query(
            `INSERT INTO alert_events
              (id, sensor_id, sensor_code, sensor_name, alert_type, severity, value,
               unit, threshold_value, created_at, last_value, last_seen_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $7, $10)
             ON CONFLICT (sensor_id, alert_type)
               WHERE status IN ('open', 'acknowledged')
             DO NOTHING
             RETURNING id`,
            [
              eventId,
              sensor.id,
              sensor.code,
              sensor.name,
              alertType,
              event.severity,
              reading.value,
              sensor.unit,
              thresholdValue,
              reading.recordedAt,
            ],
          );

          if (created.rowCount) {
            await client.query(
              "INSERT INTO alert_outbox (event_id, payload) VALUES ($1, $2)",
              [eventId, event],
            );
          } else {
            await client.query(
              `UPDATE alert_events
               SET last_value = $3, last_seen_at = $4, occurrences = occurrences + 1
               WHERE sensor_id = $1 AND alert_type = $2 AND status IN ('open', 'acknowledged')`,
              [sensor.id, alertType, reading.value, reading.recordedAt],
            );
          }
        }
      }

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
    }

    const pendingAlerts = await client.query(
      `SELECT event_id AS "eventId", payload
       FROM alert_outbox
       WHERE published_at IS NULL
       ORDER BY created_at
       LIMIT 100`,
    );
    await client.query("COMMIT");
    return pendingAlerts.rows;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function markAlertPublished(eventId) {
  await pool.query(
    "UPDATE alert_outbox SET published_at = NOW() WHERE event_id = $1 AND published_at IS NULL",
    [eventId],
  );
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

async function getLatestReading(sensorId) {
  const result = await pool.query(
    `SELECT id, sensor_id AS "sensorId", value, unit,
            recorded_at AS "recordedAt", threshold_status AS "thresholdStatus"
     FROM sensor_readings
     WHERE sensor_id = $1
     ORDER BY recorded_at DESC, processed_at DESC, id DESC
     LIMIT 1`,
    [sensorId],
  );
  return result.rows[0] || null;
}

async function searchReadings(sensorId, filters) {
  const conditions = ["sensor_id = $1"];
  const parameters = [sensorId];
  const addCondition = (sql, value) => {
    parameters.push(value);
    conditions.push(sql.replace("?", `$${parameters.length}`));
  };

  if (filters.start) addCondition("recorded_at >= ?", filters.start);
  if (filters.end) addCondition("recorded_at <= ?", filters.end);
  if (filters.minValue !== null) addCondition("value >= ?", filters.minValue);
  if (filters.maxValue !== null) addCondition("value <= ?", filters.maxValue);
  if (filters.thresholdStatus) addCondition("threshold_status = ?", filters.thresholdStatus);

  const whereClause = conditions.join(" AND ");
  const countResult = await pool.query(
    `SELECT COUNT(*) AS total FROM sensor_readings WHERE ${whereClause}`,
    parameters,
  );
  const limitParameter = parameters.length + 1;
  const offsetParameter = parameters.length + 2;
  const result = await pool.query(
    `SELECT id, sensor_id AS "sensorId", value, unit,
            recorded_at AS "recordedAt", threshold_status AS "thresholdStatus"
     FROM sensor_readings
     WHERE ${whereClause}
     ORDER BY recorded_at DESC, processed_at DESC, id DESC
     LIMIT $${limitParameter} OFFSET $${offsetParameter}`,
    [...parameters, filters.limit, (filters.page - 1) * filters.limit],
  );
  return { readings: result.rows, total: Number(countResult.rows[0].total) };
}

async function getAlerts(status, limit) {
  let whereClause = "";
  const parameters = [limit];
  if (status === "active") {
    whereClause = "WHERE status IN ('open', 'acknowledged')";
  } else if (status !== "all") {
    whereClause = "WHERE status = $2";
    parameters.push(status);
  }
  const result = await pool.query(
    `SELECT id, sensor_id AS "sensorId", sensor_code AS "sensorCode",
            sensor_name AS "sensorName", alert_type AS "alertType", severity,
            value, unit, threshold_value AS "thresholdValue", status,
            created_at AS "createdAt", acknowledged_at AS "acknowledgedAt",
            resolved_at AS "resolvedAt", last_value AS "lastValue",
            last_seen_at AS "lastSeenAt", occurrences
     FROM alert_events
     ${whereClause}
     ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END,
              created_at DESC
     LIMIT $1`,
    parameters,
  );
  return result.rows;
}

async function getAlertCounts() {
  const result = await pool.query(`
    SELECT COUNT(*) FILTER (WHERE status IN ('open', 'acknowledged')) AS active,
           COUNT(*) FILTER (WHERE status = 'open') AS open,
           COUNT(*) FILTER (WHERE status = 'acknowledged') AS acknowledged,
           COUNT(*) FILTER (WHERE status = 'resolved') AS resolved
    FROM alert_events
  `);
  return Object.fromEntries(
    Object.entries(result.rows[0]).map(([status, count]) => [status, Number(count)]),
  );
}

async function getAlertById(eventId) {
  const result = await pool.query(
    `SELECT id, status FROM alert_events WHERE id = $1`,
    [eventId],
  );
  return result.rows[0] || null;
}

async function acknowledgeAlert(eventId) {
  const result = await pool.query(
    `UPDATE alert_events
     SET status = 'acknowledged', acknowledged_at = NOW()
     WHERE id = $1 AND status = 'open'
     RETURNING id, status, acknowledged_at AS "acknowledgedAt"`,
    [eventId],
  );
  return result.rows[0] || null;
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
  acknowledgeAlert,
  deleteReadings,
  getAlertById,
  getAlertCounts,
  getAlerts,
  getLatestReading,
  getReadings,
  searchReadings,
  initializeDatabase,
  markAlertPublished,
  migrateLegacyReadings,
  saveReading,
};
