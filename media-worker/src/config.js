const path = require("path");
const fs = require("fs");
const dotenv = require("dotenv");

const envAzurePath = path.resolve(__dirname, "../../.env.azure");
if (fs.existsSync(envAzurePath)) {
  dotenv.config({ path: envAzurePath });
} else {
  dotenv.config();
}

module.exports = {
  pollIntervalMs: Number(process.env.POLL_INTERVAL_MS || 4000),
  visibilityTimeoutSec: Number(process.env.QUEUE_VISIBILITY_TIMEOUT_SEC || 180),
  maxDequeueCount: 3,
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
    jobsQueue: "video-jobs",
    poisonQueue: "video-jobs-poison"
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
