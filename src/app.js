const express = require('express');
const cors = require('cors');
const authRoutes = require('./routes/auth.routes');
const { getDatabaseHealth } = require('./config/database');
const { notFoundHandler, errorHandler } = require('./middleware/error.middleware');

function createApp({ authRouter = authRoutes } = {}) {
  const app = express();

  app.disable('x-powered-by');
  app.use(cors({ origin: process.env.CORS_ORIGIN || '*' }));
  app.use(express.json({ limit: '16kb' }));

  app.get('/health', (_req, res) => {
    const db = getDatabaseHealth();
    const mem = process.memoryUsage();
    res.status(db.connected ? 200 : 503).json({
      status: db.connected ? 'ok' : 'degraded',
      database: db,
      memory: {
        rssMB: Number((mem.rss / (1024 * 1024)).toFixed(2)),
        heapUsedMB: Number((mem.heapUsed / (1024 * 1024)).toFixed(2)),
      },
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  app.use('/api/auth', authRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

const app = createApp();
app.createApp = createApp;

module.exports = app;
