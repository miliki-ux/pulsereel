const express = require("express");
const { getContainers } = require("../config/cosmos");
const { hydrateVideoUrls } = require("../config/storage");
const { getCacheStats, invalidateVideoCaches } = require("../config/redis");
const { requireAuth, requireRole } = require("../middleware/auth");

const router = express.Router();
router.use(requireAuth, requireRole("admin"));

router.get("/overview", async (_req, res, next) => {
  try {
    const { videos, comments, users } = getContainers();
    const [vRes, cRes, uRes] = await Promise.all([
      videos.items.query("SELECT VALUE COUNT(1) FROM c").fetchAll(),
      comments.items.query("SELECT VALUE COUNT(1) FROM c WHERE c.flagged = true").fetchAll(),
      users.items.query("SELECT VALUE COUNT(1) FROM c").fetchAll()
    ]);

    return res.json({
      totalVideos: vRes.resources[0] || 0,
      flaggedComments: cRes.resources[0] || 0,
      totalUsers: uRes.resources[0] || 0,
      cache: getCacheStats()
    });
  } catch (err) {
    return next(err);
  }
});

router.get("/flagged", async (_req, res, next) => {
  try {
    const { videos, comments } = getContainers();
    const [vRes, cRes] = await Promise.all([
      videos.items
        .query("SELECT * FROM c WHERE c.status = 'FLAGGED' OR c.status = 'PROCESSING' ORDER BY c.createdAt DESC")
        .fetchAll(),
      comments.items
        .query("SELECT * FROM c WHERE c.flagged = true ORDER BY c.createdAt DESC")
        .fetchAll()
    ]);

    return res.json({
      videos: vRes.resources.map(hydrateVideoUrls),
      comments: cRes.resources
    });
  } catch (err) {
    return next(err);
  }
});

router.patch("/videos/:id/moderate", async (req, res, next) => {
  try {
    const action = String(req.body.action || "").toLowerCase();
    if (!["approve", "reject"].includes(action)) {
      return res.status(400).json({ error: "action must be 'approve' or 'reject'." });
    }
    const videoId = req.params.id;
    const { videos } = getContainers();
    const { resource: video } = await videos.item(videoId, videoId).read();
    if (!video) return res.status(404).json({ error: "Video not found." });

    video.status = action === "approve" ? "READY" : "REMOVED";
    video.moderatedBy = req.user.email;
    video.moderatedAt = new Date().toISOString();
    await videos.item(videoId, videoId).replace(video);
    await invalidateVideoCaches();

    return res.json({ videoId, status: video.status });
  } catch (err) {
    return next(err);
  }
});

router.patch("/comments/:videoId/:commentId/moderate", async (req, res, next) => {
  try {
    const action = String(req.body.action || "").toLowerCase();
    if (!["approve", "reject"].includes(action)) {
      return res.status(400).json({ error: "action must be 'approve' or 'reject'." });
    }
    const { videoId, commentId } = req.params;
    const { comments, videos } = getContainers();
    const { resource: comment } = await comments.item(commentId, videoId).read();
    if (!comment) return res.status(404).json({ error: "Comment not found." });

    if (action === "approve") {
      comment.flagged = false;
      await comments.item(commentId, videoId).replace(comment);
      await videos.item(videoId, videoId).patch([{ op: "incr", path: "/commentCount", value: 1 }]);
      await invalidateVideoCaches();
      return res.json({ commentId, status: "APPROVED" });
    }

    await comments.item(commentId, videoId).delete();
    return res.json({ commentId, status: "DELETED" });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
