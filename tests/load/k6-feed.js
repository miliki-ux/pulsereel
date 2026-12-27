import http from "k6/http";
import { check, sleep } from "k6";
import { Counter, Rate } from "k6/metrics";

const BASE = (__ENV.BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
const cacheHits = new Counter("pulsereel_cache_hits");
const cacheMisses = new Counter("pulsereel_cache_misses");
const cacheHitRate = new Rate("pulsereel_cache_hit_rate");

export const options = {
  stages: [
    { duration: "10s", target: 10 },
    { duration: "30s", target: 25 },
    { duration: "10s", target: 0 }
  ],
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<500"]
  }
};

function trackCache(res) {
  const hdr = (res.headers["X-Cache"] || res.headers["x-cache"] || "").toUpperCase();
  if (hdr.includes("HIT")) {
    cacheHits.add(1);
    cacheHitRate.add(true);
  } else if (hdr.includes("MISS")) {
    cacheMisses.add(1);
    cacheHitRate.add(false);
  }
}

export default function () {
  const feed = http.get(`${BASE}/api/videos?limit=15`);
  check(feed, { "feed 200": (r) => r.status === 200 });
  trackCache(feed);

  const search = http.get(`${BASE}/api/search?sort=newest`);
  check(search, { "search 200": (r) => r.status === 200 });
  trackCache(search);

  const health = http.get(`${BASE}/health`);
  check(health, { "health 200": (r) => r.status === 200 });

  sleep(0.5);
}
