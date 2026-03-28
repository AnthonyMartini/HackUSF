/** Keeps “Ad mockup studio” nav links pointed at ?session=… when we have a crawl id (localStorage, all tabs). */
function updateAdStudioNavLinks() {
  const id = localStorage.getItem("lastCrawlSessionId");
  const qs = id ? `?session=${encodeURIComponent(id)}` : "";
  document.querySelectorAll("a[data-ad-studio-link]").forEach((a) => {
    a.href = `/ad-studio.html${qs}`;
  });
}

if (typeof window !== "undefined") {
  window.updateAdStudioNavLinks = updateAdStudioNavLinks;
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", updateAdStudioNavLinks);
  } else {
    updateAdStudioNavLinks();
  }
}
