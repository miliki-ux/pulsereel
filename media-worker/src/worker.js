const config = require("./config");

if (config.appInsightsConn) {
  const appInsights = require("applicationinsights");
  appInsights
    .setup(config.appInsightsConn)
    .setSendLiveMetrics(true)
    .start();
  console.log("[Worker Telemetry] Application Insights enabled (Live Metrics ON)");
}

const fs = require("fs");
const os = require("os");
const path = require("path");
const { CosmosClient, ConnectionMode } = require("@azure/cosmos");
const { BlobServiceClient } = require("@azure/storage-blob");
const { QueueServiceClient } = require("@azure/storage-queue");
const { createClient } = require("redis");
const { transcodeVideo } = require("./transcode");
const { moderateText, moderateImage, analyzeLanguage } = require("./aiServices");

let stopping = false;
let redisClient = null;
let redisReady = false;

process.on("SIGTERM", () => { stopping = true; console.log("[Worker] SIGTERM received, shutting down..."); });
process.on("SIGINT", () => { stopping = true; console.log("[Worker] SIGINT received, shutting down..."); });

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function initRedis() {
  if (!config.redisUrl) return;
  redisClient = createClient({
    url: config.redisUrl,
    socket: { reconnectStrategy: (r) => (r > 5 ? false : Math.min(r * 300, 1500)) }
  });
  redisClient.on("error", () => { redisReady = false; });
  redisClient.on("ready", () => { redisReady = true; });
  try {
    await redisClient.connect();
    redisReady = true;
    console.log("[Worker Cache] Redis connected for cache invalidation");
  } catch {
    redisReady = false;
    console.log("[Worker Cache] Redis unreachable; continuing without cache invalidation");
  }
}

async function invalidateCaches() {
  if (!redisClient || !redisReady) return;
  try {
    const keys = [];
    for await (const k of redisClient.scanIterator({ MATCH: "pr:*", COUNT: 100 })) {
      keys.push(k);
    }
    if (keys.length > 0) await redisClient.del(keys);
  } catch (err) {
    console.warn("[Worker Cache] Invalidation warning:", err.message);
  }
}

async function main() {
  if (!config.storage.connectionString || !config.cosmos.endpoint || !config.cosmos.key) {
    throw new Error("Missing Azure Storage or Cosmos DB environment variables.");
  }

  await initRedis();

  const blobService = BlobServiceClient.fromConnectionString(config.storage.connectionString);
  const queueService = QueueServiceClient.fromConnectionString(config.storage.connectionString);
  const rawContainer = blobService.getContainerClient(config.storage.rawContainer);
  const processedContainer = blobService.getContainerClient(config.storage.processedContainer);
  const thumbContainer = blobService.getContainerClient(config.storage.thumbnailsContainer);
  const jobsQueue = queueService.getQueueClient(config.storage.jobsQueue);
  const poisonQueue = queueService.getQueueClient(config.storage.poisonQueue);

  await jobsQueue.createIfNotExists();
  await poisonQueue.createIfNotExists();

  const cosmos = new CosmosClient({
    endpoint: config.cosmos.endpoint,
    key: config.cosmos.key,
    connectionPolicy: {
      connectionMode: ConnectionMode.Gateway,
      requestTimeout: 10000,
      enableEndpointDiscovery: true,
      retryOptions: {
        maxRetryAttemptOnThrottledRequests: 9,
        maxWaitTimeInSeconds: 30,
        fixedRetryIntervalInMilliseconds: 0
      }
    }
  });
  const videosContainer = cosmos.database(config.cosmos.database).container("videos");

  console.log(`[Worker] PulseReel media-worker polling queue '${config.storage.jobsQueue}' every ${config.pollIntervalMs}ms...`);

  while (!stopping) {
    try {
      const resp = await jobsQueue.receiveMessages({
        numberOfMessages: 1,
        visibilityTimeout: config.visibilityTimeoutSec
      });

      const items = resp.receivedMessageItems || [];
      if (items.length === 0) {
        await sleep(config.pollIntervalMs);
        continue;
      }

      const msg = items[0];
      let job = null;

      try {
        const decoded = Buffer.from(msg.messageText, "base64").toString("utf8");
        job = JSON.parse(decoded);
      } catch (parseErr) {
        console.error("[Worker] Malformed message, moving to poison queue:", parseErr.message);
        await poisonQueue.sendMessage(msg.messageText);
        await jobsQueue.deleteMessage(msg.messageId, msg.popReceipt);
        continue;
      }

      if ((msg.dequeueCount || 1) > config.maxDequeueCount) {
        console.error(`[Worker] Job ${job.videoId} exceeded max retries; moving to poison queue.`);
        await poisonQueue.sendMessage(
          Buffer.from(JSON.stringify({ ...job, reason: "Exceeded maxDequeueCount" })).toString("base64")
        );
        const { resource: v } = await videosContainer.item(job.videoId, job.videoId).read();
        if (v) {
          v.status = "FAILED";
          v.updatedAt = new Date().toISOString();
          await videosContainer.item(job.videoId, job.videoId).replace(v);
        }
        await jobsQueue.deleteMessage(msg.messageId, msg.popReceipt);
        continue;
      }

      const started = Date.now();
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "pr-"));
      try {
        const { resource: video } = await videosContainer.item(job.videoId, job.videoId).read();
        if (!video) {
          console.warn(`[Worker] Video ${job.videoId} deleted before processing; discarding message.`);
          await jobsQueue.deleteMessage(msg.messageId, msg.popReceipt);
          continue;
        }

        console.log(`[Worker] Processing videoId=${job.videoId} raw=${job.rawBlobName} (attempt ${msg.dequeueCount || 1})`);

        const ext = path.extname(job.rawBlobName) || ".mp4";
        const inputPath = path.join(workDir, `raw${ext}`);
        const outputMp4 = path.join(workDir, `${job.videoId}.mp4`);
        const outputThumb = path.join(workDir, `${job.videoId}.jpg`);

        // 1. Download raw video from private container
        const rawBlob = rawContainer.getBlobClient(job.rawBlobName);
        await rawBlob.downloadToFile(inputPath);

        // 2. Transcode to mobile-optimized H.264/AAC MP4 (+faststart) & extract thumbnail
        const { durationSeconds } = await transcodeVideo(inputPath, outputMp4, outputThumb);

        // 3. Upload processed MP4 & thumbnail to private containers
        const processedBlobName = `${job.videoId}.mp4`;
        const thumbnailBlobName = `${job.videoId}.jpg`;

        await processedContainer.getBlockBlobClient(processedBlobName).uploadFile(outputMp4, {
          blobHTTPHeaders: { blobContentType: "video/mp4", blobCacheControl: "private, max-age=3600" }
        });
        await thumbContainer.getBlockBlobClient(thumbnailBlobName).uploadFile(outputThumb, {
          blobHTTPHeaders: { blobContentType: "image/jpeg", blobCacheControl: "private, max-age=3600" }
        });

        // 4. Run Azure AI Content Safety (text + image) & AI Language (sentiment + key phrases) in parallel
        const combinedText = `${video.title || ""} ${video.description || ""}`.trim();
        const [textSafety, imageSafety, langAnalysis] = await Promise.all([
          moderateText(combinedText),
          moderateImage(outputThumb),
          analyzeLanguage(combinedText)
        ]);

        const flagged = Boolean(textSafety.flagged || imageSafety.flagged);

        // 5. Update Cosmos DB metadata
        video.status = flagged ? "FLAGGED" : "READY";
        video.processedBlobName = processedBlobName;
        video.thumbnailBlobName = thumbnailBlobName;
        video.durationSeconds = durationSeconds;
        video.tags = langAnalysis.tags;
        video.sentiment = langAnalysis.sentiment;
        video.sentimentScores = langAnalysis.sentimentScores;
        video.aiModeration = { text: textSafety, image: imageSafety, flagged };
        video.processedAt = new Date().toISOString();
        video.processingMs = Date.now() - started;

        await videosContainer.item(job.videoId, job.videoId).replace(video);

        // 6. Clean up raw upload & invalidate Redis cache
        await rawBlob.deleteIfExists().catch(() => {});
        await invalidateCaches();

        // 7. Acknowledge & delete queue message
        await jobsQueue.deleteMessage(msg.messageId, msg.popReceipt);
        console.log(
          `[Worker] DONE videoId=${job.videoId} status=${video.status} duration=${durationSeconds}s tags=[${video.tags.join(", ")}] time=${video.processingMs}ms`
        );
      } catch (jobErr) {
        console.error(`[Worker] Error processing ${job.videoId}:`, jobErr.message);
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    } catch (loopErr) {
      console.error("[Worker] Queue poll error:", loopErr.message);
      await sleep(config.pollIntervalMs);
    }
  }

  if (redisClient && redisReady) {
    await redisClient.quit().catch(() => {});
  }
  console.log("[Worker] Shutdown complete.");
}

main().catch((err) => {
  console.error("[Worker FATAL]", err);
  process.exit(1);
});
