const path = require("path");
const fs = require("fs");
const dotenv = require("dotenv");

const envAzurePath = path.resolve(__dirname, "../../../.env.azure");
if (fs.existsSync(envAzurePath)) {
  dotenv.config({ path: envAzurePath });
} else {
  dotenv.config();
}

const isTest = process.env.NODE_ENV === "test";

module.exports = {
  isTest,
  nodeEnv: process.env.NODE_ENV || "development",
  port: Number(process.env.PORT || 3000),
  corsOrigins: (process.env.CORS_ORIGIN || "http://localhost:8080")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  jwtSecret: process.env.JWT_SECRET || (isTest ? "test-only-jwt-secret" : ""),
  adminEmail: (process.env.ADMIN_EMAIL || "admin@pulsereel.local").trim().toLowerCase(),
  rateLimitMax: Number(process.env.RATE_LIMIT_MAX || 1000),
  redisUrl: process.env.REDIS_URL || "",
  cosmos: {
    endpoint: process.env.AZURE_COSMOS_ENDPOINT || "",
    key: process.env.AZURE_COSMOS_KEY || "",
    database: process.env.AZURE_COSMOS_DATABASE || "pulsereel-db"
  },
  storage: {
    connectionString: process.env.AZURE_STORAGE_CONNECTION_STRING || "",
    rawContainer: "raw-uploads",
    processedContainer: "videos-processed",
    thumbnailsContainer: "thumbnails",
    jobsQueue: "video-jobs"
  },
  contentSafety: {
    endpoint: (process.env.AZURE_CONTENT_SAFETY_ENDPOINT || "").replace(/\/+$/, ""),
    key: process.env.AZURE_CONTENT_SAFETY_KEY || ""
  },
  language: {
    endpoint: (process.env.AZURE_LANGUAGE_ENDPOINT || "").replace(/\/+$/, ""),
    key: process.env.AZURE_LANGUAGE_KEY || ""
  },
  appInsightsConn: process.env.APPLICATIONINSIGHTS_CONNECTION_STRING || ""
};
