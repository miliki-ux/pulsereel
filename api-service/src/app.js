const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const config = require("./config/env");
const { getCacheStats } = require("./config/redis");

const authRoutes = require("./routes/auth");
const videoRoutes = require("./routes/videos");
const searchRoutes = require("./routes/search");
const commentRoutes = require("./routes/comments");
const adminRoutes = require("./routes/admin");

const app = express();
app.set("trust proxy", 1);

app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || config.corsOrigins.includes(origin) || config.corsOrigins.includes("*")) {
        return callback(null, true);
      }
      return callback(new Error("CORS origin not allowed"));
    },
    credentials: true
  })
);
app.use(express.json({ limit: "1mb" }));

const generalLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: config.rateLimitMax,
  standardHeaders: true,
  legacyHeaders: false
});
const authLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false
});

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "pulsereel-api-service",
    timestamp: new Date().toISOString(),
    cache: getCacheStats()
  });
});

app.get("/api/metrics", (_req, res) => {
  res.json({
    uptimeSeconds: Math.floor(process.uptime()),
    memoryMb: Number((process.memoryUsage().rss / 1024 / 1024).toFixed(1)),
    cache: getCacheStats()
  });
});

app.use("/api/auth", authLimiter, authRoutes);
app.use("/api/videos", generalLimiter, videoRoutes);
app.use("/api/videos/:id/comments", generalLimiter, commentRoutes);
app.use("/api/search", generalLimiter, searchRoutes);
app.use("/api/admin", generalLimiter, adminRoutes);

app.use((_req, res) => {
  res.status(404).json({ error: "Route not found." });
});

app.use((err, _req, res, _next) => {
  if (!config.isTest) {
    console.error("[API ERROR]", err.message);
  }
  const status = err.statusCode || err.status || (err.message === "CORS origin not allowed" ? 403 : 500);
  res.status(status).json({ error: status >= 500 ? "Internal server error." : err.message });
});

module.exports = app;
