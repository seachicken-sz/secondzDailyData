"use strict";

const { createHash } = require("node:crypto");
const BASE = "https://www.lawson.co.jp/lab/cshotstation/";
const ARTIST = "timelesz";
const DAY = 86400000;
const KINDS = ["regular", "request", "crew", "midnight"];

const norm = s => String(s ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
const artistMatches = name => norm(name).toLowerCase() === ARTIST;
const iso = n => new Date(n).toISOString().slice(0, 10);

function dateMs(y, m, d) {
  const n = Date.UTC(+y, +m - 1, +d);
  const check = new Date(n);
  if (check.getUTCFullYear() !== +y || check.getUTCMonth() !== +m - 1 || check.getUTCDate() !== +d) {
    throw Error(`Invalid date: ${y}/${m}/${d}`);
  }
  return n;
}

function period(text) {
  // The second year is omitted in most articles, but can cross New Year.
  const t = norm(text);
  const m = t.match(/(\d{4})年(\d{1,2})月(\d{1,2})日(?:\([^)]*\))?\s*[~〜～]\s*(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日/);
  if (!m) throw Error(`Missing broadcast period: ${t}`);
  const start = dateMs(m[1], m[2], m[3]);
  let year = +(m[4] || m[1]);
  if (!m[4] && +m[5] < +m[2]) year++;
  const end = dateMs(year, m[5], m[6]);
  if (end < start || end - start > DAY * 14) throw Error(`Suspicious broadcast period: ${t}`);
  return { start, end };
}

function withinPeriod(range, month, day) {
  for (let n = range.start; n <= range.end; n += DAY) {
    const d = new Date(n);
    if (d.getUTCMonth() + 1 === +month && d.getUTCDate() === +day) return n;
  }
  throw Error(`Date outside broadcast period: ${month}/${day}`);
}

function kindOf(heading) {
  const h = norm(heading);
  if (/^今週のオンエア楽曲/.test(h)) return "regular";
  if (/^CSほっとステーション\s*リクエストショー/.test(h)) return "request";
  if (/^ローソンクルー\s*リクエストショー/.test(h)) return "crew";
  if (/^深夜のJ-POP放送リスト/i.test(h)) return "midnight";
  return null;
}

// Runs inside Playwright. Only published headings, paragraphs and article links are read.
function readArticleDom() {
  const title = document.querySelector("h1")?.innerText || "";
  const sections = [];
  for (const h of document.querySelectorAll("h2")) {
    if (!/今週のオンエア楽曲|リクエストショー|深夜のJ-POP放送リスト/i.test(h.innerText)) continue;
    const blocks = [];
    const root = h.parentElement.classList.contains("headLv2-A") ? h.parentElement : h;
    for (let el = root.nextElementSibling; el; el = el.nextElementSibling) {
      if (el.matches("h2") || el.querySelector("h2")) break;
      const paragraphs = [...el.querySelectorAll("p")].map(p => p.innerText);
      blocks.push({ paragraphs });
    }
    sections.push({ heading: h.innerText, blocks });
  }
  const links = [...document.querySelectorAll('a[href*="/cshotstation/art/"]')]
    .map(a => ({ url: a.href, text: a.innerText }));
  return { title, sections, links };
}

function articleLinks(links) {
  const out = new Map();
  for (const x of links) {
    if (!norm(x.text).includes("放送内容")) continue;
    const u = new URL(x.url, BASE);
    if (u.origin !== new URL(BASE).origin || !/^\/lab\/cshotstation\/art\/\d+_\d+\.html$/.test(u.pathname)) continue;
    const m = norm(x.text).match(/(\d{4})\/(\d{1,2})\/(\d{1,2})\s*[~〜～]/);
    if (!m) continue;
    const url = u.origin + u.pathname;
    out.set(url, { url, start: dateMs(m[1], m[2], m[3]) });
  }
  return [...out.values()].sort((a, b) => b.start - a.start);
}

function splitSong(line) {
  // Full-width slash is the official delimiter; don't split slashes inside song titles.
  const m = String(line).match(/^(.+?)\s*(?:／|\s\/\s)\s*(.+)$/);
  return m ? { artist: m[1].trim(), song: m[2].trim() } : null;
}

function parseArticle(dom, sourceUrl) {
  const titleMatch = norm(dom.title).match(/放送内容\s*\(?(\d{4})\/(\d{1,2})\/(\d{1,2})\s*[~〜～]/);
  if (!titleMatch) throw Error("Not a Lawson broadcast article");
  const articleDate = iso(dateMs(titleMatch[1], titleMatch[2], titleMatch[3]));
  const records = new Map();
  const sections = {};
  for (const s of dom.sections) {
    const kind = kindOf(s.heading);
    if (!kind) continue;
    if (Object.hasOwn(sections, kind)) throw Error(`Duplicate section: ${kind}`);
    const range = period(s.heading);
    // Times belong to each program, not exact song start times.
    const times = (norm(s.heading).match(/毎日\s*([^)]*)/)?.[1] || "").trim();
    const paragraphs = s.blocks.flatMap(b => b.paragraphs);
    const lines = paragraphs.flatMap(p => p.split(/\r?\n/)).map(l => l.trim()).filter(Boolean);
    let total = 0;
    let off = false;
    let active = null;
    const days = new Set();
    const covered = new Set();
    const add = (pair, start, end, note = "") => {
      total++;
      if (!artistMatches(pair.artist)) return;
      if (!pair.song || pair.song.length > 250) throw Error("Invalid timelesz track title");
      const from = iso(start), to = iso(end);
      const key = createHash("sha256").update(JSON.stringify([sourceUrl, kind, from, to, ARTIST, norm(pair.song).toLowerCase()])).digest("hex");
      const old = records.get(key);
      if (old) { old.listing_count++; return; }
      records.set(key, { record_key: key, category: kind, artist: ARTIST,
        song_name: pair.song, broadcast_from: from, broadcast_to: to,
        program_time: times, listing_count: 1, note, source_url: sourceUrl });
    };
    if (kind === "regular") {
      // Every music promo starts a paragraph; the following explanatory text
      // and release dates are NOT broadcast timing data.
      for (const p of s.blocks.map(b => b.paragraphs[0]).filter(Boolean)) {
        const first = p.split(/\r?\n/).map(x => x.trim()).find(Boolean) || "";
        const pair = splitSong(first);
        if (!pair) {
          if (/^timelesz\b/i.test(norm(first))) throw Error("Unrecognized regular timelesz heading");
          continue;
        }
        // Ignore article descriptions that happen to contain a slash.
        if (pair.artist.length > 100 || pair.song.length > 250 || /[。！？]/.test(pair.artist)) continue;
        let start = range.start, end = range.end, note = "";
        const annot = pair.song.match(/\s*※(.+)$/);
        if (annot) {
          note = annot[0].trim();
          pair.song = pair.song.slice(0, annot.index).trim();
          const m = norm(note).match(/(\d{1,2})\/(\d{1,2})(?:\([^)]*\))?\s*(まで|から)/);
          if (m) {
            const n = withinPeriod(range, m[1], m[2]);
            if (m[3] === "まで") end = n; else start = n;
          }
        }
        add(pair, start, end, note);
      }
    } else if (kind === "request" || kind === "crew") {
      for (const line of lines) {
        const date = norm(line).match(/^(\d{1,2})月(\d{1,2})日(?:\([^)]*\))?$/);
        if (kind === "request" && date) { active = withinPeriod(range, date[1], date[2]); days.add(active); continue; }
        if (/お休み|放送はありません/.test(line)) { if (active !== null) covered.add(active); else off = true; continue; }
        const request = line.match(/さんのリクエスト\s*(.+)$/);
        if (!request) continue;
        const pair = splitSong(request[1]);
        if (!pair) throw Error(`Unrecognized ${kind} song row`);
        if (kind === "request") {
          if (active === null) throw Error("Request before date heading");
          covered.add(active);
          add(pair, active, active);
        } else {
          add(pair, range.start, range.end, "具体的な放送日・時刻は未発表");
        }
      }
      if (kind === "request" && !off) {
        const expected = (range.end - range.start) / DAY + 1;
        if (days.size !== expected || covered.size !== expected) throw Error("Incomplete daily request list");
      }
    } else {
      for (const line of lines) {
        if (/お休み|放送はありません/.test(line)) { off = true; continue; }
        const match = line.match(/^(.+?)\s*「(.+)」\s*$/);
        const pair = match ? { artist: match[1].trim(), song: match[2].trim() } : splitSong(line);
        if (pair) add(pair, range.start, range.end);
        else if (/^timelesz\b/i.test(norm(line))) throw Error("Unrecognized midnight timelesz row");
      }
    }
    if (!total && !off && !(kind === "request" && covered.size > 0)) throw Error(`Empty or changed section: ${kind}`);
    sections[kind] = { count: total, from: iso(range.start), to: iso(range.end) };
  }
  if (KINDS.some(k => !Object.hasOwn(sections, k))) throw Error("One or more broadcast sections missing");
  return { source_url: sourceUrl, article_date: articleDate, sections, items: [...records.values()] };
}

async function open(page, url) {
  const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
  if (!res?.ok()) throw Error(`Lawson HTTP ${res?.status() ?? "no response"}`);
  if (new URL(page.url()).origin !== new URL(BASE).origin) throw Error("Unexpected site redirect");
  if (url !== BASE && new URL(page.url()).pathname !== new URL(url).pathname) throw Error("Unexpected article redirect");
}

async function main() {
  const { chromium } = require("playwright");
  const { callGas } = require("./common/gas");
  const weeks = Number(process.env.LAWSON_WEEKS || 4);
  const dryRun = process.argv.includes("--dry-run") || process.env.LAWSON_DRY_RUN === "true";
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > 26) throw Error("LAWSON_WEEKS must be 1–26");
  if (!dryRun && (!process.env.LAWSON_WEB_APP_URL || !process.env.LAWSON_SYNC_TOKEN)) throw Error("Set LAWSON_WEB_APP_URL and LAWSON_SYNC_TOKEN");
  const browser = await chromium.launch({ headless: true });
  const failures = [];
  const visited = new Set();
  const results = [];
  try {
    const ctx = await browser.newContext({ locale: "ja-JP", timezoneId: "Asia/Tokyo" });
    const page = await ctx.newPage();
    await open(page, BASE);
    const initial = await page.evaluate(() => Array.from(document.querySelectorAll('a[href*="/cshotstation/art/"]'), a => ({ url: a.href, text: a.innerText })));
    const pending = new Map(articleLinks(initial).map(x => [x.url, x]));
    if (!pending.size) throw Error("No broadcast articles found");
    while (visited.size < weeks && pending.size) {
      const target = [...pending.values()].sort((a, b) => b.start - a.start)[0];
      pending.delete(target.url);
      if (visited.has(target.url)) continue;
      visited.add(target.url);
      try {
        await open(page, target.url);
        await page.locator("h1").first().waitFor({ timeout: 10000 });
        const dom = await page.evaluate(readArticleDom);
        // Follow the older article navigation only; never guess article IDs.
        for (const link of articleLinks(dom.links)) {
          if (link.start < target.start && !visited.has(link.url)) pending.set(link.url, link);
        }
        const result = parseArticle(dom, target.url);
        if (result.article_date !== iso(target.start)) throw Error("Article date differs from listing");
        results.push(result);
        console.log(result.article_date, Object.fromEntries(Object.entries(result.sections).map(([k, v]) => [k, v.count])), `timelesz=${result.items.length}`);
        if (dryRun) console.log(JSON.stringify(result.items));
      } catch (error) {
        failures.push({ source_url: target.url, article_date: iso(target.start), error: String(error.message).slice(0, 300) });
        console.error(target.url, error.message);
      }
      if (pending.size && visited.size < weeks) await page.waitForTimeout(1000);
    }
  } finally { await browser.close(); }
  if (visited.size < weeks) console.warn(`Only ${visited.size} of ${weeks} requested articles could be located`);
  if (!dryRun) {
    const saved = await callGas(process.env.LAWSON_WEB_APP_URL, process.env.LAWSON_SYNC_TOKEN, "upsertLawsonOnair", {
      schema_version: 1, run_id: process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}` : crypto.randomUUID(),
      captured_at: new Date().toISOString(), articles: results, failures
    });
    console.log(`GAS saved: ${JSON.stringify(saved)}`);
  }
  if (!results.length || failures.length || visited.size < weeks) throw Error(`Capture incomplete: ${results.length} succeeded, ${failures.length} failed, ${visited.size}/${weeks} located`);
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
module.exports = { period, withinPeriod, articleLinks, parseArticle, readArticleDom };
