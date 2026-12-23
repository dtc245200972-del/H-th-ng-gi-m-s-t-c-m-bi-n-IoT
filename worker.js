const { InvalidMessageError } = require("./queue");

function classifyReading(sensor, value) {
  if (sensor.minThreshold !== null && sensor.minThreshold !== undefined && value < sensor.minThreshold) {
    return "below_threshold";
  }
  if (sensor.maxThreshold !== null && sensor.maxThreshold !== undefined && value > sensor.maxThreshold) {
    return "above_threshold";
  }
  return "normal";
}

function createReadingProcessor({
  sensors,
  saveSensors,
  persistReading,
  markAlertPublished,
  broadcastRealtime,
}) {
  return async function processReading(payload, { publishAlert } = {}) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new InvalidMessageError("Reading payload must be a JSON object.");
    }
    if (typeof payload.messageId !== "string" || !payload.messageId || payload.messageId.length > 100) {
      throw new InvalidMessageError("Reading messageId is missing or invalid.");
    }
    if (typeof payload.sensorId !== "string" || !payload.sensorId) {
      throw new InvalidMessageError("Reading sensorId is missing or invalid.");
    }
    if (typeof payload.value !== "number" || !Number.isFinite(payload.value)) {
      throw new InvalidMessageError("Reading value must be a finite number.");
    }
    if (typeof payload.recordedAt !== "string" || !Number.isFinite(Date.parse(payload.recordedAt))) {
      throw new InvalidMessageError("Reading recordedAt must be a valid date.");
    }

    const sensor = sensors.find((item) => item.id === payload.sensorId);
    if (!sensor) throw new InvalidMessageError(`Sensor ${payload.sensorId} no longer exists.`);
    if (payload.unit !== sensor.unit) {
      throw new InvalidMessageError(`Reading unit does not match sensor ${sensor.code}.`);
    }

    const thresholdStatus = classifyReading(sensor, payload.value);
    const reading = {
      id: payload.messageId,
      sensorId: sensor.id,
      value: payload.value,
      unit: sensor.unit,
      recordedAt: payload.recordedAt,
      thresholdStatus,
    };
    const pendingAlerts = await persistReading(reading, sensor);

    sensor.status = "online";
    sensor.lastSeenAt = payload.recordedAt;
    await saveSensors();
    broadcastRealtime({
      type: "sensor.updated",
      data: {
        id: sensor.id,
        status: sensor.status,
        lastSeenAt: sensor.lastSeenAt,
        value: reading.value,
        unit: reading.unit,
        recordedAt: reading.recordedAt,
        thresholdStatus,
      },
    });
    console.log(`Processed sensor reading ${payload.messageId} for ${sensor.code}: ${thresholdStatus}.`);

    for (const alert of pendingAlerts) {
      if (typeof publishAlert !== "function") {
        throw new Error("RabbitMQ alert publisher is not available.");
      }
      await publishAlert(alert.payload);
      if (typeof markAlertPublished !== "function") {
        throw new Error("Alert outbox persistence is not configured.");
      }
      await markAlertPublished(alert.eventId);
      broadcastRealtime({ type: "alert.created", data: alert.payload });
      console.log(`Published alert event ${alert.eventId} for ${sensor.code}.`);
    }
  };
}

module.exports = {
  classifyReading,
  createReadingProcessor,
};
