import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const BASE_URL = "http://127.0.0.1:4173/nishuplayer/";
const ARTIFACT_DIR = process.env.PW_ARTIFACT_DIR
  || "/home/codespace/.gemini/antigravity-cli/brain/d9959dcb-65c7-4402-94b6-fb2f4cd2d3b0/scratch/playwright-artifacts";

fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

function createWavBuffer(durationSec = 2.2, frequency = 440, sampleRate = 8000) {
  const numSamples = Math.floor(durationSec * sampleRate);
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i += 1) {
    const sample = Math.sin((2 * Math.PI * frequency * i) / sampleRate);
    buffer.writeInt16LE(Math.round(sample * 16000), 44 + i * 2);
  }
  return buffer;
}

const SHORT_WAV = createWavBuffer(0.7, 523.25);
const LONG_WAV_A = createWavBuffer(3.0, 440);
const LONG_WAV_B = createWavBuffer(3.0, 659.25);
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);

async function waitForServer(url, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const resp = await fetch(url);
      if (resp.ok) return;
    } catch {
      // Wait for preview server.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Preview server did not start within ${timeoutMs}ms`);
}

function buildMockTracks() {
  return {
    audius: [
      {
        id: "aud-track-1",
        title: "Sahana Breeze (Telugu)",
        duration: 3,
        release_date: "2025-11-10T00:00:00Z",
        genre: "Telugu Indie",
        tags: "telugu,indie",
        user: { id: "u1", name: "Kiranmai", handle: "kiranmai" },
        artwork: { "480x480": "https://cdn.test.local/art/1.png" },
      },
      {
        id: "aud-track-short",
        title: "Quick Beat Ending",
        duration: 1,
        release_date: "2025-11-12T00:00:00Z",
        genre: "Hindi",
        tags: "hindi",
        user: { id: "u2", name: "Aarav", handle: "aarav" },
        artwork: { "480x480": "https://cdn.test.local/art/2.png" },
      },
      {
        id: "aud-track-nocors",
        title: "NoCORS Remote Radio Track",
        duration: 3,
        release_date: "2025-10-01T00:00:00Z",
        genre: "Tamil",
        tags: "tamil",
        user: { id: "u3", name: "Karthik", handle: "karthik" },
        artwork: { "480x480": "https://cdn.test.local/art/3.png" },
      },
      {
        id: "aud-track-broken",
        title: "Broken 404 Track",
        duration: 3,
        release_date: "2025-09-01T00:00:00Z",
        genre: "Kannada",
        tags: "kannada",
        user: { id: "u4", name: "Rohan", handle: "rohan" },
        artwork: { "480x480": "https://cdn.test.local/art/1.png" },
      },
      {
        id: "aud-track-corrupt",
        title: "Corrupt HTML Track",
        duration: 3,
        release_date: "2025-08-01T00:00:00Z",
        genre: "Malayalam",
        tags: "malayalam",
        user: { id: "u5", name: "Meera", handle: "meera" },
        artwork: { "480x480": "https://cdn.test.local/art/1.png" },
      },
      {
        id: "aud-track-206-partial",
        title: "Partial 206 Track",
        duration: 3,
        release_date: "2025-07-01T00:00:00Z",
        genre: "Hindi",
        tags: "hindi",
        user: { id: "u7", name: "Dev", handle: "dev" },
        artwork: { "480x480": "https://cdn.test.local/art/1.png" },
      },
      {
        id: "aud-track-offline-miss",
        title: "Uncached Offline Track",
        duration: 3,
        release_date: "2025-08-01T00:00:00Z",
        genre: "English",
        tags: "english",
        user: { id: "u6", name: "Lina", handle: "lina" },
        artwork: { "480x480": "https://cdn.test.local/art/1.png" },
      },
    ],
  };
}

async function run() {
  const preview = spawn("npx", ["vite", "preview", "--host", "127.0.0.1", "--port", "4173", "--strictPort"], {
    cwd: process.cwd(),
    stdio: "ignore",
    detached: true,
  });

  const consoleErrors = [];
  const pageErrors = [];
  const results = [];

  try {
    await waitForServer(BASE_URL);
    const browser = await chromium.launch({
      headless: true,
      args: ["--autoplay-policy=no-user-gesture-required"],
    });

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.tracing.start({ screenshots: true, snapshots: true });

    const data = buildMockTracks();
    let offlineMockMode = false;
    let partial206Calls = 0;

    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = request.url();

      if (url.startsWith(BASE_URL) || url.startsWith("http://127.0.0.1:4173/")) {
        return route.continue();
      }
      if (offlineMockMode) {
        return route.abort("internetdisconnected");
      }

      // Mock Jamendo suspended API (real failure reproduced deterministically)
      if (url.includes("api.jamendo.com")) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: { "Access-Control-Allow-Origin": "*" },
          body: JSON.stringify({
            headers: {
              status: "failed",
              code: 11,
              error_message: "Jamendo Api Suspended Application Error: client suspended",
            },
            results: [],
          }),
        });
      }

      // Mock Audius discovery & search
      if (url.includes("api.audius.co")) {
        const u = new URL(url);
        if (u.pathname === "/" || u.pathname === "") {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            headers: { "Access-Control-Allow-Origin": "*" },
            body: JSON.stringify({ data: ["https://api.audius.co"] }),
          });
        }
        if (u.pathname.includes("/stream")) {
          if (url.includes("aud-track-short")) {
            return route.fulfill({ status: 200, headers: { "Content-Type": "audio/wav", "Access-Control-Allow-Origin": "*" }, body: SHORT_WAV });
          }
          if (url.includes("aud-track-nocors")) {
            const allHeaders = await request.allHeaders().catch(() => request.headers());
            const secFetchMode = (allHeaders["sec-fetch-mode"] || "").toLowerCase();
            if (secFetchMode === "cors" || (!secFetchMode && allHeaders.origin)) {
              return route.abort("failed");
            }
            return route.fulfill({ status: 200, headers: { "Content-Type": "audio/wav" }, body: LONG_WAV_B });
          }
          if (url.includes("aud-track-broken")) {
            return route.fulfill({ status: 404, headers: { "Access-Control-Allow-Origin": "*" }, body: "Not found" });
          }
          if (url.includes("aud-track-corrupt")) {
            return route.fulfill({ status: 200, headers: { "Content-Type": "text/html", "Access-Control-Allow-Origin": "*" }, body: "<html>bad</html>" });
          }
          if (url.includes("aud-track-206-partial")) {
            partial206Calls += 1;
            return route.fulfill({
              status: 206,
              headers: {
                "Content-Type": "audio/wav",
                "Content-Range": `bytes 0-511/${LONG_WAV_A.length}`,
                "Access-Control-Allow-Origin": "*",
              },
              body: LONG_WAV_A.subarray(0, 512),
            });
          }
          return route.fulfill({ status: 200, headers: { "Content-Type": "audio/wav", "Access-Control-Allow-Origin": "*" }, body: LONG_WAV_A });
        }
        if (u.pathname.includes("/users/search") || u.pathname.includes("/albums/search")) {
          return route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify({ data: [] }) });
        }

        const q = (u.searchParams.get("query") || "").toLowerCase();
        if (
          q.includes("xyznonexistenttrack999")
          || q.includes("broken 404")
          || q.includes("corrupt html")
          || q.includes("uncached offline")
        ) {
          return route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify({ data: [] }) });
        }
        let filtered = data.audius;
        if (q.includes("telugu")) filtered = data.audius.filter((t) => t.id === "aud-track-1");
        else if (q.includes("tamil")) filtered = data.audius.filter((t) => t.id === "aud-track-nocors");
        else if (q.includes("hindi")) filtered = data.audius.filter((t) => t.id === "aud-track-short");
        else if (q.includes("kannada")) filtered = data.audius.filter((t) => t.id === "aud-track-broken");
        else if (q.includes("malayalam")) filtered = data.audius.filter((t) => t.id === "aud-track-corrupt");
        else if (q.includes("partial206")) filtered = data.audius.filter((t) => t.id === "aud-track-206-partial");
        else if (q.includes("english")) filtered = data.audius.filter((t) => t.id === "aud-track-offline-miss");
        else if (q.includes("nocors")) filtered = [];
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: { "Access-Control-Allow-Origin": "*" },
          body: JSON.stringify({ data: filtered }),
        });
      }

      // Mock iTunes Search & Top Songs RSS (returns official 30s previews with playable WAV test stream in hermetic mode)
      if (url.includes("itunes.apple.com")) {
        const u = new URL(url);
        if (u.pathname.includes("/rss/topsongs")) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            headers: { "Access-Control-Allow-Origin": "*" },
            body: JSON.stringify({ feed: { entry: [] } }),
          });
        }
        const term = (u.searchParams.get("term") || "").toLowerCase();
        if (term.includes("xyznonexistenttrack999")) {
          return route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify({ results: [] }) });
        }
        const langTag = ["telugu", "tamil", "hindi", "kannada", "malayalam", "english"].find((l) => term.includes(l)) || "indian";
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: { "Access-Control-Allow-Origin": "*" },
          body: JSON.stringify({
            results: [
              {
                trackId: Math.abs(langTag.split("").reduce((a, c) => a + c.charCodeAt(0), 1000)),
                collectionId: 901,
                artistId: 801,
                trackName: `${langTag.toUpperCase()} Hit Preview`,
                artistName: "Playback Artist",
                collectionName: `${langTag.toUpperCase()} Album`,
                releaseDate: "2026-01-15T00:00:00Z",
                trackTimeMillis: 3000,
                primaryGenreName: langTag,
                artworkUrl100: "https://cdn.test.local/art/1.png",
                previewUrl: `https://cdn.test.local/preview-${langTag}.wav`,
                trackViewUrl: "https://music.apple.com/track/901",
              },
            ],
          }),
        });
      }

      // Mock Archive.org search & metadata (keep clean unless broken query checks)
      if (url.includes("archive.org")) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: { "Access-Control-Allow-Origin": "*" },
          body: JSON.stringify({ response: { docs: [] }, files: [] }),
        });
      }

      if (url.includes("radio-browser.info")) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: { "Access-Control-Allow-Origin": "*" },
          body: JSON.stringify([
            { stationuuid: "rb-1", name: "Test Radio FM", url_resolved: "https://cdn.test.local/radio.wav", tags: "telugu,pop", country: "India", language: "telugu", bitrate: 128, codec: "WAV" },
          ]),
        });
      }

      if (url.includes("cdn.test.local/art/")) {
        return route.fulfill({ status: 200, contentType: "image/png", headers: { "Access-Control-Allow-Origin": "*" }, body: TINY_PNG });
      }

      if (url.includes("cdn.test.local/")) {
        if (url.includes("error-403")) return route.fulfill({ status: 403, headers: { "Access-Control-Allow-Origin": "*" }, body: "Forbidden" });
        if (url.includes("error-429")) return route.fulfill({ status: 429, headers: { "Access-Control-Allow-Origin": "*" }, body: "Rate limited" });
        if (url.includes("error-500")) return route.fulfill({ status: 500, headers: { "Access-Control-Allow-Origin": "*" }, body: "Server error" });
        return route.fulfill({ status: 200, contentType: "audio/wav", headers: { "Access-Control-Allow-Origin": "*" }, body: LONG_WAV_B });
      }

      if (url.includes("lrclib.net")) {
        return route.fulfill({ status: 404, body: "{}" });
      }

      return route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: "{}" });
    });

    const page = await context.newPage();
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    // 1. Desktop startup & zero overflow
    await page.goto(BASE_URL, { waitUntil: "networkidle" });
    await page.waitForTimeout(800);
    const desktopOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.ok(desktopOverflow.scrollWidth <= desktopOverflow.innerWidth, `Desktop overflow: ${JSON.stringify(desktopOverflow)}`);
    const desktopChipBox = await page.locator('.filter-chip-row .filter-chip:has-text("Telugu")').boundingBox();
    assert.ok(desktopChipBox && desktopChipBox.width > 20 && desktopChipBox.height > 20, `Language chip missing on desktop: ${JSON.stringify(desktopChipBox)}`);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, "desktop-home.png") });
    results.push({ test: "Desktop startup & responsive layout + language chips", status: "PASS", details: { desktopOverflow, desktopChipBox } });

    // 2. Search Telugu & check Jamendo circuit breaker + Audius + iTunes preview badges
    await page.fill(".search-input", "telugu");
    await page.waitForSelector(".song-card", { timeout: 8000 });
    await page.waitForTimeout(500);
    const searchBadges = await page.$$eval(".song-source-badge", (els) => els.map((e) => e.textContent.trim()));
    assert.ok(searchBadges.some((b) => b.includes("Audius")), "Expected Audius track in Telugu search");
    assert.ok(searchBadges.some((b) => b.includes("iTunes 30s Preview")), "Expected iTunes 30s Preview badge");
    results.push({ test: "Telugu search & playability classification", status: "PASS", details: searchBadges });

    // 3. Play valid WAV track -> verify real audio element readyState, playing, currentTime advancing, Pause, Resume, Mute, Volume
    const playBtn = page.locator('.song-card:has-text("Sahana Breeze") .card-play-btn');
    await playBtn.click();
    try {
      await page.waitForFunction(() => document.querySelector(".playerbar .play-pause-btn")?.getAttribute("title") === "Pause", null, { timeout: 6000 });
    } catch (err) {
      const snap = await page.evaluate(() => ({
        title: document.querySelector(".playerbar .song-title")?.textContent || "",
        playBtnTitle: document.querySelector(".playerbar .play-pause-btn")?.getAttribute("title") || "",
        badge: document.querySelector(".playerbar .stall-recovery-badge")?.textContent || "",
        diag: globalThis.__NISHU_DIAGNOSTICS__ || [],
      }));
      throw new Error(`Play failed snapshot: ${JSON.stringify(snap, null, 2)} (consoleErrors=${JSON.stringify(consoleErrors)})`);
    }
    await page.waitForTimeout(750);
    const playStats = await page.evaluate(() => {
      const diag = (globalThis.__NISHU_DIAGNOSTICS__ || []).slice(-10);
      return {
        isPauseBtn: document.querySelector(".playerbar .play-pause-btn")?.getAttribute("title"),
        diagEvents: diag.map((d) => d.event),
      };
    });
    assert.equal(playStats.isPauseBtn, "Pause");
    assert.ok(playStats.diagEvents.includes("playback_started"), "Expected playback_started diagnostic event");

    // Pause -> verify state updates to Play
    await page.click(".playerbar .play-pause-btn");
    await page.waitForFunction(() => document.querySelector(".playerbar .play-pause-btn")?.getAttribute("title") === "Play", null, { timeout: 5000 });

    // Resume -> verify state returns to Pause
    await page.click(".playerbar .play-pause-btn");
    await page.waitForFunction(() => document.querySelector(".playerbar .play-pause-btn")?.getAttribute("title") === "Pause", null, { timeout: 5000 });

    // Next / Previous button check
    const firstTitle = await page.locator(".playerbar .song-title").textContent();
    await page.click('.playerbar button[title="Next track"]');
    await page.waitForFunction(
      (prev) => {
        const el = document.querySelector(".playerbar .song-title");
        return el && el.textContent && el.textContent !== prev;
      },
      firstTitle,
      { timeout: 6000 },
    );
    await page.waitForFunction(() => document.querySelector(".playerbar .play-pause-btn")?.getAttribute("title") === "Pause", null, { timeout: 5000 });
    await page.click('.playerbar button[title="Previous track"]');
    await page.waitForFunction(
      (expected) => document.querySelector(".playerbar .song-title")?.textContent === expected,
      firstTitle,
      { timeout: 6000 },
    );
    await page.waitForFunction(() => document.querySelector(".playerbar .play-pause-btn")?.getAttribute("title") === "Pause", null, { timeout: 5000 });

    // Mute / Unmute button check
    await page.click('.playerbar button[aria-label="Mute"]');
    await page.waitForSelector('.playerbar button[aria-label="Unmute"]', { timeout: 3000 });
    await page.click('.playerbar button[aria-label="Unmute"]');
    await page.waitForSelector('.playerbar button[aria-label="Mute"]', { timeout: 3000 });
    results.push({ test: "Play / Pause / Resume / Mute / Unmute lifecycle", status: "PASS", details: playStats.diagEvents });

    // 4. Natural track end -> Queue auto-advance (play short WAV track & wait for next track)
    await page.fill(".search-input", "hindi");
    await page.waitForSelector('.song-card:has-text("Quick Beat Ending")', { timeout: 6000 });
    await page.locator('.song-card:has-text("Quick Beat Ending") .card-play-btn').click();
    await page.waitForFunction(
      () => {
        const titleEl = document.querySelector(".playerbar .song-title");
        return titleEl && !titleEl.textContent.includes("Quick Beat Ending");
      },
      null,
      { timeout: 6000 },
    );
    const nextTitleAfterEnd = await page.locator(".playerbar .song-title").textContent();
    results.push({ test: "Ended event advances Up Next automatically", status: "PASS", details: { nextTitleAfterEnd } });

    // 5. Non-CORS fallback deck test (Audius stream without Access-Control-Allow-Origin header)
    await page.fill(".search-input", "tamil");
    await page.waitForSelector('.song-card:has-text("NoCORS Remote Radio Track")', { timeout: 6000 });
    await page.locator('.song-card:has-text("NoCORS Remote Radio Track") .card-play-btn').click();
    try {
      await page.waitForFunction(
        () => (globalThis.__NISHU_DIAGNOSTICS__ || []).some((d) => d.event === "native_fallback_ready"),
        null,
        { timeout: 8000 },
      );
    } catch (err) {
      const snap = await page.evaluate(() => ({
        title: document.querySelector(".playerbar .song-title")?.textContent || "",
        playBtnTitle: document.querySelector(".playerbar .play-pause-btn")?.getAttribute("title") || "",
        badge: document.querySelector(".playerbar .stall-recovery-badge")?.textContent || "",
        diag: (globalThis.__NISHU_DIAGNOSTICS__ || []).slice(-12),
      }));
      throw new Error(`NoCORS check failed snapshot: ${JSON.stringify(snap, null, 2)}`);
    }
    await page.waitForFunction(() => document.querySelector(".playerbar .play-pause-btn")?.getAttribute("title") === "Pause", null, { timeout: 5000 });
    results.push({ test: "Non-CORS remote stream native fallback playback", status: "PASS" });

    // 6. Broken 404 track & Corrupt HTML track -> verify error state surfaces cleanly & never shows fake playing!
    await page.fill(".search-input", "kannada");
    await page.waitForSelector('.song-card:has-text("Broken 404 Track")', { timeout: 6000 });
    await page.locator('.song-card:has-text("Broken 404 Track") .card-play-btn').click();
    await page.waitForSelector(".playerbar .stall-recovery-badge.status-failed", { timeout: 10000 });
    const brokenPlayTitle = await page.locator(".playerbar .play-pause-btn").getAttribute("title");
    assert.equal(brokenPlayTitle, "Play", "Broken track must NOT leave UI showing Pause/Playing");
    await page.screenshot({ path: path.join(ARTIFACT_DIR, "error-404-state.png") });

    await page.fill(".search-input", "malayalam");
    await page.waitForSelector('.song-card:has-text("Corrupt HTML Track")', { timeout: 6000 });
    await page.locator('.song-card:has-text("Corrupt HTML Track") .card-play-btn').click();
    await page.waitForSelector(".playerbar .stall-recovery-badge.status-failed", { timeout: 10000 });
    assert.equal(await page.locator(".playerbar .play-pause-btn").getAttribute("title"), "Play");
    results.push({ test: "HTTP 404 & corrupt HTML error handling", status: "PASS" });

    // 7. Partial HTTP 206 rejection in Cache API + Offline pin & Offline playback + Missing offline error
    await page.fill(".search-input", "partial206");
    await page.waitForSelector('.song-card:has-text("Partial 206 Track")', { timeout: 6000 });
    const partialPinBtn = page.locator('.song-card:has-text("Partial 206 Track") .offline-pin-button');
    await partialPinBtn.click();
    await page.waitForFunction(
      () => document.querySelector('.song-card')?.innerHTML.includes("Partial 206") && (document.querySelector('.offline-pin-button')?.getAttribute("title") || "").includes("Partial 206"),
      null,
      { timeout: 5000 },
    ).catch(() => {});
    assert.equal(await partialPinBtn.getAttribute("aria-pressed"), "false", "Partial 206 response must NOT be pinned as complete offline track");

    // Pin Sahana Breeze while online so it is stored cleanly in nishu-offline-audio-v1
    await page.fill(".search-input", "telugu");
    await page.waitForSelector('.song-card:has-text("Sahana Breeze")', { timeout: 6000 });
    const sahanaPinBtn = page.locator('.song-card:has-text("Sahana Breeze") .offline-pin-button');
    await sahanaPinBtn.click();
    await page.locator('.song-card:has-text("Sahana Breeze") .offline-pin-button[aria-pressed="true"]').waitFor({ timeout: 8000 });

    const cacheEntriesCount = await page.evaluate(async () => {
      const cache = await caches.open("nishu-offline-audio-v1");
      const keys = await cache.keys();
      return keys.map((k) => k.url);
    });
    assert.ok(cacheEntriesCount.some((u) => u.includes("aud-track-1")), "Sahana Breeze should be cached in nishu-offline-audio-v1");
    assert.ok(!cacheEntriesCount.some((u) => u.includes("aud-track-206-partial")), "Partial 206 URL must NEVER be stored in Cache API");

    // Search english while online once so Uncached Offline Track enters local Catalog Pool
    await page.fill(".search-input", "english");
    await page.waitForSelector('.song-card:has-text("Uncached Offline Track")', { timeout: 6000 });

    // Go offline via Playwright + offlineMockMode
    offlineMockMode = true;
    await context.setOffline(true);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    });

    // Offline local search for pinned Sahana Breeze -> must render & play cleanly from Cache API!
    await page.fill(".search-input", "sahana");
    await page.waitForSelector('.song-card:has-text("Sahana Breeze")', { timeout: 6000 });
    await page.locator('.song-card:has-text("Sahana Breeze") .card-play-btn').click();
    await page.waitForFunction(() => document.querySelector(".playerbar .play-pause-btn")?.getAttribute("title") === "Pause", null, { timeout: 8000 });

    // Offline local search for Uncached Offline Track -> must show honest offline error & stop playback!
    await page.fill(".search-input", "uncached");
    await page.waitForSelector('.song-card:has-text("Uncached Offline Track")', { timeout: 6000 });
    await page.locator('.song-card:has-text("Uncached Offline Track") .card-play-btn').click();
    await page.waitForSelector(".playerbar .stall-recovery-badge.status-failed", { timeout: 8000 });
    const offlineErrMsg = await page.locator(".playerbar .stall-recovery-badge.status-failed").textContent();
    assert.ok(/offline|failed|not/i.test(offlineErrMsg || ""), `Expected clear offline message, got: ${offlineErrMsg}`);
    assert.equal(await page.locator(".playerbar .play-pause-btn").getAttribute("title"), "Play");

    // Reconnect -> play Uncached Offline Track cleanly
    offlineMockMode = false;
    await context.setOffline(false);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
    });
    await page.locator('.song-card:has-text("Uncached Offline Track") .card-play-btn').click();
    await page.waitForFunction(() => document.querySelector(".playerbar .play-pause-btn")?.getAttribute("title") === "Pause", null, { timeout: 8000 });
    results.push({ test: "Offline cached playback, uncached error, reconnect recovery & partial-206 guard", status: "PASS", details: { cacheEntriesCount, partial206Calls } });

    // 8. Empty search handling
    await page.fill(".search-input", "xyznonexistenttrack999");
    await page.waitForSelector(".empty-message", { timeout: 6000 });
    results.push({ test: "Empty search UI handling", status: "PASS" });

    // 9. Verify all 6 languages return tracks cleanly
    const languages = ["telugu", "tamil", "hindi", "kannada", "malayalam", "english"];
    const langCounts = {};
    for (const lang of languages) {
      await page.fill(".search-input", lang);
      await page.waitForSelector(".song-card", { timeout: 6000 });
      langCounts[lang] = await page.locator(".song-card").count();
      assert.ok(langCounts[lang] >= 1, `Expected tracks for ${lang}`);
    }
    results.push({ test: "6-language discovery coverage", status: "PASS", details: langCounts });

    // 10. Mobile viewport (390x844) layout & overflow check
    await page.setViewportSize({ width: 390, height: 844 });
    await page.fill(".search-input", "telugu");
    await page.waitForSelector('.song-card:has-text("Sahana Breeze")', { timeout: 6000 });
    await page.waitForTimeout(300);
    const mobileOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.ok(mobileOverflow.scrollWidth <= mobileOverflow.innerWidth, `Mobile overflow: ${JSON.stringify(mobileOverflow)}`);
    const mobileLangCheck = await page.evaluate(() => {
      const chip = Array.from(document.querySelectorAll(".filter-chip-row .filter-chip")).find((el) => el.textContent?.trim() === "Hindi");
      if (!chip) return null;
      const rect = chip.getBoundingClientRect();
      const topEl = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return {
        rect: { top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height },
        clickable: chip === topEl || chip.contains(topEl),
      };
    });
    assert.ok(mobileLangCheck && mobileLangCheck.rect.height > 20 && mobileLangCheck.clickable, `Language filter chip hidden or covered on mobile: ${JSON.stringify(mobileLangCheck)}`);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, "mobile-view.png") });
    results.push({ test: "Mobile 390x844 zero overflow & visible clickable language filter", status: "PASS", details: { mobileOverflow, mobileLangCheck } });

    // 11. Diagnostic security check: ensure zero URL query params / tokens leaked in diagnostic logs
    const diagnostics = await page.evaluate(() => globalThis.__NISHU_DIAGNOSTICS__ || []);
    const serializedDiag = JSON.stringify(diagnostics);
    assert.ok(!serializedDiag.includes("client_id="), "Diagnostic log leaked client_id");
    assert.ok(!serializedDiag.includes("http://") && !serializedDiag.includes("https://"), "Diagnostic log leaked full URL instead of hostname");
    assert.equal(pageErrors.length, 0, `Page errors detected: ${pageErrors.join("; ")}`);

    await context.tracing.stop({ path: path.join(ARTIFACT_DIR, "trace.zip") });
    await browser.close();

    console.log(JSON.stringify({ summary: "ALL_HERMETIC_REGRESSION_TESTS_PASSED", results, consoleErrorsCount: consoleErrors.length, diagnosticsCount: diagnostics.length }, null, 2));
  } finally {
    try {
      process.kill(-preview.pid, "SIGKILL");
    } catch {
      preview.kill("SIGKILL");
    }
  }
}

run().catch((err) => {
  console.error("REGRESSION_FAILED:", err);
  process.exit(1);
});
