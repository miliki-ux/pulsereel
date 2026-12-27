const express = require("express");
const path = require("path");
const { v4: uuidv4 } = require("uuid");
const { getContainers } = require("../config/cosmos");
const config = require("../config/env");
const {
  createBlobSasUrl,
  hydrateVideoUrls,
  rawBlobExists,
  deleteBlobIfExists,
  enqueueVideoJob
} = require("../config/storage");
const {
  cacheGet,
  cacheSet,
  invalidateVideoCaches,
  recordBypass
} = require("../config/redis");
const { requireAuth, requireRole, optionalAuth } = require("../middleware/auth");

const router = express.Router();
const ALLOWED_EXTS = new Set([".mp4", ".mov", ".webm", ".m4v"]);

function shouldBypassCache(req) {
  return req.query.bypassCache === "true" || req.headers["x-bypass-cache"] === "true";
}

router.get("/", optionalAuth, async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit || 12), 1), 30);
    const cacheKey = `pr:feed:${limit}`;
    const bypass = shouldBypassCache(req);

    if (!bypass) {
      const cached = await cacheGet(cacheKey);
      if (cached) {
        res.set("X-Cache", "HIT");
        res.set("Cache-Control", "public, max-age=15");
        return res.json({
          items: cached.map(hydrateVideoUrls),
          count: cached.length,
          source: "redis"
        });
      }
    } else {
      recordBypass();
    }

    const { videos } = getContainers();
    const { resources } = await videos.items
      .query({
        query:
          "SELECT TOP @limit c.id, c.creatorId, c.creatorName, c.title, c.description, c.status, c.processedBlobName, c.thumbnailBlobName, c.tags, c.sentiment, c.sentimentScores, c.aiModeration, c.likeCount, c.commentCount, c.durationSeconds, c.createdAt FROM c WHERE c.status = 'READY' ORDER BY c.createdAt DESC",
        parameters: [{ name: "@limit", value: limit }]
      })
      .fetchAll();

    if (!bypass) {
      await cacheSet(cacheKey, resources, 60);
      res.set("X-Cache", "MISS");
      res.set("Cache-Control", "public, max-age=15");
    } else {
      res.set("X-Cache", "BYPASS");
      res.set("Cache-Control", "no-store");
    }

    return res.json({
      items: resources.map(hydrateVideoUrls),
      count: resources.length,
      source: "cosmos"
    });
  } catch (err) {
    return next(err);
  }
});

router.get("/mine", requireAuth, requireRole("creator", "admin"), async (req, res, next) => {
  try {
    const { videos } = getContainers();
    const { resources } = await videos.items
      .query({
        query: "SELECT * FROM c WHERE c.creatorId = @creatorId ORDER BY c.createdAt DESC",
        parameters: [{ name: "@creatorId", value: req.user.id }]
      })
      .fetchAll();

    return res.json({ items: resources.map(hydrateVideoUrls), count: resources.length });
  } catch (err) {
    return next(err);
  }
});

router.post("/upload-url", requireAuth, requireRole("creator", "admin"), async (req, res, next) => {
  try {
    const title = String(req.body.title || "").trim().slice(0, 120);
    const description = String(req.body.description || "").trim().slice(0, 600);
    const fileName = String(req.body.fileName || "clip.mp4").trim();
    const contentType = String(req.body.contentType || "video/mp4").trim();

    if (title.length < 3) {
      return res.status(400).json({ error: "Video title must be at least 3 characters." });
    }
    if (!contentType.startsWith("video/")) {
      return res.status(400).json({ error: "Only video/* MIME types are permitted." });
    }

    const ext = path.extname(fileName).toLowerCase();
    const safeExt = ALLOWED_EXTS.has(ext) ? ext : ".mp4";
    const videoId = uuidv4();
    const rawBlobName = `${videoId}${safeExt}`;

    const uploadUrl = createBlobSasUrl({
      containerName: config.storage.rawContainer,
      blobName: rawBlobName,
      permissions: "cw",
      expiresMinutes: 10,
      contentType
    });

    const videoDoc = {
      id: videoId,
      creatorId: req.user.id,
      creatorName: req.user.displayName,
      title,
      description,
      status: "UPLOADING",
      rawBlobName,
      processedBlobName: null,
      thumbnailBlobName: null,
      tags: [],
      sentiment: "neutral",
      sentimentScores: { positive: 0, neutral: 1, negative: 0 },
      aiModeration: null,
      transcript: "",
      likeCount: 0,
      commentCount: 0,
      durationSeconds: 0,
      createdAt: new Date().toISOString()
    };

    const { videos } = getContainers();
    await videos.items.create(videoDoc);

    return res.status(201).json({
      videoId,
      rawBlobName,
      uploadUrl,
      expiresInSeconds: 600
    });
  } catch (err) {
    return next(err);
  }
});

router.post("/:id/complete", requireAuth, requireRole("creator", "admin"), async (req, res, next) => {
  try {
    const videoId = req.params.id;
    const { videos } = getContainers();
    const { resource: video } = await videos.item(videoId, videoId).read();

    if (!video) return res.status(404).json({ error: "Video not found." });
    if (video.creatorId !== req.user.id && req.user.role !== "admin") {
      return res.status(403).json({ error: "You can only finalize your own uploads." });
    }

    const exists = await rawBlobExists(video.rawBlobName);
    if (!exists) {
      return res.status(400).json({ error: "Uploaded blob was not found in raw-uploads yet." });
    }

    video.status = "PROCESSING";
    video.updatedAt = new Date().toISOString();
    await videos.item(videoId, videoId).replace(video);

    await enqueueVideoJob({
      videoId: video.id,
      rawBlobName: video.rawBlobName,
      title: video.title,
      description: video.description,
      creatorId: video.creatorId,
      creatorName: video.creatorName,
      enqueuedAt: new Date().toISOString()
    });

    await invalidateVideoCaches();

    return res.status(202).json({
      videoId: video.id,
      status: "PROCESSING",
      message: "Upload received and queued for asynchronous transcoding and AI analysis."
    });
  } catch (err) {
    return next(err);
  }
});

router.get("/:id", optionalAuth, async (req, res, next) => {
  try {
    const videoId = req.params.id;
    const { videos } = getContainers();
    const { resource: video } = await videos.item(videoId, videoId).read();

    if (!video) return res.status(404).json({ error: "Video not found." });

    const isOwnerOrAdmin = req.user && (req.user.id === video.creatorId || req.user.role === "admin");
    if (video.status !== "READY" && !isOwnerOrAdmin) {
      return res.status(404).json({ error: "Video not available." });
    }

    return res.json(hydrateVideoUrls(video));
  } catch (err) {
    return next(err);
  }
});

router.post("/:id/like", requireAuth, async (req, res, next) => {
  try {
    const videoId = req.params.id;
    const likeId = `${videoId}:${req.user.id}`;
    const { videos, likes } = getContainers();

    const { resource: video } = await videos.item(videoId, videoId).read();
    if (!video || video.status !== "READY") {
      return res.status(404).json({ error: "Video not found." });
    }

    const { resource: existing } = await likes.item(likeId, videoId).read();
    let liked = false;
    let delta = 0;

    if (existing) {
      await likes.item(likeId, videoId).delete();
      delta = -1;
      liked = false;
    } else {
      await likes.items.create({
        id: likeId,
        videoId,
        userId: req.user.id,
        createdAt: new Date().toISOString()
      });
      delta = 1;
      liked = true;
    }

    const { resource: updated } = await videos
      .item(videoId, videoId)
      .patch([{ op: "incr", path: "/likeCount", value: delta }]);

    await invalidateVideoCaches();
    return res.json({ videoId, liked, likeCount: Math.max(0, updated.likeCount || 0) });
  } catch (err) {
    return next(err);
  }
});

router.delete("/:id", requireAuth, async (req, res, next) => {
  try {
    const videoId = req.params.id;
    const { videos } = getContainers();
    const { resource: video } = await videos.item(videoId, videoId).read();

    if (!video) return res.status(404).json({ error: "Video not found." });
    if (video.creatorId !== req.user.id && req.user.role !== "admin") {
      return res.status(403).json({ error: "Only the creator or an admin can delete this video." });
    }

    await Promise.allSettled([
      deleteBlobIfExists(config.storage.rawContainer, video.rawBlobName),
      deleteBlobIfExists(config.storage.processedContainer, video.processedBlobName),
      deleteBlobIfExists(config.storage.thumbnailsContainer, video.thumbnailBlobName)
    ]);

    await videos.item(videoId, videoId).delete();
    await invalidateVideoCaches();

    return res.json({ deleted: true, videoId });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
