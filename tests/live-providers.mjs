import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const BASE_URL = "http://127.0.0.1:4173/nishuplayer/";
const ARTIFACT_DIR = process.env.PW_ARTIFACT_DIR
  || "/home/codespace/.gemini/antigravity-cli/brain/d9959dcb-65c7-4402-94b6-fb2f4cd2d3b0/scratch/playwright-artifacts";

fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

async function waitForServer(url, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const resp = await fetch(url);
      if (resp.ok) return;
    } catch {
      // Wait for Vite preview.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Preview server did not start within ${timeoutMs}ms`);
}

async function run() {
  const preview = spawn("npx", ["vite", "preview", "--host", "127.0.0.1", "--port", "4173", "--strictPort"], {
    cwd: process.cwd(),
    stdio: "ignore",
    detached: true,
  });

  const networkLog = [];
  const pageErrors = [];
  const providerSummary = {
    audius: { searchCount: 0, streamStatus: null, played: false },
    itunes: { searchCount: 0, played: false },
    archive: { searchCount: 0, blocked401Count: 0, played: false },
    radio: { stationCount: 0 },
    jamendo: { status: "unknown", reason: "" },
    languages: {},
  };

  try {
    await waitForServer(BASE_URL);
    const browser = await chromium.launch({
      headless: true,
      args: ["--autoplay-policy=no-user-gesture-required"],
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("response", async (resp) => {
      const url = resp.url();
      let host = "";
      try {
        host = new URL(url).hostname;
      } catch {
        return;
      }
      if (host === "127.0.0.1") return;
      const entry = { host, status: resp.status(), ct: resp.headers()["content-type"] || "" };
      networkLog.push(entry);
      if (host.includes("jamendo.com") && entry.status === 200 && url.includes("/tracks")) {
        try {
          const json = await resp.json();
          providerSummary.jamendo = {
            status: json?.headers?.status === "success" ? "ok" : (json?.headers?.code === 11 ? "suspended" : "error"),
            reason: json?.headers?.error_message || "",
          };
        } catch {
          // Ignore JSON parse error.
        }
      }
      if (host.includes("archive.org") && entry.status === 401) {
        providerSummary.archive.blocked401Count += 1;
      }
      if (host.includes("r2.cloudflarestorage.com") || host.includes("audius")) {
        if (url.includes("/stream")) providerSummary.audius.streamStatus = entry.status;
      }
    });

    await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".quick-pick-title", { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(1000);

    const homeTopPicks = await page.evaluate(() => {
      const quickPickTitles = Array.from(document.querySelectorAll(".quick-pick-title")).map((e) => e.textContent?.trim()).filter(Boolean);
      const latestSection = Array.from(document.querySelectorAll(".shelf-section")).find((s) => s.querySelector("h2")?.textContent?.includes("Latest Releases"));
      const latestTitles = Array.from((latestSection || document).querySelectorAll(".track-tile-title")).slice(0, 10).map((e) => e.textContent?.trim()).filter(Boolean);
      const discoveryTitles = Array.from(document.querySelectorAll('[aria-label="New Music Today tracks"] .track-tile-title')).slice(0, 10).map((e) => e.textContent?.trim()).filter(Boolean);
      const smartMixSummary = Array.from(document.querySelectorAll(".smart-mix-card")).map((card) => ({
        title: card.querySelector("h3")?.textContent?.trim() || "",
        count: card.querySelector(".smart-mix-count")?.textContent?.trim() || "",
      }));
      return { quickPickTitles: quickPickTitles.slice(0, 6), latestTitles, discoveryTitles, smartMixSummary };
    });
    providerSummary.homeTopPicks = homeTopPicks;

    // Check Live Radio stations section too
    await page.click('button:has-text("Live Radio")').catch(() => {});
    await page.waitForTimeout(2500);
    const radioCardCount = await page.locator(".radio-card, .station-card, .live-radio-btn").count();
    providerSummary.radio.stationCount = radioCardCount;

    // Test 6 languages against REAL provider APIs via search input
    const languages = ["telugu", "tamil", "hindi", "kannada", "malayalam", "english"];
    for (const lang of languages) {
      await page.fill(".search-input", lang);
      await page.waitForSelector(".song-card", { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(2500);
      const cards = await page.$$eval(".song-card", (els) => els.map((el) => ({
        title: el.querySelector(".song-title-card")?.textContent?.trim() || "",
        badge: el.querySelector(".song-source-badge")?.textContent?.trim() || "",
      })));
      providerSummary.languages[lang] = {
        total: cards.length,
        audius: cards.filter((c) => c.badge.includes("Audius")).length,
        itunesPreview: cards.filter((c) => c.badge.includes("iTunes")).length,
        archive: cards.filter((c) => c.badge.includes("Archive")).length,
      };
      if (lang === "telugu") {
        providerSummary.audius.searchCount = providerSummary.languages[lang].audius;
        providerSummary.itunes.searchCount = providerSummary.languages[lang].itunesPreview;
        providerSummary.archive.searchCount = providerSummary.languages[lang].archive;
      }
    }

    // Attempt real browser playback on a live Audius Telugu stream
    await page.fill(".search-input", "telugu");
    await page.waitForSelector('.song-card:has(.song-source-badge:has-text("Audius")) .card-play-btn', { timeout: 15000 }).catch(() => {});
    const liveAudiusBtn = page.locator('.song-card:has(.song-source-badge:has-text("Audius")) .card-play-btn').first();
    if (await liveAudiusBtn.count()) {
      await liveAudiusBtn.click();
      await page.waitForFunction(
        () => document.querySelector(".playerbar .play-pause-btn")?.getAttribute("title") === "Pause",
        null,
        { timeout: 15000 },
      ).catch(() => {});
      const stateTitle = await page.locator(".playerbar .play-pause-btn").getAttribute("title");
      providerSummary.audius.played = stateTitle === "Pause";
    }

    // Attempt real browser playback on a live iTunes 30s Preview stream
    const liveItunesBtn = page.locator('.song-card:has(.song-source-badge:has-text("iTunes")) .card-play-btn').first();
    if (await liveItunesBtn.count()) {
      await liveItunesBtn.click();
      await page.waitForFunction(
        () => {
          const badge = document.querySelector(".playerbar .quality-source-pill")?.textContent || "";
          const title = document.querySelector(".playerbar .play-pause-btn")?.getAttribute("title") || "";
          return badge.includes("iTunes") && title === "Pause";
        },
        null,
        { timeout: 15000 },
      ).catch(() => {});
      const pill = await page.locator(".playerbar .quality-source-pill").textContent().catch(() => "");
      const title = await page.locator(".playerbar .play-pause-btn").getAttribute("title").catch(() => "");
      providerSummary.itunes.played = pill.includes("iTunes") && title === "Pause";
    }

    await page.screenshot({ path: path.join(ARTIFACT_DIR, "live-providers.png") });
    const diagnostics = await page.evaluate(() => (globalThis.__NISHU_DIAGNOSTICS__ || []).slice(-15));
    await browser.close();

    console.log(JSON.stringify({
      summary: "LIVE_PROVIDER_VERIFICATION_COMPLETE",
      providerSummary,
      pageErrors,
      networkSampleCount: networkLog.length,
      diagnostics,
    }, null, 2));
  } finally {
    try {
      process.kill(-preview.pid, "SIGKILL");
    } catch {
      preview.kill("SIGKILL");
    }
  }
}

run().catch((err) => {
  console.error("LIVE_VERIFICATION_FAILED:", err);
  process.exit(1);
});
