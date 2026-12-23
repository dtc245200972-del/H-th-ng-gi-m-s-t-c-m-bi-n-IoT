const { WebSocket, WebSocketServer } = require("ws");

function createRealtimeHub(server) {
  const webSocketServer = new WebSocketServer({ server, path: "/ws" });
  webSocketServer.on("error", (error) => {
    console.error("WebSocket server error:", error.message);
  });

  function send(client, message) {
    if (client.readyState !== WebSocket.OPEN) return;
    client.send(JSON.stringify(message), (error) => {
      if (error) console.error("Could not send WebSocket message:", error.message);
    });
  }

  function broadcast(message) {
    const serialized = JSON.stringify(message);
    let delivered = 0;
    for (const client of webSocketServer.clients) {
      if (client.readyState !== WebSocket.OPEN) continue;
      client.send(serialized, (error) => {
        if (error) console.error("Could not broadcast WebSocket message:", error.message);
      });
      delivered += 1;
    }
    return delivered;
  }

  webSocketServer.on("connection", (client) => {
    console.log(`Dashboard client connected (${webSocketServer.clients.size} connected).`);
    send(client, { type: "connection.established", data: { connectedAt: new Date().toISOString() } });
    broadcast({ type: "clients.count", data: { count: webSocketServer.clients.size } });
    client.on("close", () => {
      console.log(`Dashboard client disconnected (${webSocketServer.clients.size} connected).`);
      broadcast({ type: "clients.count", data: { count: webSocketServer.clients.size } });
    });
    client.on("error", (error) => {
      console.error("Dashboard WebSocket client error:", error.message);
    });
  });

  return {
    broadcast,
    close() {
      for (const client of webSocketServer.clients) client.terminate();
      return new Promise((resolve, reject) => {
        webSocketServer.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

module.exports = { createRealtimeHub };
