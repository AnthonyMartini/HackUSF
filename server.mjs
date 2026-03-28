import "dotenv/config";
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { randomUUID } from "crypto";
import { chromium } from "playwright";
import sharp from "sharp";
import { GoogleGenAI } from "@google/genai";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT) || 3847;

const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const NANO_BANANA_PRO_MODEL =
  process.env.NANO_BANANA_PRO_MODEL || "gemini-3-pro-image-preview";

const MAX_PAGES_CAP = 40;
const MAX_DEPTH_CAP = 8;
const NAV_TIMEOUT_MS = 35_000;
const SESSION_TTL_MS = 45 * 60 * 1000;
const MAX_AD_REF_SCREENSHOTS = 5;

const VIEWPORT = {
  width: Math.min(2560, Math.max(800, Number(process.env.SCREEN_WIDTH) || 1920)),
  height: Math.min(1600, Math.max(600, Number(process.env.SCREEN_HEIGHT) || 1080)),
};
const DEVICE_SCALE = Math.min(2, Math.max(1, Number(process.env.SCREENSHOT_DPR) || 1.5));
const DISPLAY_MAX_WIDTH = Math.min(3200, Math.max(1200, Number(process.env.DISPLAY_MAX_WIDTH) || 2400));
const DISPLAY_WEBP_QUALITY = Math.min(100, Math.max(70, Number(process.env.DISPLAY_WEBP_QUALITY) || 90));

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "[::1]",
  "metadata.google.internal",
  "metadata.goog",
]);

/** @type {Map<string, { createdAt: number, startUrl: string, pages: { url: string, geminiBase64: string }[], thumbs: string[] | null }>} */
const crawlSessions = new Map();

function pruneCrawlSessions() {
  const now = Date.now();
  for (const [id, s] of crawlSessions) {
    if (now - s.createdAt > SESSION_TTL_MS) crawlSessions.delete(id);
  }
}

setInterval(pruneCrawlSessions, 5 * 60 * 1000);

function createCrawlSession(startUrl, pages) {
  pruneCrawlSessions();
  const sessionId = randomUUID();
  const shotPages = pages
    .filter((p) => p.geminiBase64)
    .map((p) => ({ url: p.url, geminiBase64: p.geminiBase64 }));
  crawlSessions.set(sessionId, {
    createdAt: Date.now(),
    startUrl,
    pages: shotPages,
    thumbs: null,
    designLanguageSummary: null,
  });
  return sessionId;
}

/** Shared quality bar for all Nano Banana outputs. Category-specific rules are added separately. */
const NANO_CORE_BRIEF = `You are generating a premium marketing visual with Nano Banana Pro–class fidelity: photorealistic or polished brand-appropriate output, crisp legible on-image text where needed, strong hierarchy, professional lighting and color grading.
Respect truth from the website references—do not invent false claims, fake awards, or counterfeit logos. When unsure, stay product- and brand-forward with neutral, truthful copy.`;

/**
 * Output categories: each steers layout, metaphors, and constraints for the image model.
 * Crawl screenshots + synthesized design language supply colors/type/tone; category supplies format.
 */
const OUTPUT_CATEGORIES = [
  {
    id: "social-paid",
    label: "Paid social / display ad",
    directive:
      "### Output category: paid social or display\n" +
      "Single scroll-stopping ad frame (not a collage of raw website screenshots). " +
      "Clear focal—product, lifestyle moment, or bold type. Headline + short supporting line + CTA when it fits the brand. " +
      "Optimize for feeds: readable at small sizes, strong contrast, intentional safe margins.",
  },
  {
    id: "app-store",
    label: "App Store–style screenshots",
    directive:
      "### Output category: mobile app store marketing\n" +
      "Create a polished app-marketing composition: modern generic smartphone frame(s) with thin bezels (no Apple/Google trademarks or exact store UI). " +
      "On-screen app UI should plausibly match the brand’s design language (colors, corner radius, button style from the crawl). " +
      "Add a short hero headline and 1–2 small feature callouts or labels. Soft gradient or studio backdrop. " +
      "One image only—you may show 2–3 devices in a row within the same canvas. No fake ‘#1 app’ claims, ratings, or store badges unless the user brief states real facts.",
  },
  {
    id: "youtube-thumb",
    label: "YouTube thumbnail",
    directive:
      "### Output category: video thumbnail\n" +
      "Design for YouTube-style discovery: 1–4 oversized bold words maximum, extreme readability at tiny size, high contrast, expressive lighting, one clear focal (face, product, or dramatic object). " +
      "Leave safe margins so platform UI won’t crop key text. Do not draw the YouTube logo, play button trademark, or real site chrome.",
  },
  {
    id: "merch-3d",
    label: "Merch & 3D product mockups",
    directive:
      "### Output category: branded merchandise / 3D products\n" +
      "Photorealistic mockups of physical goods in one shot: pick 2–4 from mug, t-shirt (folded or on hanger), cap, tote bag, shipping box, sticker sheet, or bottle. " +
      "Apply the brand’s colors and a tasteful logo/wordmark treatment derived from the website references—believable print embroidery or screen-print look. " +
      "Studio or light lifestyle lighting, accurate shadows and materials. Single cohesive product photograph, not a website screenshot.",
  },
  {
    id: "brand-poster",
    label: "Brand poster / key visual",
    directive:
      "### Output category: poster or key visual\n" +
      "Large-format brand poster suitable for print, events, or landing hero: bold composition, generous type or hero image per brand style, optional tagline, premium editorial finish. " +
      "Should feel campaign-ready and timeless—not a social meme template.",
  },
];

const OUTPUT_CATEGORY_BY_ID = new Map(OUTPUT_CATEGORIES.map((c) => [c.id, c]));

function getOutputCategory(categoryId) {
  return OUTPUT_CATEGORY_BY_ID.get(categoryId) || OUTPUT_CATEGORY_BY_ID.get("social-paid");
}

/** Five distinct creative lanes — each becomes a separate Nano Banana Pro image. */
const AD_CREATIVE_VARIANTS = [
  {
    id: "product-hero",
    label: "Product hero",
    directive:
      "Premium e-commerce hero: one focal product (or clear packshot-style subject), soft studio or subtle gradient backdrop, " +
      "refined shadows, generous negative space, concise headline + short subline + CTA. Feels like a flagship PDP or Apple-style product story.",
  },
  {
    id: "lifestyle",
    label: "Lifestyle",
    directive:
      "Real-world lifestyle scene: natural environment, warm believable lighting, human-scale context that sells the benefit (use generic people if needed, no celebrity likenesses). " +
      "Product integrated into the moment; emotional, authentic, not overly polished stock-photo stiff.",
  },
  {
    id: "promo-bold",
    label: "Bold promo",
    directive:
      "High-impact promotional energy: strong color blocking, big display typography, badge or sticker shapes, clear offer framing. " +
      "Visually loud and scroll-stopping. Do not invent specific discount percentages or prices unless the user brief explicitly states them.",
  },
  {
    id: "editorial",
    label: "Editorial",
    directive:
      "Magazine / editorial layout: sophisticated grid, serif + sans type pairing, pull-quote or column rhythm, refined whitespace. " +
      "Feels like a full-page ad in a design annual—smart, cultured, restrained drama.",
  },
  {
    id: "social-native",
    label: "Social-native",
    directive:
      "Creator / platform-native look: casual framing as if shot on phone or light UGC setup, bold caption-safe area, playful stickers or UI-adjacent shapes (not copying any real app chrome). " +
      "Energetic, thumb-stopping, slightly lo-fi authentic.",
  },
];

const SUITE_REQUEST_GAP_MS = Math.min(5000, Math.max(0, Number(process.env.AD_SUITE_GAP_MS) || 800));

function isPrivateOrBlockedHostname(hostname) {
  const h = hostname.toLowerCase();
  if (BLOCKED_HOSTNAMES.has(h)) return true;
  if (h.endsWith(".localhost")) return true;
  if (h.endsWith(".local")) return true;
  if (h === "169.254.169.254") return true;
  const ipv4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
  }
  return false;
}

function normalizeStartUrl(raw) {
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error("Invalid URL");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error("Only http and https URLs are allowed");
  }
  if (isPrivateOrBlockedHostname(u.hostname)) {
    throw new Error("That host is not allowed");
  }
  u.hash = "";
  return u.href;
}

async function extractSameOriginLinks(page, baseUrl) {
  return page.evaluate((originBase) => {
    const out = new Set();
    const base = new URL(originBase);
    for (const a of document.querySelectorAll('a[href]')) {
      try {
        const u = new URL(a.getAttribute("href"), originBase);
        if (u.origin !== base.origin) continue;
        if (u.protocol !== "http:" && u.protocol !== "https:") continue;
        u.hash = "";
        let s = u.href;
        if (s.endsWith("/") && s.length > u.origin.length + 1) s = s.replace(/\/+$/, "");
        out.add(s);
      } catch {
        /* skip */
      }
    }
    return [...out];
  }, baseUrl);
}

async function buildDisplayImage(pngBuffer) {
  const buf = await sharp(pngBuffer)
    .resize({ width: DISPLAY_MAX_WIDTH, withoutEnlargement: true })
    .webp({ quality: DISPLAY_WEBP_QUALITY, effort: 5 })
    .toBuffer();
  return `data:image/webp;base64,${buf.toString("base64")}`;
}

async function resizeForGemini(pngBuffer) {
  return sharp(pngBuffer)
    .resize({ width: 1280, withoutEnlargement: true })
    .jpeg({ quality: 85, mozjpeg: true, chromaSubsampling: "4:4:4" })
    .toBuffer();
}

/** Scroll the page so lazy-loaded images and infinite sections get a chance to paint. */
async function preparePageForCapture(page) {
  await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const root = document.scrollingElement || document.documentElement;
    const viewH = window.innerHeight || 800;
    const step = Math.max(320, Math.floor(viewH * 0.85));
    const maxSteps = 150;
    let y = 0;
    let steps = 0;
    while (y < root.scrollHeight + viewH && steps < maxSteps) {
      window.scrollTo(0, y);
      await sleep(90);
      y += step;
      steps += 1;
    }
    window.scrollTo(0, 0);
    await sleep(120);
  });

  try {
    await page.waitForLoadState("networkidle", { timeout: 12_000 });
  } catch {
    /* heavy SPAs may never go idle */
  }

  try {
    await page.evaluate(() => document.fonts?.ready);
  } catch {
    /* ignore */
  }

  await new Promise((r) => setTimeout(r, 450));
}

async function crawlAndShoot(startUrl, maxPages, maxDepth) {
  /** @type {{ url: string, depth: number }[]} */
  const queue = [{ url: startUrl, depth: 0 }];
  const seen = new Set();
  const results = [];

  const browser = await chromium.launch({
    headless: true,
  });

  try {
    const context = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: DEVICE_SCALE,
      colorScheme: "light",
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    });

    while (queue.length > 0 && results.length < maxPages) {
      const { url, depth } = queue.shift();
      if (seen.has(url)) continue;
      seen.add(url);

      const page = await context.newPage();
      try {
        const res = await page.goto(url, {
          waitUntil: "load",
          timeout: NAV_TIMEOUT_MS,
        });
        const status = res?.status() ?? 0;
        if (status >= 400) {
          results.push({
            url,
            error: `HTTP ${status}`,
            imageDataUrl: null,
          });
          continue;
        }

        await preparePageForCapture(page);

        const buf = await page.screenshot({
          fullPage: true,
          type: "png",
          animations: "disabled",
        });

        const [displayDataUrl, jpegBuf] = await Promise.all([
          buildDisplayImage(buf),
          resizeForGemini(buf),
        ]);
        const geminiB64 = jpegBuf.toString("base64");
        results.push({
          url,
          imageDataUrl: displayDataUrl,
          geminiBase64: geminiB64,
        });

        if (depth < maxDepth && results.length < maxPages) {
          const links = await extractSameOriginLinks(page, url);
          for (const link of links) {
            if (!seen.has(link) && !queue.some((q) => q.url === link)) {
              queue.push({ url: link, depth: depth + 1 });
            }
          }
        }
      } catch (err) {
        results.push({
          url,
          error: err.message || "Navigation failed",
          imageDataUrl: null,
        });
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }

  return {
    pages: results,
    truncated: queue.length > 0 && results.length >= maxPages,
  };
}

async function runGeminiAnalysis(pages) {
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!key) {
    return { analysis: null, geminiError: "No GEMINI_API_KEY set" };
  }

  const ok = pages.filter((p) => p.geminiBase64);
  if (ok.length === 0) {
    return { analysis: null, geminiError: "No screenshots to analyze" };
  }

  const ai = new GoogleGenAI({ apiKey: key });

  const intro =
    "You are reviewing full-page screenshots captured while crawling a single website. " +
    "Each image is labeled by URL in the text before it.\n\n" +
    "Give a concise report with these sections:\n" +
    "1) Overall: what the site seems to be for and tone.\n" +
    "2) Per URL: 2–4 bullets on layout, key content, and CTA/navigation visible.\n" +
    "3) Consistency: branding and navigation patterns across pages.\n" +
    "4) Quick wins: obvious UX or content issues visible from the shots.\n\n" +
    "Screenshots follow.\n";

  const parts = [intro];
  for (const p of ok) {
    parts.push(`Page URL: ${p.url}\n`);
    parts.push({
      inlineData: { mimeType: "image/jpeg", data: p.geminiBase64 },
    });
  }

  try {
    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: parts,
    });
    const text = response.text?.trim() || "";
    return { analysis: text || null, geminiError: null };
  } catch (e) {
    return {
      analysis: null,
      geminiError: e.message || String(e),
    };
  }
}

function extractGeneratedImage(response) {
  const parts = response.candidates?.[0]?.content?.parts ?? [];
  for (const part of parts) {
    const id = part.inlineData;
    if (!id?.mimeType?.startsWith("image/") || id.data == null) continue;
    let b64 = id.data;
    if (typeof b64 !== "string") {
      if (b64 instanceof Uint8Array || Buffer.isBuffer(b64)) {
        b64 = Buffer.from(b64).toString("base64");
      } else {
        continue;
      }
    }
    return { mimeType: id.mimeType, data: b64 };
  }
  return null;
}

const ALLOWED_ASPECT = new Set(["1:1", "9:16", "16:9", "3:4", "4:3", "3:2"]);
const ALLOWED_INSPIRATION_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

const ALLOWED_OUTPUT_CATEGORY_IDS = new Set(OUTPUT_CATEGORIES.map((c) => c.id));

/**
 * Step 1 (Gemini text): distill crawl screenshots into a reusable design-language brief.
 * Cached on the session so repeat generations in the studio reuse it.
 */
async function ensureDesignLanguageSummary(session, uniqueIdx, apiKey) {
  if (session.designLanguageSummary != null) {
    return session.designLanguageSummary;
  }
  if (!apiKey) {
    session.designLanguageSummary = "";
    return "";
  }
  const ai = new GoogleGenAI({ apiKey });
  const parts = [
    "You are a senior brand designer. From these full-page website screenshots, write a concise DESIGN LANGUAGE BRIEF for an image-generation model (max ~240 words).\n\n",
    "Use bullet sections:\n",
    "- Colors: dominant, accents, neutrals, gradients\n",
    "- Typography: sans vs serif mood, weight, casing, headline vs body\n",
    "- Layout & UI: radius, shadows, spacing density, grid vs organic\n",
    "- Imagery: photo vs illustration, mood, lighting\n",
    "- Voice/tone: short adjective list\n",
    "Ground every point in what you see. Bullets only, no preamble.\n\n",
  ];
  for (const i of uniqueIdx) {
    const p = session.pages[i];
    if (!p) continue;
    parts.push(`Page: ${p.url}\n`);
    parts.push({ inlineData: { mimeType: "image/jpeg", data: p.geminiBase64 } });
  }
  try {
    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: parts,
    });
    session.designLanguageSummary = response.text?.trim() || "";
  } catch {
    session.designLanguageSummary = "";
  }
  return session.designLanguageSummary;
}

async function runAdMockup({
  session,
  indices,
  inspirationMime,
  inspirationB64,
  aspectRatio,
  extraPrompt,
  variantDirective,
  categoryId,
}) {
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!key) {
    throw new Error("No GEMINI_API_KEY set");
  }

  const uniqueIdx = [...new Set(indices)]
    .filter((i) => Number.isInteger(i) && i >= 0 && i < session.pages.length)
    .slice(0, MAX_AD_REF_SCREENSHOTS);

  if (uniqueIdx.length === 0) {
    throw new Error("Select at least one screenshot from the crawl");
  }

  const category = getOutputCategory(categoryId);
  const designLang = await ensureDesignLanguageSummary(session, uniqueIdx, key);

  const ai = new GoogleGenAI({ apiKey: key });

  const parts = [
    `${NANO_CORE_BRIEF}\n\n`,
    `${category.directive}\n\n`,
    `Website crawl started at: ${session.startUrl}\n`,
    "Use the following full-page website captures as brand/context references (do not paste them as a flat collage into the final deliverable).\n\n",
  ];

  for (const i of uniqueIdx) {
    const p = session.pages[i];
    parts.push(`Reference page ${i + 1} (${p.url}):\n`);
    parts.push({
      inlineData: { mimeType: "image/jpeg", data: p.geminiBase64 },
    });
  }

  parts.push(
    "\n### Synthesized brand design language (from crawl — match colors, type personality, spacing feel, and tone)\n"
  );
  parts.push(
    designLang.trim() ||
      "(Brief unavailable—infer palette, typography, and tone strictly from the reference images above.)"
  );

  if (inspirationB64) {
    parts.push(
      "\nInspiration image: match its energy, composition style, color grading, and typography attitude where appropriate. " +
        "Do not copy third-party logos or trademarked characters from the inspiration image unless they also appear clearly in the website references.\n\n"
    );
    parts.push({
      inlineData: { mimeType: inspirationMime || "image/jpeg", data: inspirationB64 },
    });
  } else {
    parts.push(
      "\nNo separate inspiration image was provided. Derive art direction, composition, and typography style from the website screenshots and the user's text brief only. " +
        "Still produce a distinctive, campaign-ready mockup.\n"
    );
  }

  parts.push(
    "\n\nCreative direction from the user (highest priority for messaging and offer):\n" +
      (extraPrompt?.trim() || "(none — infer a strong single-minded benefit from the site screenshots.)")
  );

  if (variantDirective?.trim()) {
    parts.push(
      "\n\n--- Creative type for THIS image (follow closely; still obey brand truth from screenshots) ---\n" +
        variantDirective.trim()
    );
  }

  parts.push(
    "\n\nOutput: exactly ONE image. Merge the design language above with the output category rules. " +
      "Aspect ratio must match the requested canvas. Text on image must stay legible and on-brand."
  );

  const response = await ai.models.generateContent({
    model: NANO_BANANA_PRO_MODEL,
    contents: parts,
    config: {
      imageConfig: {
        aspectRatio,
        imageSize: "2K",
      },
    },
  });

  const img = extractGeneratedImage(response);
  const note = response.text?.trim() || "";
  if (!img) {
    const errDetail = note || "Model returned no image (try a shorter brief or fewer screenshots).";
    throw new Error(errDetail);
  }

  return {
    imageDataUrl: `data:${img.mimeType};base64,${img.data}`,
    mimeType: img.mimeType,
    modelNote: note || null,
    categoryId: category.id,
    categoryLabel: category.label,
  };
}

async function runAdMockupSuite(baseArgs) {
  const results = [];
  for (let i = 0; i < AD_CREATIVE_VARIANTS.length; i++) {
    const v = AD_CREATIVE_VARIANTS[i];
    try {
      const out = await runAdMockup({
        ...baseArgs,
        variantDirective: `${v.label} — ${v.directive}`,
      });
      results.push({
        id: v.id,
        label: v.label,
        imageDataUrl: out.imageDataUrl,
        mimeType: out.mimeType,
        modelNote: out.modelNote,
        categoryId: out.categoryId,
        categoryLabel: out.categoryLabel,
      });
    } catch (e) {
      results.push({
        id: v.id,
        label: v.label,
        error: e.message || String(e),
      });
    }
    if (i < AD_CREATIVE_VARIANTS.length - 1 && SUITE_REQUEST_GAP_MS > 0) {
      await new Promise((r) => setTimeout(r, SUITE_REQUEST_GAP_MS));
    }
  }
  return { suite: true, results };
}

app.use(express.json({ limit: "50mb" }));

app.get("/api/ad-variants", (_req, res) => {
  res.json({
    variants: AD_CREATIVE_VARIANTS.map(({ id, label, directive }) => ({
      id,
      label,
      summary: directive.slice(0, 160) + (directive.length > 160 ? "…" : ""),
    })),
  });
});

app.get("/api/ad-categories", (_req, res) => {
  res.json({
    categories: OUTPUT_CATEGORIES.map(({ id, label, directive }) => ({
      id,
      label,
      summary: directive.replace(/^###[^\n]+\n/, "").slice(0, 200).trim() + "…",
    })),
    pipelineNote:
      "Each generation runs Gemini on your selected screenshots to extract a design-language brief, then Nano Banana Pro uses that brief + category rules + your text.",
  });
});

app.get("/api/crawl-session/:id", async (req, res) => {
  try {
    pruneCrawlSessions();
    const session = crawlSessions.get(req.params.id);
    if (!session) {
      return res.status(404).json({ error: "Session not found or expired. Run a new crawl." });
    }
    if (session.pages.length === 0) {
      crawlSessions.delete(req.params.id);
      return res.status(404).json({ error: "Session had no screenshots" });
    }
    if (!session.thumbs) {
      session.thumbs = await Promise.all(
        session.pages.map(async (p) => {
          const buf = Buffer.from(p.geminiBase64, "base64");
          const thumb = await sharp(buf)
            .resize({ width: 720, withoutEnlargement: true })
            .jpeg({ quality: 72 })
            .toBuffer();
          return `data:image/jpeg;base64,${thumb.toString("base64")}`;
        })
      );
    }
    const ttlLeft = SESSION_TTL_MS - (Date.now() - session.createdAt);
    res.json({
      sessionId: req.params.id,
      startUrl: session.startUrl,
      pages: session.pages.map((p, i) => ({
        index: i,
        url: p.url,
        thumbDataUrl: session.thumbs[i],
      })),
      expiresInMinutes: Math.max(0, Math.round(ttlLeft / 60000)),
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message || "Server error" });
  }
});

app.post("/api/ad-mockup", async (req, res) => {
  try {
    pruneCrawlSessions();
    const sessionId = req.body?.sessionId;
    if (!sessionId || typeof sessionId !== "string") {
      return res.status(400).json({ error: "Missing sessionId" });
    }
    const session = crawlSessions.get(sessionId);
    if (!session) {
      return res.status(404).json({ error: "Session not found or expired" });
    }

    let indices = req.body?.screenshotIndices;
    if (!Array.isArray(indices) || indices.length === 0) {
      indices = [0, 1, 2].filter((i) => i < session.pages.length);
    }
    indices = indices.map((n) => Number(n));

    const insp = req.body?.inspiration;
    let inspirationMime = null;
    let inspirationB64 = null;
    if (insp?.data && typeof insp.data === "string") {
      inspirationMime = typeof insp.mimeType === "string" ? insp.mimeType.toLowerCase() : "image/jpeg";
      if (!ALLOWED_INSPIRATION_MIME.has(inspirationMime)) {
        return res.status(400).json({
          error: "Inspiration must be image/jpeg, image/png, image/webp, or image/gif",
        });
      }
      inspirationB64 = insp.data.replace(/^data:image\/\w+;base64,/, "");
    }

    let aspectRatio = typeof req.body?.aspectRatio === "string" ? req.body.aspectRatio : "9:16";
    if (!ALLOWED_ASPECT.has(aspectRatio)) {
      aspectRatio = "9:16";
    }

    const extraPrompt =
      typeof req.body?.extraPrompt === "string" ? req.body.extraPrompt : "";

    let categoryId =
      typeof req.body?.categoryId === "string" ? req.body.categoryId.trim() : "social-paid";
    if (!ALLOWED_OUTPUT_CATEGORY_IDS.has(categoryId)) {
      categoryId = "social-paid";
    }

    const baseArgs = {
      session,
      indices,
      inspirationMime,
      inspirationB64,
      aspectRatio,
      extraPrompt,
      categoryId,
    };

    const suite = req.body?.suite === true || req.body?.suite === "true";
    const out = suite
      ? await runAdMockupSuite(baseArgs)
      : await runAdMockup({ ...baseArgs, variantDirective: null });

    res.json({
      ...out,
      designLanguageSummary: session.designLanguageSummary || null,
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message || "Ad mockup failed" });
  }
});

app.post("/api/crawl", async (req, res) => {
  try {
    const raw = req.body?.url;
    if (!raw || typeof raw !== "string") {
      return res.status(400).json({ error: "Missing url" });
    }

    let startUrl;
    try {
      startUrl = normalizeStartUrl(raw);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }

    let maxPages = Number(req.body?.maxPages) || 12;
    let maxDepth = Number(req.body?.maxDepth);
    if (Number.isNaN(maxDepth)) maxDepth = 3;
    maxPages = Math.min(Math.max(1, maxPages), MAX_PAGES_CAP);
    maxDepth = Math.min(Math.max(0, maxDepth), MAX_DEPTH_CAP);

    const { pages, truncated } = await crawlAndShoot(startUrl, maxPages, maxDepth);

    const { analysis, geminiError } = await runGeminiAnalysis(pages);

    const shotCount = pages.filter((p) => p.geminiBase64).length;
    const sessionId = shotCount > 0 ? createCrawlSession(startUrl, pages) : null;

    const clientPages = pages.map(({ url, imageDataUrl, error }) => ({
      url,
      imageDataUrl: imageDataUrl || null,
      error: error || null,
    }));

    res.json({
      sessionId,
      pages: clientPages,
      truncated,
      analysis,
      geminiError,
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message || "Server error" });
  }
});

app.use(express.static(path.join(__dirname, "public")));

app.listen(PORT, () => {
  console.log(`http://localhost:${PORT}`);
});
