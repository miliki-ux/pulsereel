process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "test-only-jwt-secret";

const request = require("supertest");
const jwt = require("jsonwebtoken");

const mockVideosQuery = jest.fn();
jest.mock("../src/config/cosmos", () => ({
  getContainers: () => ({
    users: { items: { query: () => ({ fetchAll: async () => ({ resources: [] }) }), create: jest.fn() } },
    videos: { items: { query: () => ({ fetchAll: mockVideosQuery }), create: jest.fn() } },
    comments: { items: { query: () => ({ fetchAll: async () => ({ resources: [] }) }), create: jest.fn() } },
    likes: { items: { create: jest.fn() } }
  })
}));

jest.mock("../src/config/storage", () => ({
  createBlobSasUrl: () => "https://example.blob.core.windows.net/raw-uploads/demo.mp4?sig=mock",
  hydrateVideoUrls: (v) => ({ ...v, videoUrl: "https://example.blob.core.windows.net/videos-processed/demo.mp4?sig=mock" }),
  rawBlobExists: async () => true,
  deleteBlobIfExists: async () => {},
  enqueueVideoJob: async () => {}
}));

const mockCacheStore = new Map();
jest.mock("../src/config/redis", () => ({
  initRedis: async () => true,
  cacheGet: async (k) => (mockCacheStore.has(k) ? mockCacheStore.get(k) : null),
  cacheSet: async (k, v) => { mockCacheStore.set(k, v); },
  invalidateVideoCaches: async () => { mockCacheStore.clear(); },
  recordBypass: () => {},
  getCacheStats: () => ({ connected: true, hits: 1, misses: 1, bypasses: 0, errors: 0, hitRatePercent: 50 }),
  closeRedis: async () => {}
}));

const app = require("../src/app");

function makeToken(role) {
  return jwt.sign(
    { sub: `user-${role}`, email: `${role}@pulsereel.test`, displayName: role, role },
    process.env.JWT_SECRET,
    { expiresIn: "1h", issuer: "pulsereel-api" }
  );
}

beforeEach(() => {
  mockCacheStore.clear();
  mockVideosQuery.mockReset();
});

describe("PulseReel api-service", () => {
  test("GET /health returns 200 ok", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
  });

  test("POST /api/videos/upload-url blocks unauthenticated calls (401)", async () => {
    const res = await request(app).post("/api/videos/upload-url").send({ title: "Demo clip" });
    expect(res.status).toBe(401);
  });

  test("POST /api/videos/upload-url blocks consumer role (403 RBAC)", async () => {
    const res = await request(app)
      .post("/api/videos/upload-url")
      .set("Authorization", `Bearer ${makeToken("consumer")}`)
      .send({ title: "Demo clip", contentType: "video/mp4" });
    expect(res.status).toBe(403);
  });

  test("GET /api/admin/overview blocks creator role (403 RBAC)", async () => {
    const res = await request(app)
      .get("/api/admin/overview")
      .set("Authorization", `Bearer ${makeToken("creator")}`);
    expect(res.status).toBe(403);
  });

  test("POST /api/auth/register validates email and password length (400)", async () => {
    const res = await request(app)
      .post("/api/auth/register")
      .send({ email: "bad-email", password: "123", displayName: "Test" });
    expect(res.status).toBe(400);
  });

  test("GET /api/videos serves MISS then HIT via Redis cache-aside", async () => {
    mockVideosQuery.mockResolvedValue({
      resources: [{ id: "v1", title: "Cloud Native Clip", status: "READY", processedBlobName: "v1.mp4", tags: ["azure"] }]
    });

    const first = await request(app).get("/api/videos");
    expect(first.status).toBe(200);
    expect(first.headers["x-cache"]).toBe("MISS");
    expect(first.body.source).toBe("cosmos");

    const second = await request(app).get("/api/videos");
    expect(second.status).toBe(200);
    expect(second.headers["x-cache"]).toBe("HIT");
    expect(second.body.source).toBe("redis");
    expect(mockVideosQuery).toHaveBeenCalledTimes(1);
  });
});
