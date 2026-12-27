const { createClient } = require("redis");
const config = require("./env");

let client = null;
let connected = false;
const stats = { hits: 0, misses: 0, bypasses: 0, errors: 0 };

async function initRedis() {
  if (!config.redisUrl) return false;
  if (client && connected) return true;

  client = createClient({
    url: config.redisUrl,
    socket: {
      reconnectStrategy: (retries) => (retries > 5 ? false : Math.min(retries * 200, 1000))
    }
  });

  client.on("error", () => {
    connected = false;
    stats.errors += 1;
  });
  client.on("ready", () => {
    connected = true;
  });

  try {
    await client.connect();
    connected = true;
    return true;
  } catch {
    connected = false;
    stats.errors += 1;
    return false;
  }
}

async function cacheGet(key) {
  if (!client || !connected) return null;
  try {
    const raw = await client.get(key);
    if (raw === null) {
      stats.misses += 1;
      return null;
    }
    stats.hits += 1;
    return JSON.parse(raw);
  } catch {
    stats.errors += 1;
    return null;
  }
}

async function cacheSet(key, value, ttlSeconds = 60) {
  if (!client || !connected) return;
  try {
    await client.setEx(key, ttlSeconds, JSON.stringify(value));
  } catch {
    stats.errors += 1;
  }
}

async function invalidateVideoCaches() {
  if (!client || !connected) return;
  try {
    const keys = [];
    for await (const key of client.scanIterator({ MATCH: "pr:*", COUNT: 100 })) {
      keys.push(key);
    }
    if (keys.length > 0) await client.del(keys);
  } catch {
    stats.errors += 1;
  }
}

function recordBypass() {
  stats.bypasses += 1;
}

function getCacheStats() {
  const total = stats.hits + stats.misses;
  return {
    connected,
    hits: stats.hits,
    misses: stats.misses,
    bypasses: stats.bypasses,
    errors: stats.errors,
    hitRatePercent: total > 0 ? Number(((stats.hits / total) * 100).toFixed(1)) : 0
  };
}

async function closeRedis() {
  if (client && connected) {
    await client.quit();
    connected = false;
  }
}

module.exports = {
  initRedis,
  cacheGet,
  cacheSet,
  invalidateVideoCaches,
  recordBypass,
  getCacheStats,
  closeRedis
};
