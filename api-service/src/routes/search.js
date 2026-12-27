const express = require("express");
const { getContainers } = require("../config/cosmos");
const { hydrateVideoUrls } = require("../config/storage");
const { cacheGet, cacheSet, recordBypass } = require("../config/redis");

const router = express.Router();

router.get("/", async (req, res, next) => {
  try {
    const q = String(req.query.q || "").trim().toLowerCase().slice(0, 80);
    const tag = String(req.query.tag || "").trim().toLowerCase().slice(0, 50);
    const sentiment = String(req.query.sentiment || "").trim().toLowerCase();
    const sort = String(req.query.sort || "newest").trim().toLowerCase();
    const limit = Math.min(Math.max(Number(req.query.limit || 20), 1), 30);
    const bypass = req.query.bypassCache === "true" || req.headers["x-bypass-cache"] === "true";

    const cacheKey = `pr:search:${encodeURIComponent(q)}:${encodeURIComponent(tag)}:${sentiment}:${sort}:${limit}`;
    if (!bypass) {
      const cached = await cacheGet(cacheKey);
      if (cached) {
        res.set("X-Cache", "HIT");
        res.set("Cache-Control", "public, max-age=15");
        return res.json({
          items: cached.map(hydrateVideoUrls),
          count: cached.length,
          query: { q, tag, sentiment, sort },
          source: "redis"
        });
      }
    } else {
      recordBypass();
    }

    const conditions = ["c.status = 'READY'"];
    const parameters = [{ name: "@limit", value: limit }];

    if (q) {
      conditions.push(
        "(CONTAINS(LOWER(c.title), @q) OR CONTAINS(LOWER(c.description), @q) OR CONTAINS(LOWER(c.creatorName), @q) OR CONTAINS(LOWER(c.transcript), @q) OR EXISTS(SELECT VALUE t FROM t IN c.tags WHERE CONTAINS(LOWER(t), @q)))"
      );
      parameters.push({ name: "@q", value: q });
    }
    if (tag) {
      conditions.push("EXISTS(SELECT VALUE t FROM t IN c.tags WHERE LOWER(t) = @tag)");
      parameters.push({ name: "@tag", value: tag });
    }
    if (["positive", "neutral", "negative", "mixed"].includes(sentiment)) {
      conditions.push("LOWER(c.sentiment) = @sentiment");
      parameters.push({ name: "@sentiment", value: sentiment });
    }

    let orderBy = "c.createdAt DESC";
    if (sort === "likes") orderBy = "c.likeCount DESC";
    else if (sort === "comments") orderBy = "c.commentCount DESC";

    const sql = `SELECT TOP @limit c.id, c.creatorId, c.creatorName, c.title, c.description, c.status, c.processedBlobName, c.thumbnailBlobName, c.tags, c.sentiment, c.sentimentScores, c.likeCount, c.commentCount, c.durationSeconds, c.createdAt FROM c WHERE ${conditions.join(" AND ")} ORDER BY ${orderBy}`;

    const { videos } = getContainers();
    const { resources } = await videos.items.query({ query: sql, parameters }).fetchAll();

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
      query: { q, tag, sentiment, sort },
      source: "cosmos"
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
