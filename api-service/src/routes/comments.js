const express = require("express");
const { v4: uuidv4 } = require("uuid");
const { getContainers } = require("../config/cosmos");
const { moderateText, analyzeSentiment } = require("../config/ai");
const { invalidateVideoCaches } = require("../config/redis");
const { requireAuth } = require("../middleware/auth");

const router = express.Router({ mergeParams: true });

router.get("/", async (req, res, next) => {
  try {
    const videoId = req.params.id;
    const { comments } = getContainers();
    const { resources } = await comments.items
      .query({
        query:
          "SELECT c.id, c.videoId, c.userId, c.displayName, c.text, c.sentiment, c.confidenceScores, c.createdAt FROM c WHERE c.videoId = @videoId AND c.flagged = false ORDER BY c.createdAt DESC",
        parameters: [{ name: "@videoId", value: videoId }]
      })
      .fetchAll();

    return res.json({ items: resources, count: resources.length });
  } catch (err) {
    return next(err);
  }
});

router.post("/", requireAuth, async (req, res, next) => {
  try {
    const videoId = req.params.id;
    const text = String(req.body.text || "").trim().slice(0, 500);
    if (!text) {
      return res.status(400).json({ error: "Comment text cannot be empty." });
    }

    const { videos, comments } = getContainers();
    const { resource: video } = await videos.item(videoId, videoId).read();
    if (!video || video.status !== "READY") {
      return res.status(404).json({ error: "Video not found." });
    }

    const [safety, sent] = await Promise.all([
      moderateText(text),
      analyzeSentiment(text)
    ]);

    const commentDoc = {
      id: uuidv4(),
      videoId,
      userId: req.user.id,
      displayName: req.user.displayName,
      text,
      sentiment: sent.sentiment,
      confidenceScores: sent.confidenceScores || null,
      flagged: Boolean(safety.flagged),
      aiModeration: safety,
      createdAt: new Date().toISOString()
    };

    await comments.items.create(commentDoc);

    if (!commentDoc.flagged) {
      await videos
        .item(videoId, videoId)
        .patch([{ op: "incr", path: "/commentCount", value: 1 }]);
      await invalidateVideoCaches();
      return res.status(201).json(commentDoc);
    }

    return res.status(202).json({
      id: commentDoc.id,
      flagged: true,
      message: "Comment held for Admin review by Azure AI Content Safety.",
      aiModeration: safety
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
