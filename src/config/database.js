const mongoose = require('mongoose');

const READY_STATES = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
};

let listenersRegistered = false;

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function registerConnectionListeners() {
  if (listenersRegistered) {
    return;
  }
  listenersRegistered = true;

  mongoose.connection.on('error', (err) => {
    console.error('[MongoDB] Connection error:', err.message);
  });

  mongoose.connection.on('disconnected', () => {
    console.warn('[MongoDB] Disconnected');
  });
}

/**
 * Connect to MongoDB with bounded pool sizing and strict timeouts
 * so memory and socket count stay predictable under heavy concurrency.
 */
async function connectDatabase(uri = process.env.MONGO_URI || process.env.MONGODB_URI) {
  const connectionUri = uri || 'mongodb://127.0.0.1:27017/account_checker';

  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  registerConnectionListeners();

  await mongoose.connect(connectionUri, {
    maxPoolSize: parsePositiveInt(process.env.DB_MAX_POOL_SIZE, 50),
    minPoolSize: parsePositiveInt(process.env.DB_MIN_POOL_SIZE, 5),
    serverSelectionTimeoutMS: 10000,
    socketTimeoutMS: 15000,
    autoIndex: true,
  });

  return mongoose.connection;
}

async function disconnectDatabase() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

function getDatabaseHealth() {
  const readyState = mongoose.connection.readyState;
  return {
    connected: readyState === 1,
    state: READY_STATES[readyState] || 'unknown',
  };
}

module.exports = {
  connectDatabase,
  disconnectDatabase,
  getDatabaseHealth,
};
