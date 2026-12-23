const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");
const { once } = require("node:events");
const { WebSocket } = require("ws");
const { createRealtimeHub } = require("../realtime");

function nextMessage(client, type) {
  return new Promise((resolve, reject) => {
    const onMessage = (data) => {
      const message = JSON.parse(data.toString());
      if (type && message.type !== type) return;
      cleanup();
      resolve(message);
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    function cleanup() {
      client.off("message", onMessage);
      client.off("error", onError);
    }
    client.on("message", onMessage);
    client.on("error", onError);
  });
}

test("WebSocket clients receive the welcome and broadcast messages", async (t) => {
  const server = http.createServer();
  const hub = createRealtimeHub(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await hub.close();
    await new Promise((resolve) => server.close(resolve));
  });

  const client = new WebSocket(`ws://127.0.0.1:${server.address().port}/ws`);
  const welcome = nextMessage(client, "connection.established");
  const clientCount = nextMessage(client, "clients.count");
  await once(client, "open");
  assert.equal((await welcome).type, "connection.established");
  assert.deepEqual(await clientCount, { type: "clients.count", data: { count: 1 } });
  const update = nextMessage(client, "sensor.updated");
  const event = { type: "sensor.updated", data: { id: "sensor-1", status: "online" } };
  assert.equal(hub.broadcast(event), 1);
  assert.deepEqual(await update, event);

  const closed = once(client, "close");
  client.close();
  await closed;
});
