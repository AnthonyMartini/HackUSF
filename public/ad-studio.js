const params = new URLSearchParams(window.location.search);
const loadErr = document.getElementById("load-err");
const noSession = document.getElementById("no-session");
const sessionMeta = document.getElementById("session-meta");
const metaUrl = document.getElementById("meta-url");
const metaTtl = document.getElementById("meta-ttl");
const form = document.getElementById("form");
const picksEl = document.getElementById("picks");
const inspirationInput = document.getElementById("inspiration");
const aspectEl = document.getElementById("aspect");
const categoryEl = document.getElementById("category");
const briefEl = document.getElementById("brief");
const designBriefDetails = document.getElementById("design-brief-details");
const designBriefBody = document.getElementById("design-brief-body");
const submitBtn = document.getElementById("submit");
const suiteBtn = document.getElementById("submit-suite");
const genStatus = document.getElementById("gen-status");
const outSingle = document.getElementById("out-single");
const outSuite = document.getElementById("out-suite");
const suiteGrid = document.getElementById("suite-grid");
const outImg = document.getElementById("out-img");
const outNote = document.getElementById("out-note");
const sessionPaste = document.getElementById("session-paste");
const sessionLoadBtn = document.getElementById("session-load-btn");

let activeSessionId = null;
/** @type {Map<number, { url: string, thumbDataUrl: string }>} */
let pagesByIndex = new Map();

function showLoadError(msg) {
  loadErr.textContent = msg;
  loadErr.classList.remove("hidden");
}

function clearLoadError() {
  loadErr.classList.add("hidden");
  loadErr.textContent = "";
}

function fileToInspiration(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result);
      const comma = s.indexOf(",");
      const raw = comma >= 0 ? s.slice(comma + 1) : s;
      const mime = file.type || "image/jpeg";
      resolve({ mimeType: mime, data: raw });
    };
    r.onerror = () => reject(new Error("Could not read file"));
    r.readAsDataURL(file);
  });
}

const selectedShotsHint = document.getElementById("selected-shots-hint");
const selectedShotsGrid = document.getElementById("selected-shots-grid");
const shotLightbox = document.getElementById("shot-lightbox");
const shotLightboxImg = document.getElementById("shot-lightbox-img");
const shotLightboxUrl = document.getElementById("shot-lightbox-url");
const shotLightboxClose = document.getElementById("shot-lightbox-close");
const shotLightboxBackdrop = shotLightbox?.querySelector(".shot-lightbox-backdrop");

function openShotLightbox(url, thumbDataUrl) {
  if (!shotLightbox || !shotLightboxImg || !shotLightboxUrl) return;
  shotLightboxImg.src = thumbDataUrl;
  shotLightboxImg.alt = url;
  shotLightboxUrl.textContent = url;
  shotLightbox.classList.remove("hidden");
  document.body.style.overflow = "hidden";
  shotLightboxClose?.focus();
}

function closeShotLightbox() {
  if (!shotLightbox) return;
  shotLightbox.classList.add("hidden");
  shotLightboxImg.src = "";
  document.body.style.overflow = "";
}

function refreshSelectedGrid() {
  if (!selectedShotsGrid) return;

  const checked = picksEl.querySelectorAll(".pick-item input[type=checkbox]:checked");
  selectedShotsGrid.innerHTML = "";

  if (checked.length === 0) {
    selectedShotsGrid.removeAttribute("data-cols");
    const empty = document.createElement("div");
    empty.className = "selected-shots-empty";
    empty.textContent = "No screenshots selected — check boxes above to see them here.";
    selectedShotsGrid.appendChild(empty);
    if (selectedShotsHint) selectedShotsHint.textContent = "";
    return;
  }

  const nTiles = checked.length;
  const colCount = nTiles > 5 ? 5 : nTiles;
  selectedShotsGrid.setAttribute("data-cols", String(colCount));

  let order = 0;
  checked.forEach((input) => {
    const idx = Number(input.value);
    const page = pagesByIndex.get(idx);
    if (!page) return;
    order += 1;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "selected-shot-tile";
    const badge = document.createElement("span");
    badge.className = "selected-shot-order";
    badge.textContent = String(order);
    const img = document.createElement("img");
    img.src = page.thumbDataUrl;
    img.alt = "";
    const cap = document.createElement("span");
    cap.className = "selected-shot-label";
    cap.textContent = page.url;
    btn.append(badge, img, cap);
    btn.addEventListener("click", () => openShotLightbox(page.url, page.thumbDataUrl));
    selectedShotsGrid.appendChild(btn);
  });

  if (selectedShotsHint) {
    const n = checked.length;
    if (n > 5) {
      selectedShotsHint.textContent = `${n} selected — only the first 5 in list order are sent to Nano Banana Pro.`;
    } else {
      selectedShotsHint.textContent = `${n} selected · shown in API order (1–${n}).`;
    }
  }
}

function renderPicks(pages) {
  picksEl.innerHTML = "";
  pagesByIndex = new Map(pages.map((p) => [p.index, { url: p.url, thumbDataUrl: p.thumbDataUrl }]));
  const defaultN = Math.min(3, pages.length);
  pages.forEach((p, i) => {
    const label = document.createElement("label");
    label.className = "pick-item";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.name = "page";
    cb.value = String(p.index);
    cb.checked = i < defaultN;
    cb.addEventListener("change", refreshSelectedGrid);
    const img = document.createElement("img");
    img.src = p.thumbDataUrl;
    img.alt = "";
    const meta = document.createElement("div");
    meta.className = "pick-meta";
    meta.textContent = p.url;
    label.append(cb, img, meta);
    picksEl.appendChild(label);
  });
  refreshSelectedGrid();
}

function selectedIndices() {
  const boxes = picksEl.querySelectorAll('input[type="checkbox"]:checked');
  return [...boxes].map((b) => Number(b.value));
}

async function loadSession(sessionId) {
  clearLoadError();
  activeSessionId = null;
  form.classList.add("hidden");
  sessionMeta.classList.add("hidden");
  noSession.classList.remove("hidden");

  const res = await fetch(`/api/crawl-session/${encodeURIComponent(sessionId)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    let msg = data.error || "Could not load session";
    if (res.status === 404) {
      msg +=
        " Did you restart npm start? Crawl data only lives in memory until the server stops.";
    }
    showLoadError(msg);
    return;
  }

  activeSessionId = sessionId;
  localStorage.setItem("lastCrawlSessionId", sessionId);
  window.updateAdStudioNavLinks?.();
  noSession.classList.add("hidden");
  sessionMeta.classList.remove("hidden");
  metaUrl.textContent = data.startUrl;
  metaTtl.textContent = String(data.expiresInMinutes ?? "—");
  renderPicks(data.pages);
  form.classList.remove("hidden");
}

async function init() {
  let sid =
    params.get("session") || localStorage.getItem("lastCrawlSessionId") || "";
  sid = sid.trim();
  if (!sid) {
    sessionPaste.placeholder = "paste session UUID (shown after a successful crawl)";
  } else {
    sessionPaste.value = sid;
  }
  if (sid) {
    await loadSession(sid);
    if (activeSessionId) {
      sessionPaste.value = activeSessionId;
    }
  }
}

sessionLoadBtn.addEventListener("click", async () => {
  const sid = sessionPaste.value.trim();
  if (!sid) {
    showLoadError("Paste a session ID");
    return;
  }
  await loadSession(sid);
  if (activeSessionId) {
    const u = new URL(window.location.href);
    u.searchParams.set("session", activeSessionId);
    window.history.replaceState({}, "", u);
  }
});

async function runGeneration(suite) {
  if (!activeSessionId) {
    showLoadError("Load a crawl session first");
    return;
  }
  const file = inspirationInput.files?.[0];

  const indices = selectedIndices();
  if (indices.length === 0) {
    showLoadError("Select at least one screenshot");
    return;
  }

  outSingle.classList.add("hidden");
  outSuite.classList.add("hidden");
  suiteGrid.innerHTML = "";
  if (designBriefDetails) {
    designBriefDetails.classList.add("hidden");
    designBriefDetails.open = false;
  }
  if (designBriefBody) designBriefBody.textContent = "";
  genStatus.classList.remove("hidden", "error");
  genStatus.classList.add("loading");
  genStatus.textContent = suite
    ? "Generating 5 creative types with Nano Banana Pro (several minutes)…"
    : "Generating with Nano Banana Pro (can take 30–90s)…";
  submitBtn.disabled = true;
  if (suiteBtn) suiteBtn.disabled = true;

  try {
    const payload = {
      sessionId: activeSessionId,
      screenshotIndices: indices.slice(0, 5),
      aspectRatio: aspectEl.value,
      categoryId: categoryEl?.value || "social-paid",
      extraPrompt: briefEl.value,
      suite,
    };
    if (file) {
      payload.inspiration = await fileToInspiration(file);
    }
    const res = await fetch("/api/ad-mockup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || res.statusText);
    }

    if (data.designLanguageSummary && designBriefBody && designBriefDetails) {
      designBriefBody.textContent = data.designLanguageSummary;
      designBriefDetails.classList.remove("hidden");
    }

    if (suite && data.suite && Array.isArray(data.results)) {
      for (const item of data.results) {
        const card = document.createElement("article");
        card.className = "suite-card";
        const h = document.createElement("h3");
        h.textContent = item.label || item.id;
        card.appendChild(h);
        if (item.error) {
          const err = document.createElement("div");
          err.className = "suite-err";
          err.textContent = item.error;
          card.appendChild(err);
        } else if (item.imageDataUrl) {
          const img = document.createElement("img");
          img.src = item.imageDataUrl;
          img.alt = item.label || "Ad mockup";
          card.appendChild(img);
          if (item.modelNote) {
            const note = document.createElement("div");
            note.className = "suite-note";
            note.textContent = item.modelNote;
            card.appendChild(note);
          }
        }
        suiteGrid.appendChild(card);
      }
      outSuite.classList.remove("hidden");
    } else if (data.imageDataUrl) {
      outImg.src = data.imageDataUrl;
      if (data.modelNote) {
        outNote.textContent = data.modelNote;
        outNote.classList.remove("hidden");
      } else {
        outNote.classList.add("hidden");
      }
      outSingle.classList.remove("hidden");
    } else {
      throw new Error("Unexpected response from server");
    }

    genStatus.classList.add("hidden");
    genStatus.classList.remove("loading");
  } catch (err) {
    genStatus.classList.remove("hidden", "loading");
    genStatus.classList.add("error");
    genStatus.textContent = err.message || String(err);
  } finally {
    submitBtn.disabled = false;
    if (suiteBtn) suiteBtn.disabled = false;
  }
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  await runGeneration(false);
});

suiteBtn?.addEventListener("click", () => {
  runGeneration(true);
});

shotLightboxClose?.addEventListener("click", closeShotLightbox);
shotLightboxBackdrop?.addEventListener("click", closeShotLightbox);

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && shotLightbox && !shotLightbox.classList.contains("hidden")) {
    closeShotLightbox();
  }
});

init();
