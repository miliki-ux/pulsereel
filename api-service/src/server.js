const config = require("./config/env");

if (config.appInsightsConn) {
  const appInsights = require("applicationinsights");
  appInsights
    .setup(config.appInsightsConn)
    .setSendLiveMetrics(true)
    .start();
  console.log("[Telemetry] Azure Application Insights enabled (Live Metrics ON)");
}

const app = require("./app");
const { initRedis, closeRedis } = require("./config/redis");

async function start() {
  const redisUp = await initRedis();
  console.log(`[Cache] Redis connected: ${redisUp}`);

  const server = app.listen(config.port, () => {
    console.log(`[API] PulseReel api-service listening on http://localhost:${config.port}`);
  });

  const shutdown = async () => {
    console.log("[API] Graceful shutdown initiated...");
    await closeRedis();
    server.close(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

start();
