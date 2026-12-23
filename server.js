const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { connectMessageQueue, InvalidMessageError } = require("./queue");

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "sensors.json");
const READINGS_FILE = path.join(DATA_DIR, "readings.json");
const PUBLIC_DIR = path.join(__dirname, "public");
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_READINGS_PER_SENSOR = 500;
const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};
const SENSOR_FIELDS = ["code", "name", "type", "unit", "location"];
const STATUSES = ["online", "offline"];

let sensors = [];
let readingsBySensor = {};
let pendingWrite = Promise.resolve();
let messageQueue;

function sendJson(response, statusCode, data) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(data === undefined ? "" : JSON.stringify(data));
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    let tooLarge = false;

    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      body += chunk;
      if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) {
        tooLarge = true;
        reject(Object.assign(new Error("Request body exceeds 1 MB."), { statusCode: 413 }));
      }
    });
    request.on("end", () => {
      if (tooLarge) return;
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(Object.assign(new Error("Request body must be valid JSON."), { statusCode: 400 }));
      }
    });
    request.on("error", reject);
  });
}

function validateSensor(input, existingSensor) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { error: "Sensor details must be a JSON object." };
  }

  const sensor = {};
  for (const field of SENSOR_FIELDS) {
    if (typeof input[field] !== "string" || !input[field].trim()) {
      return { error: `${field} is required.` };
    }
    sensor[field] = input[field].trim();
  }

  for (const field of ["minThreshold", "maxThreshold"]) {
    const value = input[field];
    if (value !== null && value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) {
      return { error: `${field} must be a finite number or null.` };
    }
    sensor[field] = value === null || value === undefined ? null : value;
  }

  if (
    sensor.minThreshold !== null &&
    sensor.maxThreshold !== null &&
    sensor.minThreshold >= sensor.maxThreshold
  ) {
    return { error: "The lower threshold must be less than the upper threshold." };
  }

  const status = input.status === undefined ? (existingSensor ? existingSensor.status : "offline") : input.status;
  if (!STATUSES.includes(status)) {
    return { error: "status must be either online or offline." };
  }
  sensor.status = status;

  const duplicate = sensors.find(
    (item) => item.code.toLocaleLowerCase() === sensor.code.toLocaleLowerCase() && item.id !== existingSensor?.id,
  );
  if (duplicate) return { error: "A sensor with this code already exists.", statusCode: 409 };

  return { sensor };
}

function saveJsonFile(filePath, data) {
  const contents = `${JSON.stringify(data, null, 2)}\n`;
  const operation = pendingWrite.then(async () => {
    const temporaryFile = `${filePath}.tmp`;
    await fs.writeFile(temporaryFile, contents, "utf8");
    await fs.rename(temporaryFile, filePath);
  });
  pendingWrite = operation.catch(() => {});
  return operation;
}

function saveSensors() {
  return saveJsonFile(DATA_FILE, sensors);
}

function saveReadings() {
  return saveJsonFile(READINGS_FILE, readingsBySensor);
}

async function processQueuedReading(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new InvalidMessageError("Reading payload must be a JSON object.");
  }
  if (typeof input.messageId !== "string" || !input.messageId || input.messageId.length > 100) {
    throw new InvalidMessageError("Reading messageId is missing or invalid.");
  }
  if (typeof input.sensorId !== "string" || !input.sensorId) {
    throw new InvalidMessageError("Reading sensorId is missing or invalid.");
  }
  if (typeof input.value !== "number" || !Number.isFinite(input.value)) {
    throw new InvalidMessageError("Reading value must be a finite number.");
  }
  if (typeof input.recordedAt !== "string" || !Number.isFinite(Date.parse(input.recordedAt))) {
    throw new InvalidMessageError("Reading recordedAt must be a valid date.");
  }

  const sensor = sensors.find((item) => item.id === input.sensorId);
  if (!sensor) throw new InvalidMessageError(`Sensor ${input.sensorId} no longer exists.`);
  if (input.unit !== sensor.unit) {
    throw new InvalidMessageError(`Reading unit does not match sensor ${sensor.code}.`);
  }

  const sensorReadings = readingsBySensor[input.sensorId] || [];
  if (sensorReadings.some((reading) => reading.id === input.messageId)) return;

  const reading = {
    id: input.messageId,
    value: input.value,
    unit: sensor.unit,
    recordedAt: input.recordedAt,
  };
  sensorReadings.push(reading);
  readingsBySensor[input.sensorId] = sensorReadings.slice(-MAX_READINGS_PER_SENSOR);
  sensor.status = "online";
  sensor.lastSeenAt = reading.recordedAt;
  await Promise.all([saveReadings(), saveSensors()]);
  console.log(`Processed sensor reading ${reading.id} for ${sensor.code}.`);
}

async function serveStatic(request, response, pathname) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }

  const files = {
    "/": "index.html",
    "/index.html": "index.html",
    "/styles.css": "styles.css",
    "/app.js": "app.js",
  };
  const fileName = files[pathname];
  if (!fileName) {
    sendJson(response, 404, { error: "Not found." });
    return;
  }

  const filePath = path.join(PUBLIC_DIR, fileName);
  const contents = await fs.readFile(filePath);
  response.writeHead(200, {
    "Content-Type": MIME_TYPES[path.extname(filePath)],
    "Cache-Control": "no-cache",
  });
  response.end(request.method === "HEAD" ? undefined : contents);
}

async function handleRequest(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  const pathname = url.pathname;
  if (!pathname.startsWith("/sensors")) {
    await serveStatic(request, response, pathname);
    return;
  }

  const parts = pathname.split("/").filter(Boolean);
  if (parts.length > 3 || parts[0] !== "sensors" || (parts.length >= 2 && !parts[1])) {
    sendJson(response, 404, { error: "Not found." });
    return;
  }
  const id = parts[1];

  if (parts.length === 3) {
    if (parts[2] !== "readings") {
      sendJson(response, 404, { error: "Not found." });
      return;
    }

    const sensor = sensors.find((item) => item.id === id);
    if (!sensor) {
      sendJson(response, 404, { error: "Sensor not found." });
      return;
    }

    if (request.method === "GET") {
      const requestedLimit = url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : 100;
      if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
        sendJson(response, 400, { error: "limit must be an integer between 1 and 100." });
        return;
      }
      const readings = readingsBySensor[id] || [];
      sendJson(response, 200, readings.slice(-requestedLimit));
      return;
    }

    if (request.method === "POST") {
      let input;
      try {
        input = await readJsonBody(request);
      } catch (error) {
        sendJson(response, error.statusCode || 400, { error: error.message });
        return;
      }
      if (!input || typeof input !== "object" || Array.isArray(input)) {
        sendJson(response, 400, { error: "Reading details must be a JSON object." });
        return;
      }
      if (typeof input.value !== "number" || !Number.isFinite(input.value)) {
        sendJson(response, 400, { error: "value must be a finite number." });
        return;
      }
      if (input.unit !== undefined && input.unit !== sensor.unit) {
        sendJson(response, 400, { error: "Reading unit must match the sensor unit." });
        return;
      }

      const payload = {
        messageId: randomUUID(),
        sensorId: id,
        value: input.value,
        unit: sensor.unit,
        recordedAt: new Date().toISOString(),
      };
      try {
        await messageQueue.publishReading(payload);
      } catch (error) {
        console.error("Could not publish sensor reading to RabbitMQ:", error);
        sendJson(response, 503, { error: "RabbitMQ could not accept the reading. Please retry." });
        return;
      }
      sendJson(response, 202, {
        messageId: payload.messageId,
        status: "queued",
        value: payload.value,
        unit: payload.unit,
        queuedAt: payload.recordedAt,
      });
      return;
    }

    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }

  if (!id && request.method === "GET") {
    sendJson(response, 200, sensors);
    return;
  }

  if (!id && request.method === "POST") {
    let input;
    try {
      input = await readJsonBody(request);
    } catch (error) {
      sendJson(response, error.statusCode || 400, { error: error.message });
      return;
    }
    const result = validateSensor(input);
    if (result.error) {
      sendJson(response, result.statusCode || 400, { error: result.error });
      return;
    }

    const sensor = { id: randomUUID(), ...result.sensor, createdAt: new Date().toISOString() };
    sensors.push(sensor);
    await saveSensors();
    sendJson(response, 201, sensor);
    return;
  }

  if (!id) {
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }

  const sensorIndex = sensors.findIndex((sensor) => sensor.id === id);
  if (sensorIndex === -1) {
    sendJson(response, 404, { error: "Sensor not found." });
    return;
  }

  if (request.method === "GET") {
    sendJson(response, 200, sensors[sensorIndex]);
    return;
  }

  if (request.method === "PUT") {
    let input;
    try {
      input = await readJsonBody(request);
    } catch (error) {
      sendJson(response, error.statusCode || 400, { error: error.message });
      return;
    }
    const result = validateSensor(input, sensors[sensorIndex]);
    if (result.error) {
      sendJson(response, result.statusCode || 400, { error: result.error });
      return;
    }

    sensors[sensorIndex] = { ...sensors[sensorIndex], ...result.sensor, updatedAt: new Date().toISOString() };
    await saveSensors();
    sendJson(response, 200, sensors[sensorIndex]);
    return;
  }

  if (request.method === "DELETE") {
    sensors.splice(sensorIndex, 1);
    delete readingsBySensor[id];
    await Promise.all([saveSensors(), saveReadings()]);
    response.writeHead(204);
    response.end();
    return;
  }

  sendJson(response, 405, { error: "Method not allowed." });
}

async function start() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    const contents = await fs.readFile(DATA_FILE, "utf8");
    sensors = JSON.parse(contents);
    if (!Array.isArray(sensors)) throw new Error("Sensor data must be a JSON array.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    await fs.writeFile(DATA_FILE, "[]\n", "utf8");
  }
  try {
    const contents = await fs.readFile(READINGS_FILE, "utf8");
    readingsBySensor = JSON.parse(contents);
    if (!readingsBySensor || Array.isArray(readingsBySensor) || typeof readingsBySensor !== "object") {
      throw new Error("Reading data must be a JSON object.");
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    await fs.writeFile(READINGS_FILE, "{}\n", "utf8");
  }

  messageQueue = await connectMessageQueue(processQueuedReading);
  const server = http.createServer((request, response) => {
    handleRequest(request, response).catch((error) => {
      console.error("Request failed:", error);
      if (!response.headersSent) sendJson(response, 500, { error: "An unexpected server error occurred." });
      else response.destroy(error);
    });
  });
  server.listen(PORT, () => {
    console.log(`IoT sensor dashboard running at http://localhost:${PORT}`);
  });

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; closing HTTP server and RabbitMQ connection.`);
    server.close();
    await messageQueue.close();
  }
  process.once("SIGINT", () => {
    shutdown("SIGINT").catch((error) => {
      console.error("Could not shut down cleanly:", error);
      process.exitCode = 1;
    });
  });
  process.once("SIGTERM", () => {
    shutdown("SIGTERM").catch((error) => {
      console.error("Could not shut down cleanly:", error);
      process.exitCode = 1;
    });
  });
}

start().catch((error) => {
  console.error("Could not start the sensor dashboard. Check that RabbitMQ is running and RABBITMQ_URL is correct:", error);
  process.exitCode = 1;
});
