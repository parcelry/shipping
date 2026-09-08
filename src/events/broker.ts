import amqp, { Channel, ChannelModel, ConfirmChannel } from 'amqplib';

export const EVENTS_EXCHANGE = 'parcelry.events';
export const DEAD_LETTER_EXCHANGE = 'parcelry.dlx';
export const QUEUE = 'shipping.events';
export const DEAD_QUEUE = `${QUEUE}.dead`;

export const CONSUMED_EVENTS = ['order.confirmed', 'order.cancelled', 'reservation.committed'] as const;

export interface Broker {
  connection: ChannelModel;
  /** consumer channel */
  channel: Channel;
  /** publisher channel with confirms, used by the outbox */
  publisher: ConfirmChannel;
  isOpen(): boolean;
  close(): Promise<void>;
}

/** Declares exchanges, our queue, its dead-letter queue and the bindings. All idempotent. */
export async function assertTopology(ch: Channel): Promise<void> {
  await ch.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
  await ch.assertExchange(DEAD_LETTER_EXCHANGE, 'fanout', { durable: true });
  await ch.assertQueue(QUEUE, { durable: true, deadLetterExchange: DEAD_LETTER_EXCHANGE });
  await ch.assertQueue(DEAD_QUEUE, { durable: true });
  await ch.bindQueue(DEAD_QUEUE, DEAD_LETTER_EXCHANGE, '');
  for (const key of CONSUMED_EVENTS) {
    await ch.bindQueue(QUEUE, EVENTS_EXCHANGE, key);
  }
}

export async function connectBroker(url: string, onLost: (err?: Error) => void): Promise<Broker> {
  const connection = await amqp.connect(url, { clientProperties: { connection_name: 'shipping-worker' } });
  let open = true;
  let closing = false;
  connection.on('error', () => {
    /* 'close' follows, handled there */
  });
  connection.on('close', (err?: Error) => {
    open = false;
    if (!closing) onLost(err);
  });

  const channel = await connection.createChannel();
  const publisher = await connection.createConfirmChannel();
  // A channel-level error (e.g. PRECONDITION_FAILED) closes only that channel.
  // Without it we would sit there connected but deaf, so treat it like a lost
  // connection.
  for (const ch of [channel, publisher]) {
    ch.on('error', () => undefined);
    ch.on('close', () => {
      if (closing || !open) return;
      open = false;
      onLost(new Error('broker channel closed'));
    });
  }
  await assertTopology(channel);

  return {
    connection,
    channel,
    publisher,
    isOpen: () => open,
    async close() {
      closing = true;
      open = false;
      await channel.close().catch(() => undefined);
      await publisher.close().catch(() => undefined);
      await connection.close().catch(() => undefined);
    },
  };
}
