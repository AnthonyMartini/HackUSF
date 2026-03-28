const form = document.getElementById("form");
const statusEl = document.getElementById("status");
const reportSection = document.getElementById("report-section");
const reportEl = document.getElementById("report");
const shotsSection = document.getElementById("shots-section");
const shotsEl = document.getElementById("shots");
const submitBtn = document.getElementById("submit");
const adBanner = document.getElementById("ad-banner");
const adBannerLink = document.getElementById("ad-banner-link");
const adSessionIdEl = document.getElementById("ad-session-id");

function setStatus(kind, message) {
  statusEl.classList.remove("hidden", "loading", "error");
  statusEl.classList.add(kind === "error" ? "error" : "loading");
  statusEl.textContent = message;
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const url = document.getElementById("url").value.trim();
  const maxPages = Number(document.getElementById("maxPages").value) || 12;
  const maxDepth = Number(document.getElementById("maxDepth").value) ?? 3;

  reportSection.classList.add("hidden");
  shotsSection.classList.add("hidden");
  adBanner.classList.add("hidden");
  if (adSessionIdEl) {
    adSessionIdEl.classList.add("hidden");
    adSessionIdEl.textContent = "";
  }
  reportEl.textContent = "";
  shotsEl.innerHTML = "";

  submitBtn.disabled = true;
  setStatus("loading", "Crawling and capturing screenshots (this can take a minute)…");

  try {
    const res = await fetch("/api/crawl", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, maxPages, maxDepth }),
    });
    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      throw new Error(data.error || res.statusText || "Request failed");
    }

    statusEl.classList.remove("loading");
    statusEl.textContent = `Captured ${data.pages?.length ?? 0} page(s).`;
    if (data.truncated) {
      statusEl.textContent += ` Hit the page limit; there may be more URLs on the site.`;
    }

    if (data.geminiError) {
      statusEl.textContent += ` Gemini: ${data.geminiError}`;
    }

    if (data.sessionId) {
      localStorage.setItem("lastCrawlSessionId", data.sessionId);
      adBanner.classList.remove("hidden");
      adBannerLink.href = `/ad-studio.html?session=${encodeURIComponent(data.sessionId)}`;
      if (adSessionIdEl) {
        adSessionIdEl.classList.remove("hidden");
        adSessionIdEl.textContent = `Session id: ${data.sessionId} (copy this if Ad studio can’t load — server must stay running.)`;
      }
      window.updateAdStudioNavLinks?.();
    } else {
      if (adSessionIdEl) {
        adSessionIdEl.classList.add("hidden");
        adSessionIdEl.textContent = "";
      }
      const okShots = (data.pages || []).filter((p) => p.imageDataUrl).length;
      if (okShots === 0) {
        statusEl.textContent +=
          " No Ad studio session — need at least one page with a successful screenshot.";
      }
    }

    if (data.analysis) {
      reportEl.textContent = data.analysis;
      reportSection.classList.remove("hidden");
    }

    if (Array.isArray(data.pages) && data.pages.length) {
      for (const p of data.pages) {
        const card = document.createElement("article");
        card.className = "shot";
        const cap = document.createElement("header");
        cap.textContent = p.error ? `${p.url} — ${p.error}` : p.url;
        card.appendChild(cap);
        if (p.imageDataUrl) {
          const img = document.createElement("img");
          img.src = p.imageDataUrl;
          img.alt = `Screenshot of ${p.url}`;
          card.appendChild(img);
        } else if (p.error) {
          const err = document.createElement("div");
          err.className = "shot-error";
          err.textContent = p.error;
          card.appendChild(err);
        }
        shotsEl.appendChild(card);
      }
      shotsSection.classList.remove("hidden");
    }
  } catch (err) {
    setStatus("error", err.message || String(err));
  } finally {
    submitBtn.disabled = false;
  }
});
