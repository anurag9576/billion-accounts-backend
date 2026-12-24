require('dotenv').config();

const app = require('./src/app');
const { connectDatabase, disconnectDatabase } = require('./src/config/database');
const User = require('./src/models/user.model');

const PORT = Number.parseInt(process.env.PORT, 10) || 5000;

async function startServer() {
  try {
    await connectDatabase();
    // Ensure unique B-tree indexes exist before accepting concurrent signup requests.
    await User.init();
    console.log('[MongoDB] Connected and unique user indexes verified');

    const server = app.listen(PORT, () => {
      console.log(`[Server] Account Checker API listening on http://localhost:${PORT}`);
    });

    const shutdown = async (signal) => {
      console.log(`\n[Server] Received ${signal}, shutting down gracefully...`);
      server.close(async () => {
        await disconnectDatabase();
        process.exit(0);
      });
    };

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (err) {
    console.error('[Startup Failed]', err.message);
    process.exit(1);
  }
}

startServer();
