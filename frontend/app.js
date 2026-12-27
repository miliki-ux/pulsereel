const API_BASE = (window.PULSEREEL_CONFIG?.API_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");

let token = localStorage.getItem("pr_token") || "";
let currentUser = JSON.parse(localStorage.getItem("pr_user") || "null");
let authMode = "login";
let activeCommentVideoId = null;
let feedVideos = [];
let muted = true;
let pollTimer = null;

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function showToast(msg, type = "info") {
  const el = document.getElementById("toast");
  const styles = {
    info: "bg-zinc-900 border-zinc-700 text-zinc-100",
    ok: "bg-emerald-950/95 border-emerald-500/40 text-emerald-200",
    warn: "bg-amber-950/95 border-amber-500/40 text-amber-200",
    err: "bg-rose-950/95 border-rose-500/40 text-rose-200"
  };
  el.className = `fixed bottom-5 right-5 z-50 max-w-sm rounded-xl px-4 py-3 text-sm font-medium shadow-xl border ${styles[type] || styles.info}`;
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add("hidden"), 4000);
}

async function apiFetch(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (options.body && typeof options.body === "object") {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(options.body);
  }
  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return { data, headers: res.headers };
}

function updateAuthUI() {
  const badge = document.getElementById("userBadge");
  const authBtn = document.getElementById("authBtn");
  const adminTab = document.getElementById("adminTabBtn");
  const studioGate = document.getElementById("studioGate");
  const uploadForm = document.getElementById("uploadForm");

  if (currentUser) {
    badge.classList.remove("hidden");
    badge.innerHTML = `<span class="w-2 h-2 rounded-full bg-emerald-400"></span>${esc(currentUser.displayName)} <span class="uppercase text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-cyan-300">${esc(currentUser.role)}</span>`;
    authBtn.textContent = "Sign Out";
    authBtn.className = "px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-sm font-medium";
    adminTab.classList.toggle("hidden", currentUser.role !== "admin");
  } else {
    badge.classList.add("hidden");
    authBtn.textContent = "Sign In";
    authBtn.className = "px-3 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-600 text-white text-sm font-semibold";
    adminTab.classList.add("hidden");
  }

  if (!currentUser) {
    studioGate.textContent = "Sign in as a Creator or Admin to upload videos directly to Azure Blob Storage.";
    studioGate.classList.remove("hidden");
    uploadForm.classList.add("opacity-50", "pointer-events-none");
  } else if (currentUser.role === "consumer") {
    studioGate.textContent = "RBAC active: your account role is 'consumer'. Only 'creator' or 'admin' roles can upload videos (API returns 403 Forbidden).";
    studioGate.classList.remove("hidden");
    uploadForm.classList.add("opacity-50", "pointer-events-none");
  } else {
    studioGate.classList.add("hidden");
    uploadForm.classList.remove("opacity-50", "pointer-events-none");
  }
}

function switchTab(name) {
  document.querySelectorAll(".tab-panel").forEach((el) => el.classList.add("hidden"));
  document.getElementById(`tab-${name}`).classList.remove("hidden");
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    const active = btn.dataset.tab === name;
    btn.classList.toggle("bg-zinc-800", active);
    btn.classList.toggle("text-white", active);
    btn.classList.toggle("text-zinc-400", !active);
  });
  if (name === "feed") loadFeed();
  if (name === "search") runSearch();
  if (name === "studio") loadMyVideos();
  if (name === "admin") loadAdmin();
}

function renderSentimentPill(sentiment) {
  const s = ["positive", "negative", "mixed", "neutral"].includes(sentiment) ? sentiment : "neutral";
  return `<span class="text-[11px] px-2 py-0.5 rounded-full capitalize sentiment-${s}">${esc(s)}</span>`;
}
async function loadFeed() {
  const container = document.getElementById("feedContainer");
  const badge = document.getElementById("feedSourceBadge");
  try {
    const { data, headers } = await apiFetch("/api/videos?limit=15");
    const xCache = headers.get("x-cache") || data.source;
    feedVideos = data.items || [];
    badge.innerHTML = `<span class="w-2 h-2 rounded-full ${data.source === "redis" ? "bg-emerald-400" : "bg-cyan-400"}"></span>Source: <b>${esc(data.source)}</b> <span class="text-zinc-400">(${esc(xCache)})</span>`;
    badge.classList.remove("hidden");

    if (feedVideos.length === 0) {
      container.innerHTML = `<div class="h-full flex flex-col items-center justify-center text-center px-6 gap-4">
        <div class="w-16 h-16 rounded-2xl bg-gradient-to-br from-rose-500/20 to-cyan-400/20 border border-zinc-800 flex items-center justify-center text-2xl">▶</div>
        <h2 class="text-xl font-bold">No published reels yet</h2>
        <p class="text-sm text-zinc-400 max-w-md">Sign in as a Creator, open the <b>Creator</b> tab, and upload your first short video. Our async FFmpeg + Azure AI worker will transcode, moderate, and auto-tag it.</p>
        <button id="emptyUploadBtn" class="px-5 py-2.5 rounded-xl bg-rose-500 hover:bg-rose-600 text-sm font-semibold">Open Creator Studio</button></div>`;
      document.getElementById("emptyUploadBtn").onclick = () => switchTab("studio");
      return;
    }

    container.innerHTML = feedVideos.map((v) => `
      <article class="reel-card relative w-full flex items-center justify-center bg-zinc-950" data-id="${esc(v.id)}">
        <div class="relative w-full max-w-[440px] h-full sm:h-[92%] sm:rounded-3xl overflow-hidden bg-black border border-zinc-800/80 shadow-2xl">
          <video class="reel-video w-full h-full object-cover cursor-pointer" src="${esc(v.videoUrl || "")}" poster="${esc(v.thumbnailUrl || "")}" loop playsinline ${muted ? "muted" : ""} preload="metadata"></video>
          <div class="reel-gradient pointer-events-none absolute inset-0"></div>
          <button class="mute-btn absolute top-4 right-4 z-20 px-3 py-1.5 rounded-full bg-black/60 border border-white/15 text-xs font-medium backdrop-blur">${muted ? "🔇 Tap to unmute" : "🔊 Sound on"}</button>
          <div class="absolute bottom-5 left-4 right-20 z-20 space-y-2">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="font-bold text-sm">@${esc(v.creatorName || "creator")}</span>
              ${renderSentimentPill(v.sentiment)}
              ${v.durationSeconds ? `<span class="text-[11px] px-2 py-0.5 rounded-full bg-black/60 text-zinc-300">${esc(v.durationSeconds)}s</span>` : ""}
            </div>
            <h3 class="font-semibold text-base leading-snug">${esc(v.title)}</h3>
            ${v.description ? `<p class="text-xs text-zinc-300 line-clamp-2">${esc(v.description)}</p>` : ""}
            <div class="flex flex-wrap gap-1.5 pt-1">${(v.tags || []).slice(0, 6).map((t) => `<button class="tag-chip text-[11px] px-2 py-0.5 rounded-full bg-cyan-500/20 border border-cyan-400/30 text-cyan-200 hover:bg-cyan-500/30" data-tag="${esc(t)}">#${esc(t)}</button>`).join("")}</div>
          </div>
          <div class="absolute bottom-6 right-3 z-20 flex flex-col items-center gap-4 text-xs">
            <button class="like-btn flex flex-col items-center gap-1" data-id="${esc(v.id)}">
              <span class="w-11 h-11 rounded-full bg-black/60 border border-white/15 flex items-center justify-center text-lg hover:bg-rose-500/80 transition">♥</span>
              <span class="like-count font-semibold">${esc(v.likeCount || 0)}</span>
            </button>
            <button class="comment-btn flex flex-col items-center gap-1" data-id="${esc(v.id)}" data-title="${esc(v.title)}">
              <span class="w-11 h-11 rounded-full bg-black/60 border border-white/15 flex items-center justify-center text-lg hover:bg-cyan-500/80 transition">💬</span>
              <span class="comment-count font-semibold">${esc(v.commentCount || 0)}</span>
            </button>
          </div>
        </div>
      </article>`).join("");

    container.querySelectorAll(".reel-video").forEach((vid) => vid.addEventListener("click", () => (vid.paused ? vid.play().catch(() => {}) : vid.pause())));
    container.querySelectorAll(".mute-btn").forEach((btn) => btn.addEventListener("click", (e) => {
      e.stopPropagation(); muted = !muted;
      container.querySelectorAll(".reel-video").forEach((v) => { v.muted = muted; });
      container.querySelectorAll(".mute-btn").forEach((b) => { b.textContent = muted ? "🔇 Tap to unmute" : "🔊 Sound on"; });
    }));
    container.querySelectorAll(".tag-chip").forEach((chip) => chip.addEventListener("click", () => {
      document.getElementById("searchTag").value = chip.dataset.tag;
      document.getElementById("searchQuery").value = "";
      switchTab("search");
    }));
    container.querySelectorAll(".like-btn").forEach((btn) => btn.addEventListener("click", async () => {
      if (!currentUser) return openAuthModal("login");
      try {
        const { data: res } = await apiFetch(`/api/videos/${btn.dataset.id}/like`, { method: "POST" });
        btn.querySelector(".like-count").textContent = res.likeCount;
      } catch (err) { showToast(err.message, "err"); }
    }));
    container.querySelectorAll(".comment-btn").forEach((btn) => btn.addEventListener("click", () => openComments(btn.dataset.id, btn.dataset.title)));

    const obs = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        const vid = entry.target.querySelector(".reel-video");
        if (!vid) return;
        if (entry.isIntersecting) vid.play().catch(() => {}); else vid.pause();
      });
    }, { root: container, threshold: 0.65 });
    container.querySelectorAll(".reel-card").forEach((el) => obs.observe(el));
  } catch (err) {
    container.innerHTML = `<div class="p-10 text-center text-rose-400">Failed to load feed: ${esc(err.message)}</div>`;
  }
}

async function openComments(videoId, title) {
  activeCommentVideoId = videoId;
  document.getElementById("commentsSubtitle").textContent = title || "";
  document.getElementById("commentsDrawer").classList.remove("hidden");
  await refreshComments();
}

async function refreshComments() {
  const list = document.getElementById("commentsList");
  list.innerHTML = `<p class="text-zinc-500">Loading comments...</p>`;
  try {
    const { data } = await apiFetch(`/api/videos/${activeCommentVideoId}/comments`);
    if (!data.items.length) { list.innerHTML = `<p class="text-zinc-500">No comments yet. Be the first to share feedback!</p>`; return; }
    list.innerHTML = data.items.map((c) => `
      <div class="rounded-xl bg-zinc-950 border border-zinc-800 p-3 space-y-1.5">
        <div class="flex items-center justify-between gap-2"><span class="font-semibold text-xs">${esc(c.displayName)}</span>${renderSentimentPill(c.sentiment)}</div>
        <p class="text-zinc-200">${esc(c.text)}</p>
      </div>`).join("");
  } catch (err) { list.innerHTML = `<p class="text-rose-400">${esc(err.message)}</p>`; }
}
async function runSearch() {
  const params = new URLSearchParams();
  const q = document.getElementById("searchQuery").value.trim();
  const tag = document.getElementById("searchTag").value.trim();
  const sentiment = document.getElementById("searchSentiment").value;
  const sort = document.getElementById("searchSort").value;
  if (q) params.set("q", q);
  if (tag) params.set("tag", tag);
  if (sentiment) params.set("sentiment", sentiment);
  if (sort) params.set("sort", sort);

  const meta = document.getElementById("searchMetaBadge");
  const grid = document.getElementById("searchResults");
  grid.innerHTML = `<p class="text-zinc-500">Searching...</p>`;
  try {
    const { data, headers } = await apiFetch(`/api/search?${params.toString()}`);
    meta.textContent = `${data.count} result(s) • ${data.source} (${headers.get("x-cache") || data.source})`;
    if (!data.items.length) { grid.innerHTML = `<div class="col-span-full rounded-2xl border border-zinc-800 bg-zinc-900/50 p-10 text-center text-zinc-400">No videos matched those filters.</div>`; return; }
    grid.innerHTML = data.items.map((v) => `
      <div class="search-card group rounded-2xl overflow-hidden bg-zinc-900 border border-zinc-800 hover:border-cyan-500/60 transition cursor-pointer" data-video='${esc(JSON.stringify(v))}'>
        <div class="relative aspect-[9/11] bg-black overflow-hidden">
          <img src="${esc(v.thumbnailUrl || "")}" alt="${esc(v.title)}" class="w-full h-full object-cover group-hover:scale-105 transition duration-300" />
          <span class="absolute bottom-2 right-2 text-[11px] px-2 py-0.5 rounded bg-black/75">♥ ${esc(v.likeCount || 0)} • 💬 ${esc(v.commentCount || 0)}</span>
        </div>
        <div class="p-4 space-y-2">
          <div class="flex items-center justify-between gap-2"><span class="text-xs text-zinc-400">@${esc(v.creatorName)}</span>${renderSentimentPill(v.sentiment)}</div>
          <h3 class="font-semibold text-sm line-clamp-2">${esc(v.title)}</h3>
          <div class="flex flex-wrap gap-1">${(v.tags || []).slice(0, 5).map((t) => `<span class="text-[10px] px-2 py-0.5 rounded-full bg-zinc-800 text-cyan-300">#${esc(t)}</span>`).join("")}</div>
        </div>
      </div>`).join("");
    grid.querySelectorAll(".search-card").forEach((card) => card.addEventListener("click", () => openPlayerModal(JSON.parse(card.dataset.video))));
  } catch (err) { grid.innerHTML = `<p class="text-rose-400">${esc(err.message)}</p>`; }
}

function openPlayerModal(v) {
  document.getElementById("modalTitle").textContent = v.title;
  const vid = document.getElementById("modalVideo");
  vid.src = v.videoUrl || ""; vid.poster = v.thumbnailUrl || "";
  document.getElementById("modalMeta").innerHTML = `
    <div class="flex items-center justify-between"><span>@${esc(v.creatorName)}</span>${renderSentimentPill(v.sentiment)}</div>
    <p class="text-zinc-400">${esc(v.description || "")}</p>
    <div class="flex flex-wrap gap-1.5">${(v.tags || []).map((t) => `<span class="px-2 py-0.5 rounded-full bg-cyan-500/20 text-cyan-200">#${esc(t)}</span>`).join("")}</div>`;
  const modal = document.getElementById("playerModal");
  modal.classList.remove("hidden"); modal.classList.add("flex");
  vid.play().catch(() => {});
}

async function loadMyVideos() {
  const list = document.getElementById("myVideosList");
  clearInterval(pollTimer);
  if (!currentUser || !["creator", "admin"].includes(currentUser.role)) { list.innerHTML = ""; return; }
  try {
    const { data } = await apiFetch("/api/videos/mine");
    if (!data.items.length) { list.innerHTML = `<p class="text-zinc-500 text-sm">No uploads yet.</p>`; return; }
    const hasProcessing = data.items.some((v) => v.status === "PROCESSING" || v.status === "UPLOADING");
    list.innerHTML = data.items.map((v) => `
      <div class="rounded-2xl bg-zinc-900 border border-zinc-800 p-4 flex gap-3">
        <div class="w-20 h-28 rounded-xl bg-black overflow-hidden shrink-0 flex items-center justify-center text-xs text-zinc-600">${v.thumbnailUrl ? `<img src="${esc(v.thumbnailUrl)}" class="w-full h-full object-cover" />` : "⏳"}</div>
        <div class="flex-1 min-w-0 space-y-1.5 text-xs">
          <div class="flex items-center justify-between gap-2"><span class="px-2 py-0.5 rounded-full font-semibold status-${esc(v.status)}">${esc(v.status)}</span><button class="delete-btn text-rose-400 hover:text-rose-300" data-id="${esc(v.id)}">Delete</button></div>
          <h3 class="text-sm font-semibold truncate">${esc(v.title)}</h3>
          <div class="flex items-center gap-2 flex-wrap">${renderSentimentPill(v.sentiment)}${v.processingMs ? `<span class="text-zinc-500">Processed in ${(v.processingMs / 1000).toFixed(1)}s</span>` : ""}</div>
          <div class="flex flex-wrap gap-1">${(v.tags || []).slice(0, 6).map((t) => `<span class="px-1.5 py-0.5 rounded bg-zinc-800 text-cyan-300">#${esc(t)}</span>`).join("")}</div>
        </div>
      </div>`).join("");
    list.querySelectorAll(".delete-btn").forEach((btn) => btn.addEventListener("click", async () => {
      try { await apiFetch(`/api/videos/${btn.dataset.id}`, { method: "DELETE" }); showToast("Video deleted.", "ok"); loadMyVideos(); }
      catch (err) { showToast(err.message, "err"); }
    }));
    if (hasProcessing) pollTimer = setInterval(loadMyVideos, 4000);
  } catch (err) { list.innerHTML = `<p class="text-rose-400 text-sm">${esc(err.message)}</p>`; }
}

function uploadBlobWithProgress(url, file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url, true);
    xhr.setRequestHeader("x-ms-blob-type", "BlockBlob");
    xhr.setRequestHeader("Content-Type", file.type || "video/mp4");
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Blob upload failed (${xhr.status})`)));
    xhr.onerror = () => reject(new Error("Network error uploading directly to Azure Blob Storage (check CORS)."));
    xhr.send(file);
  });
}

async function loadAdmin() {
  const stats = document.getElementById("adminStats");
  const fv = document.getElementById("flaggedVideos");
  const fc = document.getElementById("flaggedComments");
  if (!currentUser || currentUser.role !== "admin") { stats.innerHTML = `<div class="col-span-full text-amber-300 text-sm">Admin role required.</div>`; return; }
  try {
    const [{ data: ov }, { data: fl }] = await Promise.all([apiFetch("/api/admin/overview"), apiFetch("/api/admin/flagged")]);
    stats.innerHTML = `
      <div class="rounded-2xl bg-zinc-900 border border-zinc-800 p-4"><p class="text-xs text-zinc-400">Total Videos</p><p class="text-2xl font-bold mt-1">${esc(ov.totalVideos)}</p></div>
      <div class="rounded-2xl bg-zinc-900 border border-zinc-800 p-4"><p class="text-xs text-zinc-400">Flagged Comments</p><p class="text-2xl font-bold mt-1 text-amber-300">${esc(ov.flaggedComments)}</p></div>
      <div class="rounded-2xl bg-zinc-900 border border-zinc-800 p-4"><p class="text-xs text-zinc-400">Registered Users</p><p class="text-2xl font-bold mt-1">${esc(ov.totalUsers)}</p></div>
      <div class="rounded-2xl bg-zinc-900 border border-zinc-800 p-4"><p class="text-xs text-zinc-400">Redis Cache Hit Rate</p><p class="text-2xl font-bold mt-1 text-emerald-400">${esc(ov.cache?.hitRatePercent ?? 0)}%</p></div>`;
    fv.innerHTML = fl.videos.length ? fl.videos.map((v) => `
      <div class="rounded-xl bg-zinc-950 border border-zinc-800 p-3 flex items-center justify-between gap-2">
        <div class="min-w-0"><span class="text-[10px] px-1.5 py-0.5 rounded status-${esc(v.status)}">${esc(v.status)}</span><p class="font-medium truncate mt-1">${esc(v.title)}</p></div>
        ${v.status === "FLAGGED" ? `<div class="flex gap-1.5 shrink-0"><button class="mod-vid px-2.5 py-1 rounded bg-emerald-600 text-xs" data-id="${esc(v.id)}" data-act="approve">Approve</button><button class="mod-vid px-2.5 py-1 rounded bg-rose-600 text-xs" data-id="${esc(v.id)}" data-act="reject">Remove</button></div>` : ""}
      </div>`).join("") : `<p class="text-zinc-500">Queue is clear!</p>`;
    fc.innerHTML = fl.comments.length ? fl.comments.map((c) => `
      <div class="rounded-xl bg-zinc-950 border border-zinc-800 p-3 space-y-2">
        <p class="text-zinc-200">${esc(c.text)}</p>
        <div class="flex items-center justify-between text-xs"><span class="text-zinc-500">${esc(c.displayName)} • severity ${esc(c.aiModeration?.maxSeverity ?? "?")}</span>
        <div class="flex gap-1.5"><button class="mod-com px-2.5 py-1 rounded bg-emerald-600" data-vid="${esc(c.videoId)}" data-cid="${esc(c.id)}" data-act="approve">Approve</button><button class="mod-com px-2.5 py-1 rounded bg-rose-600" data-vid="${esc(c.videoId)}" data-cid="${esc(c.id)}" data-act="reject">Delete</button></div></div>
      </div>`).join("") : `<p class="text-zinc-500">No flagged comments!</p>`;
    fv.querySelectorAll(".mod-vid").forEach((b) => b.addEventListener("click", async () => { await apiFetch(`/api/admin/videos/${b.dataset.id}/moderate`, { method: "PATCH", body: { action: b.dataset.act } }); showToast(`Video ${b.dataset.act}d.`, "ok"); loadAdmin(); }));
    fc.querySelectorAll(".mod-com").forEach((b) => b.addEventListener("click", async () => { await apiFetch(`/api/admin/comments/${b.dataset.vid}/${b.dataset.cid}/moderate`, { method: "PATCH", body: { action: b.dataset.act } }); showToast(`Comment ${b.dataset.act}d.`, "ok"); loadAdmin(); }));
  } catch (err) { stats.innerHTML = `<div class="col-span-full text-rose-400 text-sm">${esc(err.message)}</div>`; }
}

function openAuthModal(mode = "login") {
  authMode = mode;
  document.getElementById("authTitle").textContent = mode === "login" ? "Sign In to PulseReel" : "Create PulseReel Account";
  document.getElementById("authSubmitBtn").textContent = mode === "login" ? "Sign In" : "Create Account";
  document.getElementById("regOnlyFields").classList.toggle("hidden", mode === "login");
  document.getElementById("modeLoginBtn").className = mode === "login" ? "flex-1 py-2 rounded-lg bg-zinc-800 font-medium" : "flex-1 py-2 rounded-lg text-zinc-400 hover:bg-zinc-800/60 font-medium";
  document.getElementById("modeRegisterBtn").className = mode === "register" ? "flex-1 py-2 rounded-lg bg-zinc-800 font-medium" : "flex-1 py-2 rounded-lg text-zinc-400 hover:bg-zinc-800/60 font-medium";
  const m = document.getElementById("authModal"); m.classList.remove("hidden"); m.classList.add("flex");
}
function closeAuthModal() { const m = document.getElementById("authModal"); m.classList.add("hidden"); m.classList.remove("flex"); }

document.querySelectorAll(".nav-tab").forEach((btn) => btn.addEventListener("click", () => switchTab(btn.dataset.tab)));
document.getElementById("brandBtn").addEventListener("click", () => switchTab("feed"));
document.getElementById("authBtn").addEventListener("click", () => {
  if (currentUser) { token = ""; currentUser = null; localStorage.removeItem("pr_token"); localStorage.removeItem("pr_user"); updateAuthUI(); showToast("Signed out.", "info"); switchTab("feed"); }
  else openAuthModal("login");
});
document.getElementById("closeAuthBtn").addEventListener("click", closeAuthModal);
document.getElementById("modeLoginBtn").addEventListener("click", () => openAuthModal("login"));
document.getElementById("modeRegisterBtn").addEventListener("click", () => openAuthModal("register"));
document.getElementById("authForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const body = { email: document.getElementById("authEmail").value.trim(), password: document.getElementById("authPassword").value };
    if (authMode === "register") { body.displayName = document.getElementById("authName").value.trim(); body.role = document.getElementById("authRole").value; }
    const { data } = await apiFetch(authMode === "login" ? "/api/auth/login" : "/api/auth/register", { method: "POST", body });
    token = data.token; currentUser = data.user; localStorage.setItem("pr_token", token); localStorage.setItem("pr_user", JSON.stringify(currentUser));
    updateAuthUI(); closeAuthModal(); showToast(`Welcome, ${currentUser.displayName} (${currentUser.role})!`, "ok");
  } catch (err) { showToast(err.message, "err"); }
});
document.getElementById("searchForm").addEventListener("submit", (e) => { e.preventDefault(); runSearch(); });
document.getElementById("refreshMineBtn").addEventListener("click", loadMyVideos);
document.getElementById("refreshAdminBtn").addEventListener("click", loadAdmin);
document.getElementById("closeCommentsBtn").addEventListener("click", () => document.getElementById("commentsDrawer").classList.add("hidden"));
document.getElementById("commentForm").addEventListener("submit", async (e) => {
  e.preventDefault(); if (!currentUser) return openAuthModal("login");
  const input = document.getElementById("commentInput");
  try {
    const { data } = await apiFetch(`/api/videos/${activeCommentVideoId}/comments`, { method: "POST", body: { text: input.value } });
    input.value = "";
    showToast(data.flagged ? "Comment held for Admin review by Azure AI Content Safety." : `Comment posted (AI sentiment: ${data.sentiment}).`, data.flagged ? "warn" : "ok");
    await refreshComments();
  } catch (err) { showToast(err.message, "err"); }
});
document.getElementById("closePlayerBtn").addEventListener("click", () => {
  const m = document.getElementById("playerModal"), v = document.getElementById("modalVideo");
  v.pause(); v.src = ""; m.classList.add("hidden"); m.classList.remove("flex");
});
document.getElementById("uploadForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const file = document.getElementById("upFile").files[0]; if (!file) return;
  const wrap = document.getElementById("uploadProgressWrap"), bar = document.getElementById("uploadProgressBar"), lbl = document.getElementById("uploadProgressLabel"), pct = document.getElementById("uploadProgressPct"), btn = document.getElementById("uploadSubmitBtn");
  try {
    btn.disabled = true; wrap.classList.remove("hidden"); lbl.textContent = "Step 1/3: Minting short-lived SAS URL..."; pct.textContent = "5%"; bar.style.width = "5%";
    const { data: slot } = await apiFetch("/api/videos/upload-url", { method: "POST", body: { title: document.getElementById("upTitle").value.trim(), description: document.getElementById("upDesc").value.trim(), fileName: file.name, contentType: file.type || "video/mp4" } });
    lbl.textContent = "Step 2/3: Uploading directly to Azure Blob Storage...";
    await uploadBlobWithProgress(slot.uploadUrl, file, (p) => { pct.textContent = `${p}%`; bar.style.width = `${Math.max(8, p)}%`; });
    lbl.textContent = "Step 3/3: Queueing async FFmpeg + Azure AI job (202)...";
    await apiFetch(`/api/videos/${slot.videoId}/complete`, { method: "POST" });
    bar.style.width = "100%"; pct.textContent = "100%"; lbl.textContent = "Queued! Watch status below transition PROCESSING → READY.";
    showToast("Video queued for async FFmpeg & AI processing (202 Accepted)!", "ok");
    document.getElementById("uploadForm").reset(); loadMyVideos();
  } catch (err) { showToast(err.message, "err"); lbl.textContent = `Error: ${err.message}`; }
  finally { btn.disabled = false; }
});

updateAuthUI();
loadFeed();
