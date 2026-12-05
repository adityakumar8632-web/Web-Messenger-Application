import 'dotenv/config';
import { parseEnv } from './config/env.js';
import { createDatabaseClient } from './infrastructure/database/client.js';
import { buildApp } from './app.js';

async function start(): Promise<void> {
  const env = parseEnv(process.env);
  const database = createDatabaseClient(env);
  const runtime = await buildApp({
    env,
    database,
    enableRealtime: true,
    enableOutboxWorker: true,
  });

  let shuttingDown = false;

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    runtime.app.log.info({ signal }, 'Graceful shutdown initiated');

    const forceExitTimer = setTimeout(() => {
      runtime.app.log.fatal('Graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, 10_000);
    forceExitTimer.unref();

    try {
      await runtime.close();
      await database.close();
      runtime.app.log.info('Graceful shutdown completed');
      process.exit(0);
    } catch (error) {
      runtime.app.log.error({ err: error }, 'Error during graceful shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  try {
    await runtime.app.listen({ host: env.HOST, port: env.PORT });
    runtime.app.log.info({ host: env.HOST, port: env.PORT }, 'Server listening');
  } catch (error) {
    runtime.app.log.fatal({ err: error }, 'Failed to start server');
    await runtime.close();
    await database.close();
    process.exit(1);
  }
}

void start();
