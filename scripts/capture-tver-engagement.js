const { chromium } = require('playwright');

const GAS_WEB_APP_URL = process.env.TVER_ENGAGEMENT_GAS_WEB_APP_URL;
const GAS_WEB_APP_TOKEN = process.env.GAS_WEB_APP_TOKEN;

const TARGETS_ACTION = 'targets';
const SAVE_ACTION = 'saveCaptureResult';

function getJstDateParts(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  const parts = Object.fromEntries(
    formatter.formatToParts(date).map((part) => [part.type, part.value])
  );

  return {
    yyyy: parts.year,
    mm: parts.month,
    dd: parts.day,
    hh: parts.hour,
    mi: parts.minute,
    ss: parts.second,
  };
}

function getJstIsoString(date = new Date()) {
  const { yyyy, mm, dd, hh, mi, ss } = getJstDateParts(date);
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}+09:00`;
}

function getJstHourKey(date = new Date()) {
  const { yyyy, mm, dd, hh } = getJstDateParts(date);
  return `${yyyy}-${mm}-${dd} ${hh}:00`;
}

function normalizeText(value) {
  return String(value || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function assertEnv() {
  const missing = [];

  if (!GAS_WEB_APP_URL) missing.push('TVER_ENGAGEMENT_GAS_WEB_APP_URL');
  if (!GAS_WEB_APP_TOKEN) missing.push('GAS_WEB_APP_TOKEN');

  if (missing.length > 0) {
    throw new Error(`${missing.join(', ')} が未設定です`);
  }
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 1000)}`);
  }

  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`JSON parse failed: ${text.slice(0, 1000)}`);
  }
}

function buildGasUrl(action) {
  const url = new URL(GAS_WEB_APP_URL);
  url.searchParams.set('action', action);
  url.searchParams.set('token', GAS_WEB_APP_TOKEN);
  return url.toString();
}

async function fetchTargetsFromGas() {
  const url = buildGasUrl(TARGETS_ACTION);

  const json = await fetchJson(url, {
    method: 'GET',
  });

  if (!json.ok) {
    throw new Error(`GAS targets failed: ${JSON.stringify(json)}`);
  }

  return {
    programs: Array.isArray(json.programs) ? json.programs : [],
    episodes: Array.isArray(json.episodes) ? json.episodes : [],
  };
}

async function postResultToGas(payload) {
  const url = buildGasUrl(SAVE_ACTION);

  const json = await fetchJson(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/plain;charset=utf-8',
    },
    body: JSON.stringify({
      action: SAVE_ACTION,
      token: GAS_WEB_APP_TOKEN,
      ...payload,
    }),
  });

  if (!json.ok) {
    throw new Error(`GAS save failed: ${JSON.stringify(json)}`);
  }

  return json;
}

function parseJapaneseCountText(text) {
  const raw = normalizeText(text)
    .replace(/,/g, '')
    .replace(/\s/g, '');

  if (!raw) return null;

  if (raw.includes('万')) {
    const n = Number(raw.replace('万', ''));
    return Number.isFinite(n) ? Math.round(n * 10000) : null;
  }

  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function getRawSampleFromText(text) {
  const normalized = normalizeText(text);
  return normalized.slice(0, 1000);
}

async function waitForPageReady(page, url) {
  const response = await page.goto(url, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });
  const expected = new URL(url);
  const actual = new URL(page.url());
  if (!response || !response.ok() || actual.origin !== expected.origin ||
      actual.pathname.replace(/\/$/, '') !== expected.pathname.replace(/\/$/, '')) {
    throw new Error(`Page request failed: ${url} / status=${response?.status()}`);
  }

  // 各取得処理で数値の描画を待つ。networkidle は待たない。
}

async function captureProgramFavorite(page, program) {
  console.log(`[INFO] program favorite open: ${program.programId} ${program.url}`);

  await waitForPageReady(page, program.url);

  const handle = await page.waitForFunction(() => {
    const buttons = document.querySelectorAll(
      '[class*="SeriesInfo_actions"] button[aria-label*="お気に入り"]'
    );
    for (const button of buttons) {
      if (!button.getClientRects().length || button.getAttribute('data-loading') === 'true') continue;
      const label = button.getAttribute('aria-label') || '';
      const match = label.match(/^お気に入り[、,\s]+([\d,]+(?:\.\d+)?万?)\s*$/);
      if (match) return match[1];

      // 未登録時も人数は非表示の span に存在する。
      const spans = button.querySelectorAll('[class*="FavoriteButton_swapLabel__"] > span');
      for (const span of spans) {
        const value = (span.textContent || '').trim();
        if (/^\d[\d,]*(?:\.\d+)?万?$/.test(value)) return value;
      }
    }
    return false;
  }, null, { timeout: 30000 });
  let favoriteText;
  try {
    favoriteText = normalizeText(await handle.jsonValue());
  } finally {
    await handle.dispose();
  }
  const favoriteCount = parseJapaneseCountText(favoriteText);

  if (favoriteCount === null) {
    throw new Error(`favorite_count parse failed: text=${favoriteText}`);
  }

  return {
    programId: program.programId,
    title: program.title,
    url: program.url,
    favoriteCount,
    favoriteText,
  };
}

async function captureEpisodeLike(page, episode) {
  console.log(`[INFO] episode like open: ${episode.episodeId} ${episode.url}`);

  await waitForPageReady(page, episode.url);

  // いいねボタンまたは明示的な公開期間外表示を待つ。
  // DOMの欠落・タイムアウトだけでは終了扱いにしない。
  const stateHandle = await page.waitForFunction(() => {
    const isVisible = (element) => {
      if (!element) return false;
      const style = window.getComputedStyle(element);
      return style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        style.visibility !== 'collapse' &&
        element.getClientRects().length > 0;
    };
    const closed = Array.from(
      document.querySelectorAll('[class*="ClosedContent_message"]')
    ).some((element) =>
      isVisible(element) && (element.textContent || '').includes('公開期間外です。')
    );
    if (closed) return 'closed';
    const labels = document.querySelectorAll(
      '[class*="EpisodeSummary_actions"] button[aria-label="いいね"] [class*="PillChip_text"], ' +
      'button[aria-label="いいね登録"] [class*="IconButton_label"]'
    );
    for (const label of labels) {
      const value = (label.textContent || '').trim();
      if (isVisible(label) && /^[\d,]+(?:\.\d+)?万?$/.test(value)) {
        return { likeText: value };
      }
    }
    return false;
  }, null, { timeout: 30000 });

  let state;
  try {
    state = await stateHandle.jsonValue();
  } finally {
    await stateHandle.dispose();
  }

  if (state === 'closed') {
    const currentUrl = new URL(page.url());
    if (
      currentUrl.origin !== 'https://tver.jp' ||
      currentUrl.pathname.split('/').filter(Boolean).join('/') !== `episodes/${episode.episodeId}`
    ) {
      throw new Error('Closed page does not match requested episode');
    }
    return {
      programId: episode.programId,
      episodeId: episode.episodeId,
      url: episode.url,
      reason: 'outside_publication_period',
      endFlag: true,
    };
  }

  const likeText = normalizeText(state.likeText);
  const likeCount = parseJapaneseCountText(likeText);

  if (likeCount === null) {
    throw new Error(`like_count parse failed: text=${likeText}`);
  }

  return {
    programId: episode.programId,
    episodeId: episode.episodeId,
    programTitle: episode.programTitle,
    episodeTitle: episode.episodeTitle,
    url: episode.url,
    likeCount,
    likeText,
  };
}

async function safeCaptureProgram(page, program) {
  try {
    const item = await captureProgramFavorite(page, program);

    console.log(
      `[OK] program ${item.programId}: favorite=${item.favoriteCount} text=${item.favoriteText}`
    );

    return {
      item,
      error: null,
    };
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    let rawSample = '';

    try {
      rawSample = getRawSampleFromText(await page.locator('body').innerText({ timeout: 3000 }));
    } catch (_) {
      rawSample = '';
    }

    console.warn(`[WARN] program ${program.programId}: ${message}`);

    return {
      item: null,
      error: {
        targetType: 'program_favorite',
        targetId: program.programId,
        title: program.title,
        url: program.url,
        message,
        rawSample,
      },
    };
  }
}

async function safeCaptureEpisode(page, episode) {
  try {
    const item = await captureEpisodeLike(page, episode);

    if (item.endFlag === true) {
      console.log(`[CLOSED] episode ${item.episodeId}: 公開期間外です。`);
      return { item: null, endedEpisode: item, error: null };
    }

    console.log(
      `[OK] episode ${item.episodeId}: like=${item.likeCount} text=${item.likeText}`
    );

    return {
      item,
      error: null,
    };
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    let rawSample = '';

    try {
      rawSample = getRawSampleFromText(await page.locator('body').innerText({ timeout: 3000 }));
    } catch (_) {
      rawSample = '';
    }

    console.warn(`[WARN] episode ${episode.episodeId}: ${message}`);

    return {
      item: null,
      error: {
        targetType: 'episode_like',
        targetId: episode.episodeId,
        title: episode.episodeTitle || episode.programTitle,
        url: episode.url,
        message,
        rawSample,
      },
    };
  }
}

async function main() {
  assertEnv();

  const capturedAt = getJstIsoString();
  const captureHourKey = getJstHourKey();

  console.log(`[INFO] capturedAt=${capturedAt}`);
  console.log(`[INFO] captureHourKey=${captureHourKey}`);

  const targets = await fetchTargetsFromGas();

  console.log(`[INFO] programs=${targets.programs.length}`);
  console.log(`[INFO] episodes=${targets.episodes.length}`);

  if (targets.programs.length === 0 && targets.episodes.length === 0) {
    throw new Error('取得対象が0件です');
  }

  const browser = await chromium.launch({
    headless: true,
  });

  const context = await browser.newContext({
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    viewport: {
      width: 1280,
      height: 1600,
    },
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36',
  });

  const page = await context.newPage();

  const programFavorites = [];
  const episodeLikes = [];
  const endedEpisodes = [];
  const errors = [];

  for (const program of targets.programs) {
    const result = await safeCaptureProgram(page, program);

    if (result.item) {
      programFavorites.push(result.item);
    }

    if (result.error) {
      errors.push(result.error);
    }
  }

  for (const episode of targets.episodes) {
    const result = await safeCaptureEpisode(page, episode);

    if (result.item) {
      episodeLikes.push(result.item);
    }

    if (result.endedEpisode) {
      endedEpisodes.push(result.endedEpisode);
    }

    if (result.error) {
      errors.push(result.error);
    }
  }

  await browser.close();

  const successCount = programFavorites.length + episodeLikes.length + endedEpisodes.length;

  await postResultToGas({
    capturedAt,
    captureHourKey,
    programFavorites,
    episodeLikes,
    endedEpisodes,
    errors,
  });

  console.log(
    '[INFO] saved:',
    JSON.stringify(
      {
        programFavorites: programFavorites.length,
        episodeLikes: episodeLikes.length,
        endedEpisodes: endedEpisodes.length,
        errors: errors.length,
      },
      null,
      2
    )
  );

  if (successCount === 0) {
    throw new Error('全件の取得に失敗しました');
  }
}

main().catch((error) => {
  console.error('[FATAL]', error);
  process.exit(1);
});
