const amqp = require("amqplib");

const READING_QUEUE = "sensor.readings";
const ALERT_QUEUE = "sensor.alerts";
const RETRY_EXCHANGE = "sensor.readings.retry.exchange";
const RETRY_QUEUE = "sensor.readings.retry";
const DEAD_LETTER_QUEUE = "sensor.readings.dead";
const RETRY_ROUTING_KEY = "sensor.readings.retry";
const RETRY_DELAY_MS = 5000;
const MAX_RETRIES = 3;

class InvalidMessageError extends Error {
  constructor(message) {
    super(message);
    this.name = "InvalidMessageError";
  }
}

function publishConfirmed(channel, queue, content, options) {
  return new Promise((resolve, reject) => {
    channel.sendToQueue(queue, content, options, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function getRetryCount(headers) {
  const deaths = headers && headers["x-death"];
  if (!Array.isArray(deaths)) return 0;
  return deaths.reduce((total, death) => {
    if (death.queue !== READING_QUEUE || death.reason !== "rejected") return total;
    return total + Number(death.count || 0);
  }, 0);
}

async function sendToDeadLetterQueue(channel, message, reason) {
  const headers = {
    ...(message.properties.headers || {}),
    "x-dead-letter-reason": String(reason).slice(0, 500),
  };
  await publishConfirmed(channel, DEAD_LETTER_QUEUE, message.content, {
    contentType: message.properties.contentType || "application/json",
    messageId: message.properties.messageId,
    correlationId: message.properties.correlationId,
    headers,
    persistent: true,
  });
  channel.ack(message);
}

async function handleDelivery(channel, message, processMessage, publishAlert) {
  try {
    let payload;
    try {
      payload = JSON.parse(message.content.toString("utf8"));
    } catch {
      throw new InvalidMessageError("Message body is not valid JSON.");
    }

    await processMessage(payload, { publishAlert });
    channel.ack(message);
  } catch (error) {
    if (error instanceof InvalidMessageError) {
      await sendToDeadLetterQueue(channel, message, error.message);
      console.warn(`Invalid sensor message moved to ${DEAD_LETTER_QUEUE}: ${error.message}`);
      return;
    }

    const retries = getRetryCount(message.properties.headers);
    if (retries >= MAX_RETRIES) {
      await sendToDeadLetterQueue(channel, message, `Processing failed after ${retries} retries: ${error.message}`);
      console.error(`Sensor message moved to ${DEAD_LETTER_QUEUE} after retries:`, error);
      return;
    }

    console.error(`Sensor message processing failed; scheduling retry ${retries + 1}/${MAX_RETRIES}:`, error);
    channel.nack(message, false, false);
  }
}

async function connectMessageQueue(processMessage) {
  const url = process.env.RABBITMQ_URL || "amqp://sensorhub:sensorhub-local@localhost:5673";
  const connection = await amqp.connect(url);
  let applicationClosing = false;
  connection.on("error", (error) => {
    console.error("RabbitMQ connection error:", error.message);
  });
  connection.on("close", () => {
    if (!applicationClosing) {
      console.error("RabbitMQ connection closed. Restart the application after restoring the broker.");
    }
  });

  const publisher = await connection.createConfirmChannel();
  const consumer = await connection.createConfirmChannel();

  await publisher.assertExchange(RETRY_EXCHANGE, "direct", { durable: true });
  await publisher.assertQueue(DEAD_LETTER_QUEUE, { durable: true });
  await publisher.assertQueue(ALERT_QUEUE, { durable: true });
  await publisher.assertQueue(RETRY_QUEUE, {
    durable: true,
    arguments: {
      "x-message-ttl": RETRY_DELAY_MS,
      "x-dead-letter-exchange": "",
      "x-dead-letter-routing-key": READING_QUEUE,
    },
  });
  await publisher.bindQueue(RETRY_QUEUE, RETRY_EXCHANGE, RETRY_ROUTING_KEY);
  await publisher.assertQueue(READING_QUEUE, {
    durable: true,
    arguments: {
      "x-dead-letter-exchange": RETRY_EXCHANGE,
      "x-dead-letter-routing-key": RETRY_ROUTING_KEY,
    },
  });

  await consumer.prefetch(1);
  const publishAlert = (event) => publishConfirmed(
    publisher,
    ALERT_QUEUE,
    Buffer.from(JSON.stringify(event)),
    {
      contentType: "application/json",
      messageId: event.eventId,
      timestamp: Date.now(),
      persistent: true,
    },
  );
  await consumer.consume(READING_QUEUE, (message) => {
    if (!message) return;
    handleDelivery(consumer, message, processMessage, publishAlert).catch((error) => {
      console.error("Could not complete RabbitMQ delivery; it remains unacknowledged:", error);
    });
  });

  return {
    publishReading(payload) {
      const body = Buffer.from(JSON.stringify(payload));
      return publishConfirmed(publisher, READING_QUEUE, body, {
        contentType: "application/json",
        messageId: payload.messageId,
        timestamp: Date.now(),
        persistent: true,
      });
    },
    publishAlert,
    async close() {
      applicationClosing = true;
      await Promise.all([
        consumer.close().catch((error) => console.error("Could not close RabbitMQ consumer:", error.message)),
        publisher.close().catch((error) => console.error("Could not close RabbitMQ publisher:", error.message)),
      ]);
      await connection.close();
    },
  };
}

module.exports = {
  connectMessageQueue,
  InvalidMessageError,
  handleDelivery,
  getRetryCount,
};
