const assert = require("node:assert/strict");
const test = require("node:test");
const { getRetryCount, handleDelivery, InvalidMessageError } = require("../queue");

function createChannel(headers = {}) {
  const channel = {
    acknowledgements: 0,
    rejections: [],
    published: [],
    ack() {
      this.acknowledgements += 1;
    },
    nack(message, allUpTo, requeue) {
      this.rejections.push({ message, allUpTo, requeue });
    },
    sendToQueue(queue, content, options, callback) {
      this.published.push({ queue, content, options });
      callback(null);
    },
  };
  const message = {
    content: Buffer.from(JSON.stringify({ value: 21 })),
    properties: { headers, contentType: "application/json", messageId: "test-message" },
  };
  return { channel, message };
}

test("valid readings are acknowledged after processing", async () => {
  const { channel, message } = createChannel();
  let processedValue;

  await handleDelivery(channel, message, async (payload) => {
    processedValue = payload.value;
  });

  assert.equal(processedValue, 21);
  assert.equal(channel.acknowledgements, 1);
  assert.equal(channel.published.length, 0);
  assert.equal(channel.rejections.length, 0);
});

test("consumer provides the alert publisher to the reading processor", async () => {
  const { channel, message } = createChannel();
  const event = { eventId: "event-1" };
  let publishedEvent;

  await handleDelivery(channel, message, async (_payload, context) => {
    await context.publishAlert(event);
  }, async (alert) => {
    publishedEvent = alert;
  });

  assert.equal(publishedEvent, event);
  assert.equal(channel.acknowledgements, 1);
});

test("invalid messages go straight to the dead-letter queue", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { channel, message } = createChannel();
  message.content = Buffer.from("{");

  await handleDelivery(channel, message, async () => {
    assert.fail("Invalid JSON must not be processed.");
  });

  assert.equal(channel.published[0].queue, "sensor.readings.dead");
  assert.match(channel.published[0].options.headers["x-dead-letter-reason"], /valid JSON/);
  assert.equal(channel.acknowledgements, 1);
});

test("transient processing errors are dead-lettered for retry", async (t) => {
  t.mock.method(console, "error", () => {});
  const { channel, message } = createChannel();

  await handleDelivery(channel, message, async () => {
    throw new Error("temporary storage failure");
  });

  assert.equal(channel.rejections.length, 1);
  assert.equal(channel.rejections[0].requeue, false);
  assert.equal(channel.published.length, 0);
  assert.equal(channel.acknowledgements, 0);
});

test("messages are sent to the dead-letter queue after three retries", async (t) => {
  t.mock.method(console, "error", () => {});
  const headers = {
    "x-death": [{ queue: "sensor.readings", reason: "rejected", count: 3 }],
  };
  const { channel, message } = createChannel(headers);

  await handleDelivery(channel, message, async () => {
    throw new Error("permanent storage failure");
  });

  assert.equal(channel.published[0].queue, "sensor.readings.dead");
  assert.match(channel.published[0].options.headers["x-dead-letter-reason"], /after 3 retries/);
  assert.equal(channel.acknowledgements, 1);
  assert.equal(channel.rejections.length, 0);
});

test("retry count ignores unrelated dead-letter routes", () => {
  assert.equal(getRetryCount({
    "x-death": [
      { queue: "sensor.readings", reason: "rejected", count: 2 },
      { queue: "sensor.readings.retry", reason: "expired", count: 4 },
    ],
  }), 2);
  assert.equal(getRetryCount({}), 0);
});

test("consumer validation errors are dead-lettered without retries", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { channel, message } = createChannel();

  await handleDelivery(channel, message, async () => {
    throw new InvalidMessageError("Reading unit does not match the sensor.");
  });

  assert.equal(channel.published[0].queue, "sensor.readings.dead");
  assert.match(channel.published[0].options.headers["x-dead-letter-reason"], /unit does not match/);
  assert.equal(channel.acknowledgements, 1);
  assert.equal(channel.rejections.length, 0);
});
