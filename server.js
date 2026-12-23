const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { connectMessageQueue } = require("./queue");
const { createRealtimeHub } = require("./realtime");
const {
  acknowledgeAlert,
  closeDatabase,
  deleteReadings,
  getAlertById,
  getAlertCounts,
  getAlerts,
  getLatestReading,
  getReadings,
  initializeDatabase,
  markAlertPublished,
  migrateLegacyReadings,
  searchReadings,
  saveReading,
} = require("./database");
const { classifyReading, createReadingProcessor } = require("./worker");

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "sensors.json");
const PUBLIC_DIR = path.join(__dirname, "public");
const MAX_BODY_BYTES = 1024 * 1024;
const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};
const SENSOR_FIELDS = ["code", "name", "type", "unit", "location"];
const STATUSES = ["online", "offline"];

let sensors = [];
let pendingWrite = Promise.resolve();
let messageQueue;
let realtimeHub;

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

async function handleAlertsRequest(request, response, url) {
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length === 1 && request.method === "GET") {
    const status = url.searchParams.get("status") || "active";
    if (!["active", "open", "acknowledged", "resolved", "all"].includes(status)) {
      sendJson(response, 400, { error: "status must be active, open, acknowledged, resolved, or all." });
      return;
    }
    const limit = url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : 100;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      sendJson(response, 400, { error: "limit must be an integer between 1 and 200." });
      return;
    }
    const [alerts, counts] = await Promise.all([getAlerts(status, limit), getAlertCounts()]);
    sendJson(response, 200, { alerts, counts });
    return;
  }

  if (parts.length === 3 && parts[2] === "acknowledge" && request.method === "POST") {
    const acknowledged = await acknowledgeAlert(parts[1]);
    if (acknowledged) {
      sendJson(response, 200, acknowledged);
      return;
    }
    const existing = await getAlertById(parts[1]);
    sendJson(response, existing ? 409 : 404, {
      error: existing ? "Only open alerts can be acknowledged." : "Alert not found.",
    });
    return;
  }

  if (parts.length === 1 || (parts.length === 3 && parts[2] === "acknowledge")) {
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }
  sendJson(response, 404, { error: "Not found." });
}

async function handleRequest(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  const pathname = url.pathname;
  if (pathname === "/alerts" || pathname.startsWith("/alerts/")) {
    await handleAlertsRequest(request, response, url);
    return;
  }
  if (!pathname.startsWith("/sensors")) {
    await serveStatic(request, response, pathname);
    return;
  }

  const parts = pathname.split("/").filter(Boolean);
  if (
    parts.length > 4 ||
    parts[0] !== "sensors" ||
    (parts.length >= 2 && !parts[1])
  ) {
    sendJson(response, 404, { error: "Not found." });
    return;
  }
  const id = parts[1];

  if (parts.length >= 3) {
    const isLatestReadingRoute = parts.length === 4 && parts[3] === "latest";
    if (parts[2] !== "readings" || (parts.length === 4 && !isLatestReadingRoute)) {
      sendJson(response, 404, { error: "Not found." });
      return;
    }

    const sensor = sensors.find((item) => item.id === id);
    if (!sensor) {
      sendJson(response, 404, { error: "Sensor not found." });
      return;
    }

    if (request.method === "GET") {
      if (isLatestReadingRoute) {
        sendJson(response, 200, await getLatestReading(id));
        return;
      }
      const historyFiltersPresent = ["start", "end", "minValue", "maxValue", "thresholdStatus", "page"]
        .some((key) => url.searchParams.has(key));
      if (historyFiltersPresent) {
        const page = url.searchParams.has("page") ? Number(url.searchParams.get("page")) : 1;
        const limit = url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : 50;
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
          sendJson(response, 400, { error: "limit must be an integer between 1 and 100." });
          return;
        }
        if (
          !Number.isSafeInteger(page) ||
          page < 1 ||
          !Number.isSafeInteger((page - 1) * limit)
        ) {
          sendJson(response, 400, { error: "page must be a positive integer." });
          return;
        }
        const parseDate = (key) => {
          if (!url.searchParams.has(key)) return null;
          const value = url.searchParams.get(key);
          const timestamp = Date.parse(value);
          if (!value || !Number.isFinite(timestamp)) return undefined;
          return new Date(timestamp).toISOString();
        };
        const start = parseDate("start");
        const end = parseDate("end");
        if (start === undefined || end === undefined) {
          sendJson(response, 400, { error: "start and end must be valid date/time values." });
          return;
        }
        if (start && end && Date.parse(start) > Date.parse(end)) {
          sendJson(response, 400, { error: "start must be earlier than or equal to end." });
          return;
        }
        const parseValue = (key) => {
          if (!url.searchParams.has(key)) return null;
          const raw = url.searchParams.get(key);
          const value = Number(raw);
          return raw && Number.isFinite(value) ? value : undefined;
        };
        const minValue = parseValue("minValue");
        const maxValue = parseValue("maxValue");
        if (minValue === undefined || maxValue === undefined) {
          sendJson(response, 400, { error: "minValue and maxValue must be finite numbers." });
          return;
        }
        if (minValue !== null && maxValue !== null && minValue > maxValue) {
          sendJson(response, 400, { error: "minValue must be less than or equal to maxValue." });
          return;
        }
        const thresholdStatus = url.searchParams.get("thresholdStatus");
        if (
          thresholdStatus &&
          !["normal", "below_threshold", "above_threshold"].includes(thresholdStatus)
        ) {
          sendJson(response, 400, {
            error: "thresholdStatus must be normal, below_threshold, or above_threshold.",
          });
          return;
        }
        const result = await searchReadings(id, {
          start,
          end,
          minValue,
          maxValue,
          thresholdStatus: thresholdStatus || null,
          page,
          limit,
        });
        sendJson(response, 200, {
          readings: result.readings,
          total: result.total,
          page,
          limit,
          totalPages: Math.ceil(result.total / limit),
        });
        return;
      }
      const requestedLimit = url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : 100;
      if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
        sendJson(response, 400, { error: "limit must be an integer between 1 and 100." });
        return;
      }
      const readings = await getReadings(id, requestedLimit);
      sendJson(response, 200, readings);
      return;
    }

    if (request.method === "POST" && !isLatestReadingRoute) {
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
    await Promise.all([saveSensors(), deleteReadings(id)]);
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
  await initializeDatabase();
  await migrateLegacyReadings(sensors, classifyReading);
  const server = http.createServer((request, response) => {
    handleRequest(request, response).catch((error) => {
      console.error("Request failed:", error);
      if (!response.headersSent) sendJson(response, 500, { error: "An unexpected server error occurred." });
      else response.destroy(error);
    });
  });
  realtimeHub = createRealtimeHub(server);
  const processQueuedReading = createReadingProcessor({
    sensors,
    saveSensors,
    persistReading: saveReading,
    markAlertPublished,
    broadcastRealtime: realtimeHub.broadcast,
  });
  messageQueue = await connectMessageQueue(processQueuedReading);
  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(PORT);
  });
  console.log(`IoT sensor dashboard running at http://localhost:${PORT}`);

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; closing HTTP, WebSocket, RabbitMQ, and PostgreSQL connections.`);
    const httpClosed = new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    await Promise.all([httpClosed, realtimeHub.close(), messageQueue.close(), closeDatabase()]);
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

start().catch(async (error) => {
  console.error("Could not start the sensor dashboard. Check RabbitMQ, PostgreSQL, and their connection URLs:", error);
  if (realtimeHub) {
    await realtimeHub.close().catch((closeError) => {
      console.error("Could not close the WebSocket server:", closeError);
    });
  }
  if (messageQueue) {
    await messageQueue.close().catch((closeError) => {
      console.error("Could not close the RabbitMQ connection:", closeError);
    });
  }
  await closeDatabase().catch((closeError) => {
    console.error("Could not close the PostgreSQL connection pool:", closeError);
  });
  process.exitCode = 1;
});
