const { app, startServer, closeServer } = require('./server');

if (require.main === module) {
  startServer()
    .then(server => {
      const shutdown = signal => {
        console.log(`Received ${signal}; closing server and database pool.`);
        closeServer(server).catch(error => {
          console.error('Shutdown failed:', error.code || error.name);
          process.exitCode = 1;
        });
      };
      process.once('SIGINT', () => shutdown('SIGINT'));
      process.once('SIGTERM', () => shutdown('SIGTERM'));
    })
    .catch(async error => {
      console.error('Startup failed:', error.code || error.message);
      try {
        await closeServer(null);
      } catch (closeError) {
        console.error('Database pool cleanup failed:', closeError.code || closeError.name);
      }
      process.exitCode = 1;
    });
}

module.exports = { app, startServer, closeServer };
