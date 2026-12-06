import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { config } from './config.js';

export const QUEUE_NAME = 'transfers';
export const CONTROL_CHANNEL = 'transfer-control';

// BullMQ workers and subscribers need maxRetriesPerRequest = null
export const newRedis = () => new IORedis(config.redisUrl, { maxRetriesPerRequest: null });

const connection = newRedis();

export const transferQueue = new Queue(QUEUE_NAME, {
  connection,
  defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: 200 },
});

export const enqueueTransfer = (transferId) => transferQueue.add('copy', { transferId });

// Tell the worker process to pause / cancel / reload-speed for a running transfer
export const publishControl = (id, action, extra = {}) =>
  connection.publish(CONTROL_CHANNEL, JSON.stringify({ id, action, ...extra }));
