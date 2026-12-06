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

const liveKey = (id) => `transfer:${id}:live`;

export const setLiveStatus = (id, data) =>
  connection.set(liveKey(id), JSON.stringify(data), 'EX', 15).catch(() => {});

export const clearLiveStatus = (id) =>
  connection.del(liveKey(id)).catch(() => {});

export const getLiveStatus = async (id) => {
  try {
    const raw = await connection.get(liveKey(id));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};
