'use strict';

const http = require('http');
const os = require('os');
const env = require('./config/env');
const { createApp } = require('./app');
const { createSocketServer } = require('./socket');
const { start: startEventLoopMonitor, stop: stopEventLoopMonitor } = require('./utils/eventLoop');
const adminSystem = require('./services/adminSystem.service');
const settingsService = require('./services/settings.service');
const cleanupService = require('./services/cleanup.service');

let jobTimer = null;
let ephemeralTimer = null;

const app = createApp();
const server = http.createServer(app);
const io = createSocketServer(server);

app.set('io', io);

const HOST = process.env.HOST || '0.0.0.0';
const rawEnvPort = Number(process.env.PORT);
const PORT =
  Number.isInteger(rawEnvPort) && rawEnvPort > 0 && rawEnvPort < 65536
    ? rawEnvPort
    : (env.port || 3000);

function lanAddresses() {
  const found = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) found.push(entry.address);
    }
  }
  return found;
}

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.on('error', (error) => {
  console.error(`[server] Failed to bind ${HOST}:${PORT}:`, error.message);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  startEventLoopMonitor();
  if (env.supabaseUrl && env.supabaseServiceKey) {
    settingsService.game().catch(() => {});
  }

  if (env.runBackgroundJobs) {
    jobTimer = setInterval(() => {
      adminSystem.runDueJobs().catch((error) => {
        console.warn('[jobs]', error.message);
      });
    }, 60_000);
    jobTimer.unref?.();
    setTimeout(() => {
      adminSystem.runDueJobs().catch(() => {});
    }, 8_000).unref?.();
  } else {
    console.log('Background jobs: disabled (RUN_BACKGROUND_JOBS=false)');
  }

  // Short-lived data (private chat, world chat, expired signup reservations)
  // is removed once it is older than 24 hours. The hourly timer keeps the
  // delay small without adding load to request paths. It can be turned off
  // with RUN_CLEANUP_JOBS=false when an external scheduler runs the cleanup.
  if (env.runCleanupJobs) {
    const pruneEphemeral = () => {
      cleanupService
        .pruneEphemeral()
        .then((result) => {
          if (result.deletedTotal > 0) {
            console.log(
              `[cleanup] removed ${result.deletedTotal} rows older than ${result.retentionHours}h`,
              result.deleted
            );
          }
        })
        .catch((error) => console.warn('[cleanup] ephemeral prune failed:', error.message));
    };
    ephemeralTimer = setInterval(pruneEphemeral, 60 * 60 * 1000);
    ephemeralTimer.unref?.();
    setTimeout(pruneEphemeral, 15_000).unref?.();
  } else {
    console.log('Ephemeral cleanup: disabled (RUN_CLEANUP_JOBS=false)');
  }
  console.log(`TicTacArena running at ${env.siteUrl} (port ${PORT})`);
  console.log(`Listening on ${HOST}:${PORT}`);
  if (!env.isProduction && HOST === '0.0.0.0') {
    for (const address of lanAddresses()) {
      console.log(`  LAN: http://${address}:${PORT}`);
    }
  }
  console.log(`Environment: ${env.nodeEnv}`);
});

let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[server] ${signal} received, shutting down...`);

  const force = setTimeout(() => {
    console.error('[server] Forced shutdown after timeout');
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    process.exit(1);
  }, 8000);
  force.unref();

  stopEventLoopMonitor();
  if (jobTimer) clearInterval(jobTimer);
  if (ephemeralTimer) clearInterval(ephemeralTimer);

  // Stop accepting new connections and let in-flight HTTP requests finish
  // (Cloud Run sends SIGTERM and allows a short grace period). Idle keep-alive
  // sockets are closed at once so they cannot hold the server open.
  server.close((error) => {
    if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') {
      console.error('[server] Close error:', error.message);
    }
    clearTimeout(force);
    console.log('[server] Shutdown complete');
    process.exit(0);
  });
  // Close Socket.IO connections and the HTTP server it wraps.
  io.close(() => {});
  if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('unhandledRejection', (reason) => {
  console.error('[server] Unhandled rejection:', reason?.stack || reason);
});

process.on('uncaughtException', (error) => {
  console.error('[server] Uncaught exception:', error);
  shutdown('uncaughtException');
});

module.exports = { app, server, io };
