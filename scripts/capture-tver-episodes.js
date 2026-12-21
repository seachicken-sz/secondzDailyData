const { chromium } = require('playwright');

const GAS_WEB_APP_URL = process.env.GAS_WEB_APP_URL;
const GAS_WEB_APP_TOKEN = process.env.GAS_WEB_APP_TOKEN;

const TVER_BASE_URL = 'https://tver.jp';

function requireEnv(name, value) {
  if (!value) {
    throw new Error(`${name} is not set`);
  }
}

function normalizeText(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeUrlWithoutParams(url) {
  const text = String(url || '').trim();

  if (!text) {
    return '';
  }

  return text
    .split('#')[0]
    .split('?')[0]
    .replace(/\/+$/, '');
}

function normalizeForParse(value) {
  return String(value || '')
    .replace(/[０-９]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xFEE0))
    .replace(/：/g, ':')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function toAbsoluteUrl(href) {
  if (!href) {
    return '';
  }

  if (href.startsWith('http')) {
    return normalizeUrlWithoutParams(href);
  }

  if (href.startsWith('/')) {
    return normalizeUrlWithoutParams(`${TVER_BASE_URL}${href}`);
  }

  return normalizeUrlWithoutParams(`${TVER_BASE_URL}/${href}`);
}

/**
 * TVerのepisode URLだけを許可する。
 */
function toAbsoluteTverEpisodeUrl(href) {
  const absoluteUrl = toAbsoluteUrl(href);

  if (/^https?:\/\/tver\.jp\/episodes\/[^/?#]+$/.test(absoluteUrl)) {
    return absoluteUrl;
  }

  return '';
}

/**
 * TVerのseries URLだけを許可する。
 * TELASAなどの /series/ は除外する。
 */
function toAbsoluteTverSeriesUrl(href) {
  const absoluteUrl = toAbsoluteUrl(href);

  if (/^https?:\/\/tver\.jp\/series\/sr[a-zA-Z0-9]+$/.test(absoluteUrl)) {
    return absoluteUrl;
  }

  return '';
}

function extractEpisodeIdFromHref(href) {
  const episodeUrl = toAbsoluteTverEpisodeUrl(href);
  const match = episodeUrl.match(/^https?:\/\/tver\.jp\/episodes\/([^/?#]+)$/);

  return match ? match[1] : '';
}

function extractProgramIdFromUrl(url) {
  const seriesUrl = toAbsoluteTverSeriesUrl(url);
  const match = seriesUrl.match(/^https?:\/\/tver\.jp\/series\/(sr[a-zA-Z0-9]+)$/);

  return match ? match[1] : '';
}

function isEpisodeUrl(url) {
  return Boolean(toAbsoluteTverEpisodeUrl(url));
}

function isSeriesUrl(url) {
  return Boolean(toAbsoluteTverSeriesUrl(url));
}

function isBroadcastLabel(text) {
  return Boolean(cleanBroadcastLabel(text));
}

function isYearBroadcastLabel(text) {
  const normalized = normalizeForParse(text);
  return /^\d{4}年放送$/.test(normalized);
}

function pickBroadcastLabelFromSubInfoTexts(texts) {
  const normalizedTexts = Array.isArray(texts)
    ? texts.map(normalizeText)
    : [];

  for (const text of normalizedTexts) {
    const cleaned = cleanBroadcastLabel(text, true);

    if (isBroadcastLabel(cleaned)) {
      return cleaned;
    }
  }

  return normalizedTexts.find(isYearBroadcastLabel) || '';
}

function isEndLabel(text) {
  return /終了予定/.test(normalizeForParse(text));
}

function getCurrentYearInJst() {
  const formatter = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
  });

  const text = formatter.format(new Date());
  const match = text.match(/\d{4}/);

  if (!match) {
    throw new Error(`Failed to parse current year: ${text}`);
  }

  return Number(match[0]);
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function getJapaneseWeekdayFromDateParts(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day, 0, 0, 0));
  const weekdays = ['日', '月', '火', '水', '木', '金', '土'];
  return weekdays[date.getUTCDay()];
}

function parseBroadcastDateParts(broadcastLabel) {
  const text = normalizeForParse(broadcastLabel);

  const match = text.match(/(?:(\d{4})年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*[（(]([日月火水木金土])[）)])?|(?:(\d{4})[/-])?(\d{1,2})[/-](\d{1,2})(?:\s*[（(]([日月火水木金土])[）)])?/);

  if (!match) {
    console.log({
      reason: 'parseBroadcastDateParts failed',
      broadcastLabel,
      normalized: text,
    });
    return null;
  }

  const explicitYear = match[1] || match[5];
  const month = Number(match[2] || match[6]);
  const day = Number(match[3] || match[7]);
  const weekday = match[4] || match[8] || '';
  const now = new Date();
  const currentYear = getCurrentYearInJst();
  const years = explicitYear ? [Number(explicitYear)] : [currentYear - 1, currentYear, currentYear + 1];
  const candidates = years
    .map(year => ({ year, date: new Date(Date.UTC(year, month - 1, day)) }))
    .filter(({ year, date }) =>
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day &&
      (!weekday || getJapaneseWeekdayFromDateParts(year, month, day) === weekday)
    )
    .sort((a, b) => {
      // 原則として放送済みの日付を選ぶ。翌日までの日時はタイムゾーン差を許容する。
      const limit = now.getTime() + 24 * 60 * 60 * 1000;
      const ap = a.date.getTime() <= limit;
      const bp = b.date.getTime() <= limit;
      if (ap !== bp) return ap ? -1 : 1;
      return ap ? b.date - a.date : a.date - b.date;
    });
  const year = candidates[0]?.year;

  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    !candidates.length
  ) {
    console.log({
      reason: 'parseBroadcastDateParts invalid date',
      broadcastLabel,
      normalized: text,
      year,
      month,
      day,
      weekday,
    });
    return null;
  }

  return {
    year,
    month,
    day,
    weekday,
  };
}

function parseProgramTime(timeText) {
  const text = normalizeForParse(timeText);

  let match = text.match(/^(\d{1,2})\s*:\s*(\d{2})(?::\d{2})?$/);

  // Google Sheetsの時刻がDate文字列として渡った場合の救済。
  if (!match) {
    match = text.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\b/);
  }

  if (!match) {
    console.log({
      reason: 'parseProgramTime failed',
      timeText,
      normalized: text,
    });
    return null;
  }

  const hour = Number(match[1]);
  const minute = Number(match[2]);

  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    hour < 0 ||
    hour > 47 ||
    minute < 0 ||
    minute > 59
  ) {
    console.log({
      reason: 'parseProgramTime invalid time',
      timeText,
      normalized: text,
      hour,
      minute,
    });
    return null;
  }

  return {
    hour,
    minute,
  };
}

function buildBroadcastDateTimeParts(broadcastLabel, programTime) {
  const dateParts = parseBroadcastDateParts(broadcastLabel);
  const timeParts = programTime ? parseProgramTime(programTime) : { hour: 0, minute: 0 };

  if (!dateParts || !timeParts) {
    console.log({
      reason: 'buildBroadcastDateTimeParts failed',
      broadcastLabel,
      programTime,
      dateParts,
      timeParts,
    });
    return null;
  }

  const displayHour = timeParts.hour;
  const actualDayOffset = Math.floor(displayHour / 24);
  const actualHour = displayHour % 24;

  const actualDate = new Date(Date.UTC(
    dateParts.year,
    dateParts.month - 1,
    dateParts.day,
    actualHour,
    timeParts.minute,
    0
  ));

  actualDate.setUTCDate(actualDate.getUTCDate() + actualDayOffset);

  const actualYear = actualDate.getUTCFullYear();
  const actualMonth = actualDate.getUTCMonth() + 1;
  const actualDay = actualDate.getUTCDate();

  const weekday = dateParts.weekday ||
    getJapaneseWeekdayFromDateParts(dateParts.year, dateParts.month, dateParts.day);

  return {
    logicalYear: dateParts.year,
    logicalMonth: dateParts.month,
    logicalDay: dateParts.day,
    weekday,
    displayHour,
    minute: timeParts.minute,
    actualYear,
    actualMonth,
    actualDay,
    actualHour,
  };
}

function buildStartAt(broadcastLabel, programTime) {
  const parts = buildBroadcastDateTimeParts(broadcastLabel, programTime);

  if (!parts) {
    return '';
  }

  return `${parts.actualYear}-${pad2(parts.actualMonth)}-${pad2(parts.actualDay)} ${pad2(parts.actualHour)}:${pad2(parts.minute)}`;
}

function buildStartAtText(broadcastLabel, programTime) {
  const parts = buildBroadcastDateTimeParts(broadcastLabel, programTime);

  if (!parts) {
    return '';
  }

  if (!programTime) {
    return `${parts.logicalMonth}月${parts.logicalDay}日(${parts.weekday}) 放送（時刻未取得）`;
  }

  return `${parts.logicalMonth}月${parts.logicalDay}日(${parts.weekday}) ${parts.displayHour}:${pad2(parts.minute)} 放送`;
}

// 「終了予定」に直接結びつく日時だけを抽出する。
// 放送日＋終了日が連結されても、先頭の放送日時は拾わない。
function extractScheduledEndDate_(value) {
  const text = normalizeForParse(value).replace(/[（）]/g, (c) => c === '（' ? '(' : ')');
  if (!text.includes('終了予定')) return null;
  const re = /(?:(\d{4})年)?\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*\([^)]*\))?\s*(\d{1,2})\s*:\s*(\d{2})\s*終了予定/g;
  const matches = Array.from(text.matchAll(re));
  if (!matches.length) return null;
  const m = matches[matches.length - 1];
  const month = Number(m[2]), day = Number(m[3]);
  const hour = Number(m[4]), minute = Number(m[5]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  let year = m[1] ? Number(m[1]) : getCurrentYearInJst();
  if (!m[1]) {
    // 年越し時は現在日に最も近い終了予定日時を採用する。
    const now = Date.now();
    year = [year - 1, year, year + 1]
      .filter((candidate) => {
        const d = new Date(Date.UTC(candidate, month - 1, day));
        return d.getUTCFullYear() === candidate && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
      })
      .sort((a, b) => Math.abs(Date.UTC(a, month - 1, day, hour - 9, minute) - now) - Math.abs(Date.UTC(b, month - 1, day, hour - 9, minute) - now))[0];
  }
  const validDate = new Date(Date.UTC(year, month - 1, day));
  if (validDate.getUTCFullYear() !== year || validDate.getUTCMonth() !== month - 1 || validDate.getUTCDate() !== day) return null;
  return { year, month, day, hour, minute, label: m[0].trim() };
}

function parseEndAt(endLabel) {
  const end = extractScheduledEndDate_(endLabel);
  if (!end) return '';
  return `${end.year}-${pad2(end.month)}-${pad2(end.day)} ${pad2(end.hour)}:${pad2(end.minute)}`;
}

function cleanEndLabel(value) {
  const end = extractScheduledEndDate_(value);
  return end ? end.label : '';
}

function toBoolean(value) {
  if (value === true) {
    return true;
  }

  const text = String(value || '').trim().toUpperCase();

  return text === 'TRUE' ||
    text === '1' ||
    text === 'YES' ||
    text === 'Y' ||
    text === '対象' ||
    text === '有効';
}

function removeProgramTitlePrefix(rawTitle, programTitle) {
  const title = String(rawTitle || '').trim();
  const prefix = String(programTitle || '').trim();

  if (!prefix || !title.startsWith(prefix)) {
    return normalizeText(title);
  }

  return normalizeText(
    title
      .slice(prefix.length)
      .replace(/^[\s　]+/, '')
  );
}


function createEmptyMemberFlags() {
  return {
    all: false,
    sato: false,
    kikuchi: false,
    matsushima: false,
    teranishi: false,
    hara: false,
    hashimoto: false,
    inomata: false,
    shinozuka: false,
  };
}

const TALENT_NAME_TO_MEMBER_KEY = {
  '佐藤勝利': 'sato',
  '菊池風磨': 'kikuchi',
  '松島聡': 'matsushima',
  '寺西拓人': 'teranishi',
  '原嘉孝': 'hara',
  '橋本将生': 'hashimoto',
  '猪俣周杜': 'inomata',
  '篠塚大輝': 'shinozuka',
};

function getMemberKeyFromTalentName(talentName) {
  return TALENT_NAME_TO_MEMBER_KEY[normalizeText(talentName)] || '';
}

function mergeDetectedMemberFlags(episodes) {
  const memberFlags = createEmptyMemberFlags();

  (episodes || []).forEach((episode) => {
    const memberKey = getMemberKeyFromTalentName(episode.talent_name);

    if (memberKey) {
      memberFlags[memberKey] = true;
    }
  });

  return memberFlags;
}

async function fetchProgramsFromGas() {
  const url = new URL(GAS_WEB_APP_URL);

  url.searchParams.set('action', 'programs');
  url.searchParams.set('token', GAS_WEB_APP_TOKEN);

  const response = await fetch(url.toString());
  const text = await response.text();

  let result;

  try {
    result = JSON.parse(text);
  } catch {
    throw new Error(`Invalid GAS response: ${text}`);
  }

  if (!result.ok) {
    throw new Error(`GAS error: ${JSON.stringify(result)}`);
  }

  return Array.isArray(result.programs) ? result.programs : [];
}

async function fetchTalentsFromGas() {
  const url = new URL(GAS_WEB_APP_URL);

  url.searchParams.set('action', 'talents');
  url.searchParams.set('token', GAS_WEB_APP_TOKEN);

  const response = await fetch(url.toString());
  const text = await response.text();

  let result;

  try {
    result = JSON.parse(text);
  } catch {
    throw new Error(`Invalid GAS response: ${text}`);
  }

  if (!result.ok) {
    throw new Error(`GAS error: ${JSON.stringify(result)}`);
  }

  return Array.isArray(result.talents) ? result.talents : [];
}

/**
 * program_master側の番組URLから、指定シーズンのepisodeを取得する。
 * season_nameが空の場合は「本編」を対象にする。
 * 複数指定する場合は「|」区切りにする。
 */
async function captureEpisodesForProgram(page, program) {
  const programUrl = normalizeUrlWithoutParams(program.url);

  const response = await page.goto(programUrl, {
    // TVerは継続的に通信するためnetworkidleを待たない。
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });

  if (!response || !response.ok()) {
    throw new Error(`Program page request failed: ${program.title} / status=${response?.status()}`);
  }

  await page.waitForTimeout(1500);

  const requestedSeasonNames = String(program.season_name || '本編')
    .split('|')
    .map(normalizeText)
    .filter(Boolean);

  const readSeasonCaptureResult = () => page.evaluate((seasonNames) => {
    const normalizeSeasonTitle = (value) => {
      return String(value || '')
        .replace(/\s+/g, ' ')
        .trim();
    };

    const seasonBlocks = Array.from(
      document.querySelectorAll('[class*="SeriesEpisodeListSection_root"], [class*="SeasonEpisodeList_season"]')
    )
      .map((block) => {
        const title = normalizeSeasonTitle(
          block
            .querySelector('[class*="SeriesEpisodeListSection_title"], [class*="SeasonEpisodeList_title"]')
            ?.textContent
        );

        return {
          block,
          title,
        };
      })
      // 「すべて」を内包するタイトルなしの親ブロックを除外する。
      .filter((item) => item.title);

    const availableSeasonNames = seasonBlocks.map((item) => item.title);

    const targetSeasonBlocks = seasonBlocks.filter((item) => {
      return seasonNames.includes(item.title);
    });

    const matchedSeasonNames = targetSeasonBlocks.map((item) => item.title);
    const uniqueLinks = new Map();

    targetSeasonBlocks.forEach((item) => {
      const links = Array.from(
        item.block.querySelectorAll('a[href^="/episodes/"]')
      );

      links.forEach((link) => {
        const rawHref = link.getAttribute('href') || '';
        const href = rawHref
          .split('#')[0]
          .split('?')[0];

        if (!href || uniqueLinks.has(href)) {
          return;
        }

        const title =
          link.querySelector('[class*="EpisodeListItem_title"]')?.textContent ||
          link.querySelector('[class*="EpisodeCard_title"]')?.textContent ||
          link.querySelector('[class*="Title_root"]')?.textContent ||
          '';

        const subInfoTexts = Array.from(
          link.querySelectorAll(
            [
              '[class*="EpisodeListItem_subInfo"]',
              '[class*="SubInfo_root"]',
              '[class*="subInfo"]',
              '[class*="SubInfo"]',
              '[class*="broadcastDate"]',
              '[class*="BroadcastDate"]',
              '[class*="meta"]',
              '[class*="Meta"]',
            ].join(',')
          )
        ).map((element) => element.textContent || '');

        uniqueLinks.set(href, {
          href,
          title,
          subInfoTexts,
          cardText: link.textContent || '',
          index: uniqueLinks.size,
          seasonName: item.title,
        });
      });
    });

    // 明示的な配信なし表示だけを採用する。番組ページの同一性も後段で確認する。
    const hasNoEpisodeMessage = Array.from(
      document.querySelectorAll('[class*="SeasonEpisodeList_contentEmpty"]')
    ).some((element) => {
      const style = window.getComputedStyle(element);
      const isVisible =
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        style.visibility !== 'collapse' &&
        element.getClientRects().length > 0;
      const message = normalizeSeasonTitle(
        element.querySelector('[class*="SeasonEpisodeList_mainText"]')?.textContent
      );
      return isVisible && message === '配信中のエピソードがありません';
    });
    const canonicalUrl =
      document.querySelector('link[rel="canonical"]')?.href ||
      document.querySelector('meta[property="og:url"]')?.content || '';

    return {
      episodes: Array.from(uniqueLinks.values()),
      availableSeasonNames,
      matchedSeasonNames,
      hasNoEpisodeMessage,
      canonicalUrl,
    };
  }, requestedSeasonNames);

  let seasonCaptureResult = await readSeasonCaptureResult();

  // 遅延描画中の空一覧でフラグを落とさないよう、0件時は再確認する。
  if (seasonCaptureResult.episodes.length === 0) {
    await page.waitForTimeout(5000);
    seasonCaptureResult = await readSeasonCaptureResult();
  }

  const noEpisodesConfirmed =
    seasonCaptureResult.episodes.length === 0 &&
    seasonCaptureResult.hasNoEpisodeMessage &&
    normalizeUrlWithoutParams(seasonCaptureResult.canonicalUrl) === programUrl &&
    normalizeUrlWithoutParams(page.url()) === programUrl;

  console.log({
    source: 'program_master',
    program: program.title,
    requestedSeasonNames,
    availableSeasonNames: seasonCaptureResult.availableSeasonNames,
    matchedSeasonNames: seasonCaptureResult.matchedSeasonNames,
    rawEpisodes: seasonCaptureResult.episodes.length,
    hasNoEpisodeMessage: seasonCaptureResult.hasNoEpisodeMessage,
    canonicalUrl: seasonCaptureResult.canonicalUrl,
    currentUrl: page.url(),
    noEpisodesConfirmed,
  });

  // 配信なし表示が確認できれば、本編枠が消えていてもGASへ0件として通知する。
  // 枠の欠落だけではHTML変更・読み込み不良と区別できないため更新しない。
  if (noEpisodesConfirmed) {
    console.log({
      source: 'program_master',
      program: program.title,
      reason: 'confirmed no streaming episodes',
    });
    return {
      episodes: [],
      rawEpisodeCount: 0,
      targetRawEpisodeCount: 0,
      noEpisodesConfirmed: true,
    };
  }

  if (
    seasonCaptureResult.matchedSeasonNames.length === 0 ||
    seasonCaptureResult.episodes.length === 0
  ) {
    throw new Error(
      [
        `Season episodes unavailable without confirmed empty state: ${program.title}`,
        `requested=${requestedSeasonNames.join(' | ')}`,
        `available=${seasonCaptureResult.availableSeasonNames.join(' | ')}`,
      ].join(', ')
    );
  }

  const rawEpisodes = seasonCaptureResult.episodes;

  const useTitlePrefixFilter = toBoolean(program.title_prefix_filter_flag);
  const programTitle = normalizeText(program.title);

  let targetRawEpisodes = rawEpisodes;

  if (useTitlePrefixFilter) {
    if (!programTitle) {
      console.log({
        reason: 'skip title prefix filter program because title is empty',
        source: 'program_master',
        program,
      });

      return {
        episodes: [],
        rawEpisodeCount: rawEpisodes.length,
        targetRawEpisodeCount: 0,
      };
    }

    targetRawEpisodes = rawEpisodes.filter((episode) => {
      const rawTitle = String(episode.title || '').trim();
      return rawTitle.startsWith(programTitle);
    });

    console.log({
      source: 'program_master',
      program: program.title,
      titlePrefixFilter: true,
      rawEpisodes: rawEpisodes.length,
      matchedEpisodes: targetRawEpisodes.length,
      skippedPrefixMismatch: rawEpisodes.length - targetRawEpisodes.length,
    });
  }

  const episodes = targetRawEpisodes
    .map((episode) => {
      const href = episode.href;
      const rawEpisodeTitle = String(episode.title || '').trim();

      const subInfoTexts = Array.isArray(episode.subInfoTexts)
        ? episode.subInfoTexts.map(normalizeText)
        : [];

      const broadcastLabel = pickBroadcastLabelFromSubInfoTexts([
        ...subInfoTexts,
        episode.cardText || '',
      ]);
      const endLabel = pickEndLabelFromTexts(subInfoTexts);
      const episodeId = extractEpisodeIdFromHref(href);
      const programId = extractProgramIdFromUrl(programUrl);

      const startAt = isBroadcastLabel(broadcastLabel)
        ? buildStartAt(broadcastLabel, program.time)
        : '';

      const startAtText = isBroadcastLabel(broadcastLabel)
        ? buildStartAtText(broadcastLabel, program.time)
        : broadcastLabel;

      const episodeTitle = useTitlePrefixFilter
        ? removeProgramTitlePrefix(rawEpisodeTitle, programTitle)
        : normalizeText(rawEpisodeTitle);

      console.log({
        source: 'program_master',
        program: program.title,
        week: program.week,
        time: program.time,
        titlePrefixFilter: useTitlePrefixFilter,
        rawEpisodeTitle,
        episodeTitle,
        broadcastLabel,
        startAt,
        startAtText,
      });

      return {
        source_type: 'program_master',
        episode_id: episodeId,
        program_id: programId,
        program_title: program.title,
        episode_title: episodeTitle,
        episode_url: toAbsoluteUrl(href),
        broadcast_label: broadcastLabel,
        start_at: startAt,
        start_at_text: startAtText,
        end_label: endLabel,
        end_at: parseEndAt(endLabel),
        end_flag: false,

        // 下で放送日基準の最新話だけ TRUE に差し替える。
        new_flag: false,

        series_url: programUrl,
        members: program.members || '',
        memberFlags: program.memberFlags || createEmptyMemberFlags(),
      };
    })
    .filter((episode) => {
      return (
        episode.episode_id &&
        episode.program_id &&
        episode.program_title &&
        episode.episode_title
      );
    });
  // 放送日が一覧で見つからない場合だけ、公開エピソード詳細ページで補完する。
  // APIを直接呼ばず、失敗時はエピソード情報を残す。
  for (const episode of episodes) {
    if (parseBroadcastDateParts(episode.broadcast_label)) continue;
    try {
      const detail = await captureEpisodeDetailFromEpisodePage(page, episode.episode_url);
      const label = pickBroadcastLabelFromTexts(detail.subInfoTexts || []);
      if (!parseBroadcastDateParts(label)) {
        console.warn('Broadcast date unavailable on public page:', {
          episodeId: episode.episode_id,
          episodeUrl: episode.episode_url,
          cardLabel: episode.broadcast_label,
          detailTexts: (detail.subInfoTexts || []).slice(0, 12),
        });
        continue;
      }
      episode.broadcast_label = label;
      episode.start_at = buildStartAt(label, program.time);
      episode.start_at_text = buildStartAtText(label, program.time);
      console.log('Broadcast date recovered:', episode.episode_id, label);
    } catch (error) {
      console.warn('Broadcast date fallback failed:', episode.episode_id, error.message);
    }
  }

  // episodesの並び順は変えない。
  // new_flagを付ける対象だけ、
  // 「放送日が新しい順 → 同日なら本編一覧で後ろ」を基準に選ぶ。
  const sourceIndexByEpisodeId = new Map(
    targetRawEpisodes.map((episode) => [
      extractEpisodeIdFromHref(episode.href),
      Number(episode.index) || 0,
    ])
  );

  const latestEpisodeId = episodes
  .filter((episode) => {
    const episodeTitle = normalizeText(episode.episode_title);

    // 解説放送版はepisode_masterには残すが、
    // new_flagを付ける最新話候補からは除外する。
    return !episodeTitle.includes('【解説放送版】');
  })
  .map((episode) => {
    const broadcastDateParts = parseBroadcastDateParts(
      episode.broadcast_label
    );

    if (!broadcastDateParts) {
      return null;
    }

    return {
      episodeId: episode.episode_id,
      broadcastDateSortKey:
        `${broadcastDateParts.year}-` +
        `${pad2(broadcastDateParts.month)}-` +
        pad2(broadcastDateParts.day),
      sourceIndex:
        sourceIndexByEpisodeId.get(episode.episode_id) ?? -1,
    };
  })
  .filter(Boolean)
  .sort((a, b) => {
    if (a.broadcastDateSortKey !== b.broadcastDateSortKey) {
      return b.broadcastDateSortKey.localeCompare(
        a.broadcastDateSortKey
      );
    }

    // 同じ放送日なら、本編一覧で後にある方を優先する。
    return b.sourceIndex - a.sourceIndex;
  })[0]?.episodeId || '';

  const isRegularProgram = String(program.appearance_type || '').trim() === 'regular';
  episodes.forEach((episode) => {
    // regularのみ指定ブロック内の最新話をランキング対象にする。
    // semi_regularは出演者検索で検出された回だけを対象にする。
    episode.new_flag = isRegularProgram && episode.episode_id === latestEpisodeId;
  });
  return {
    episodes,
    rawEpisodeCount: rawEpisodes.length,
    targetRawEpisodeCount: targetRawEpisodes.length,
  };
}

/**
 * 出演者検索ページからepisodeリンク候補を取得する。
 *
 * program_title = EpisodeListItem_title
 * episode_title = EpisodeListItem_subTitle
 */
async function captureTalentFavorite(page, talent) {
  const id = new URL(talent.url).pathname.match(/\/talents\/([^/]+)/)?.[1];
  if (!id) throw new Error('Invalid talent URL');
  const handle = await page.waitForFunction(() => {
    const buttons = document.querySelectorAll('[class*="TalentInfo_actions"] button[aria-label*="お気に入り"]');
    for (const button of buttons) {
      if (button.getAttribute('data-loading') === 'true') continue;
      const label = button.getAttribute('aria-label') || '';
      const match = label.match(/^お気に入り[、,\s]+([\d,]+(?:\.\d+)?万?)\s*(?:人)?$/);
      if (match) return match[1];
      // 未登録時も人数は非表示の span に存在する。
      const spans = button.querySelectorAll('[class*="FavoriteButton_swapLabel__"] > span');
      for (const span of spans) {
        const value = (span.textContent || '').trim();
        if (/^\d[\d,]*(?:\.\d+)?万?$/.test(value)) return value;
      }
    }
    return false;
  }, null, { timeout: 10000 });
  let favoriteText;
  try { favoriteText = await handle.jsonValue(); } finally { await handle.dispose(); }
  const number = Number(favoriteText.replace(/[,万]/g, ''));
  const count = Math.round(number * (favoriteText.endsWith('万') ? 10000 : 1));
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid favorite count');
  return { captured_at: new Date().toISOString(), talent_id: id, talent_name: talent.name, favorite_count: count, favorite_text: favoriteText };
}

async function captureEpisodeLinksFromTalentSearchPage(page, talent, talentFavorites) {
  const baseUrl = normalizeUrlWithoutParams(talent.url);
  const url = new URL(baseUrl);
  url.searchParams.set('type', 'vod');
  const talentUrl = url.toString();

  const response = await page.goto(talentUrl, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });
  if (!response || !response.ok() || normalizeUrlWithoutParams(page.url()) !== baseUrl || new URL(page.url()).searchParams.get('type') !== 'vod') {
    throw new Error(`Talent page request failed: ${talentUrl} / status=${response?.status()}`);
  }

  try {
    const favorite = await captureTalentFavorite(page, talent);
    talentFavorites.push(favorite);
    console.log(`  talent favorite: ${favorite.favorite_text}`);
  } catch (error) {
    console.warn(`Failed talent favorite: ${talent.name}: ${error.message}`);
  }

  // 一覧の描画を待ち、スクロールで追加表示されるカードも収集する。
  const selector = '[class*="TalentAllEpisodeSection_episodeList"]';
  await page.waitForSelector(selector, { timeout: 15000 });
  const collectedItems = new Map();
  let stableRounds = 0;
  let previousSignature = '';
  for (let round = 0; round < 30; round += 1) {
    const rawItems = await page.evaluate(() => {
    // 新UIでは配信中エピソードのみを取得。旧UIの場合は従来の抽出を維持。
    const containers = Array.from(document.querySelectorAll('[class*="TalentAllEpisodeSection_episodeList"]'));
    const links = Array.from(new Set(containers.flatMap(root =>
      Array.from(root.querySelectorAll('a[href*="/episodes/"]'))
    )));

    return links.map((link, index) => {
      const href = link.getAttribute('href') || '';

      const card =
        link.closest('[class*="ContentPageCard_root"]') ||
        link.closest('[class*="EpisodeCard_root"]') ||
        link.closest('[class*="EpisodeListItem_container"]') ||
        link.closest('article') ||
        link.closest('li') ||
        link.closest('[class*="Episode"]') ||
        link.closest('[class*="Card"]') ||
        link.parentElement;

        const programTitle =
          card?.querySelector('[class*="ContentPageCard_subTitle"]')?.textContent ||
          link.querySelector('[class*="EpisodeListItem_title"]')?.textContent ||
          link.querySelector('[class*="EpisodeCard_seriesTitle"]')?.textContent ||
          link.querySelector('[class*="EpisodeCard_title"]')?.textContent ||
          link.querySelector('[class*="Title_root"]')?.textContent ||
          card?.querySelector('[class*="EpisodeListItem_title"]')?.textContent ||
          card?.querySelector('[class*="EpisodeCard_title"]')?.textContent ||
          card?.querySelector('[class*="Title_root"]')?.textContent ||
          '';
        
        const episodeTitle =
          card?.querySelector('[class*="ContentPageCard_title"]')?.textContent ||
          link.querySelector('[class*="EpisodeCard_subTitle"]')?.textContent ||
          link.querySelector('[class*="EpisodeListItem_subTitle"]')?.textContent ||
          link.querySelector('[class*="SubTitle_root"]')?.textContent ||
          card?.querySelector('[class*="EpisodeListItem_subTitle"]')?.textContent ||
          card?.querySelector('[class*="SubTitle_root"]')?.textContent ||
          '';

      const imageAlt =
        link.querySelector('img')?.getAttribute('alt') ||
        card?.querySelector('img')?.getAttribute('alt') ||
        '';

      const linkText = link.textContent || '';
      const cardText = card?.textContent || linkText;

      const seriesHref =
        card?.querySelector('a[href*="/series/"]')?.getAttribute('href') ||
        '';

      const subInfoTexts = Array.from(
        card?.querySelectorAll('[class*="ContentPageCard_subInfoText"], [class*="EpisodeListItem_subInfo"], [class*="subInfo"], [class*="SubInfo"], [class*="meta"], [class*="Meta"]') || []
      ).map((element) => element.textContent || '');

      return {
        href,
        index,
        programTitle,
        episodeTitle,
        imageAlt,
        linkText,
        cardText,
        seriesHref,
        subInfoTexts,
      };
    });
  });

    for (const item of rawItems) {
      const episodeId = extractEpisodeIdFromHref(item.href);
      if (!episodeId) throw new Error(`Invalid talent episode URL: ${item.href}`);
      const previous = collectedItems.get(episodeId);
      if (!previous || (!previous.seriesHref && item.seriesHref) || (!previous.episodeTitle && item.episodeTitle)) {
        collectedItems.set(episodeId, item);
      }
    }
    const state = await page.evaluate(() => {
      const root = document.scrollingElement || document.documentElement;
      const containers = Array.from(document.querySelectorAll('[class*="TalentAllEpisodeSection_episodeList"]'));
      const more = containers.some(container => Array.from(container.querySelectorAll('button, a')).some(el =>
        el.getClientRects().length && /^(もっと見る|さらに表示|続きを見る|すべて見る|全件表示)$/.test((el.textContent || '').trim())
      ));
      const loading = containers.some(container => container.querySelector('[aria-busy="true"], [role="progressbar"]'));
      const bottom = root.scrollTop + window.innerHeight >= root.scrollHeight - 4;
      window.scrollBy(0, Math.max(400, Math.floor(window.innerHeight * 0.8)));
      const countText = document.querySelector('[class*="TalentSubPageHeading_count"]')?.textContent || '';
       const match = countText.match(/全\s*([\d,]+)\s*本/);
       const expected = match ? Number(match[1].replace(/,/g, '')) : null;
       const end = Boolean(document.querySelector('[class*="TalentAllEpisodes_end"]'));
       return { bottom, more, loading, expected, end, height: root.scrollHeight };
    });
    const signature = `${collectedItems.size}:${state.height}:${state.expected}`;
    if (!state.loading && !state.more && state.expected !== null && state.expected > 0 && collectedItems.size === state.expected) {
      return { items: Array.from(collectedItems.values()), complete: true };
    }
    stableRounds = state.bottom && !state.loading && signature === previousSignature ? stableRounds + 1 : 0;
    previousSignature = signature;
    if (stableRounds >= 3) {
      // 「もっと見る」等の未展開一覧と原因不明の0件は不完全扱い。
      return { items: Array.from(collectedItems.values()), complete: !state.more && state.end && collectedItems.size > 0 && (state.expected === null || collectedItems.size === state.expected) };
    }
    await page.waitForTimeout(1200);
  }
  return { items: Array.from(collectedItems.values()), complete: false };
}

/**
 * エピソード詳細ページを最大2回まで読み込む。
 */
async function gotoEpisodePageWithRetry(page, episodeUrl) {
  const maxAttempts = 2;
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await page.goto(episodeUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 60000,
      });
      if (!response || !response.ok() || normalizeUrlWithoutParams(page.url()) !== normalizeUrlWithoutParams(episodeUrl)) {
        throw new Error(`Episode page request failed: ${episodeUrl} / status=${response?.status()}`);
      }

      return;
    } catch (error) {
      lastError = error;

      console.warn(
        `Episode page load failed (${attempt}/${maxAttempts}): ${episodeUrl}`,
        error.message
      );

      if (attempt < maxAttempts) {
        await page.waitForTimeout(3000);
      }
    }
  }

  throw lastError;
}

/**
 * 出演者検索結果だけではseries_urlが不足しやすいので、
 * episodeページへ入り、「番組TOPへ」リンクからseries_urlを補完する。
 */
async function captureEpisodeDetailFromEpisodePage(page, episodeUrl) {
  const normalizedEpisodeUrl = normalizeUrlWithoutParams(episodeUrl);

  await gotoEpisodePageWithRetry(page, normalizedEpisodeUrl);

  await page.waitForTimeout(1500);

  return page.evaluate(() => {
    const getMeta = (propertyOrName) => {
      return document
        .querySelector(`meta[property="${propertyOrName}"], meta[name="${propertyOrName}"]`)
        ?.getAttribute('content') || '';
    };

    const canonicalUrl =
      document.querySelector('link[rel="canonical"]')?.getAttribute('href') ||
      location.href;

    const ogTitle = getMeta('og:title');
    const pageTitle = document.title || '';

    const bodyText = document.body?.textContent || '';
    const htmlText = document.documentElement?.innerHTML || '';

    // episodeページ内の「番組TOPへ」リンク
    const seriesLinkFromEpisodeDescription =
      document
        .querySelector('a[class*="EpisodeDescription_seriesLink"][href*="/series/"]')
        ?.getAttribute('href') || '';

    const seriesLinkByText = Array.from(
      document.querySelectorAll('a[href*="/series/"]')
    ).find((link) => {
      return (link.textContent || '').includes('番組TOPへ');
    })?.getAttribute('href') || '';

    const seriesLinksFromAnchors = Array.from(
      document.querySelectorAll('a[href*="/series/"]')
    ).map((link) => link.getAttribute('href') || '');

    const seriesLinksFromHtml = Array.from(
      new Set(
        Array.from(
          htmlText.matchAll(/https?:\/\/tver\.jp\/series\/[^"'\\\s<>]+|\/series\/[^"'\\\s<>]+/g)
        ).map((match) => match[0])
      )
    );

    // episodeページ内の正式な番組名・エピソード名
    // 例:
    // <h2 class="EpisodeDescription_seriesTitle__...">アポロの歌</h2>
    // <h1 class="EpisodeDescription_title__...">EP.1...</h1>
    const episodeDescriptionSeriesTitle =
      document.querySelector('[class*="EpisodeDescription_seriesTitle"]')?.textContent ||
      '';

    const episodeDescriptionTitle =
      document.querySelector('[class*="EpisodeDescription_title"]')?.textContent ||
      '';

    const subInfoTexts = Array.from(
      document.querySelectorAll(
        '[class*="EpisodeDescription_metaDetail"], [class*="EpisodeDescription_broadcastDateLabel"], [class*="EpisodeDescription_endAtLabel"], [class*="subInfo"], [class*="SubInfo"], [class*="meta"], [class*="Meta"]'
      )
    ).map((element) => element.textContent || '');

    return {
      canonicalUrl,
      ogTitle,
      pageTitle,
      bodyText,
      htmlText,
      seriesLinkFromEpisodeDescription,
      seriesLinkByText,
      seriesLinks: [
        seriesLinkFromEpisodeDescription,
        seriesLinkByText,
        ...seriesLinksFromAnchors,
        ...seriesLinksFromHtml,
      ],
      episodeDescriptionSeriesTitle,
      episodeDescriptionTitle,
      subInfoTexts,
    };
  });
}

function pickFirstSeriesUrlFromDetail(detail) {
  const candidates = [
    detail.seriesLinkFromEpisodeDescription,
    detail.seriesLinkByText,
    ...(Array.isArray(detail.seriesLinks) ? detail.seriesLinks : []),
  ];

  const normalizedSeriesUrls = candidates
    .map((href) => toAbsoluteTverSeriesUrl(href))
    .filter(Boolean);

  const uniqueSeriesUrls = Array.from(new Set(normalizedSeriesUrls));

  return uniqueSeriesUrls[0] || '';
}

function pickBroadcastLabelFromTexts(texts, trustedCount = 0) {
  const normalizedTexts = Array.isArray(texts)
    ? texts.map(normalizeText)
    : [];

  for (const [index, text] of normalizedTexts.entries()) {
    const cleaned = cleanBroadcastLabel(text, index < trustedCount);

    if (isBroadcastLabel(cleaned)) {
      return cleaned;
    }
  }

  return normalizedTexts.find(isYearBroadcastLabel) || '';
}
function pickEndLabelFromTexts(texts) {
  const normalizedTexts = Array.isArray(texts)
    ? texts.map(normalizeText)
    : [];

  for (const text of normalizedTexts) {
    const cleaned = cleanEndLabel(text);

    if (cleaned) {
      return cleaned;
    }
  }

  return '';
}

function extractTitlePartsFromOgTitle(ogTitle, pageTitle) {
  const rawTitle = normalizeText(ogTitle || pageTitle);

  if (!rawTitle) {
    return {
      programTitle: '',
      episodeTitle: '',
    };
  }

  const withoutTver = rawTitle
    .replace(/\s*[-|｜]\s*TVer.*$/i, '')
    .replace(/\s*TVer.*$/i, '')
    .trim();

  const separators = [
    '｜',
    '|',
    ' - ',
    'ー',
    '〜',
  ];

  for (const separator of separators) {
    if (withoutTver.includes(separator)) {
      const parts = withoutTver
        .split(separator)
        .map((part) => normalizeText(part))
        .filter(Boolean);

      if (parts.length >= 2) {
        return {
          programTitle: parts[0],
          episodeTitle: parts.slice(1).join(' '),
        };
      }
    }
  }

  return {
    programTitle: '',
    episodeTitle: withoutTver,
  };
}

function pickProgramTitleFromSearchItem(item, detail) {
  // episodeページ内の正式な番組名を最優先
  const programTitleFromDetail = normalizeText(detail.episodeDescriptionSeriesTitle);

  if (programTitleFromDetail) {
    return programTitleFromDetail;
  }

  // 次にtalent検索カード上の番組名
  const programTitleFromSearch = normalizeText(item.programTitle);

  if (programTitleFromSearch) {
    return programTitleFromSearch;
  }

  // 画像altは番組名になっていることが多い
  const imageAlt = normalizeText(item.imageAlt);

  if (imageAlt) {
    return imageAlt;
  }

  // 最後の保険
  const titleParts = extractTitlePartsFromOgTitle(detail.ogTitle, detail.pageTitle);

  if (titleParts.programTitle) {
    return titleParts.programTitle;
  }

  return '';
}

function pickEpisodeTitleFromSearchItem(item, detail) {
  const programTitleFromDetail = normalizeText(detail.episodeDescriptionSeriesTitle);
  const programTitleFromSearch = normalizeText(item.programTitle);
  const programTitle = programTitleFromDetail || programTitleFromSearch;

  // episodeページ内の正式なエピソード名を最優先
  // 例:
  // <h1 class="EpisodeDescription_title__...">EP.1...</h1>
  const episodeTitleFromDetail = normalizeText(detail.episodeDescriptionTitle);

  if (
    episodeTitleFromDetail &&
    episodeTitleFromDetail !== programTitle &&
    !isInvalidEpisodeTitleText(episodeTitleFromDetail)
  ) {
    return episodeTitleFromDetail;
  }

  // 次にtalent検索カード上のサブタイトル
  const episodeTitleFromSearch = normalizeText(item.episodeTitle);

  if (
    episodeTitleFromSearch &&
    !isInvalidEpisodeTitleText(episodeTitleFromSearch)
  ) {
    return episodeTitleFromSearch;
  }
  const titleParts = extractTitlePartsFromOgTitle(detail.ogTitle, detail.pageTitle);

  if (
    titleParts.episodeTitle &&
    titleParts.episodeTitle !== programTitle &&
    !isInvalidEpisodeTitleText(titleParts.episodeTitle)
  ) {
    return titleParts.episodeTitle;
  }

  return '';
}

/**
 * 出演者検索で拾ったepisodeを詳細つきepisodeに変換する。
 */
async function enrichTalentSearchEpisode(page, item, talent, programsById) {
  const episodeUrl = toAbsoluteUrl(item.href);
  const episodeId = extractEpisodeIdFromHref(episodeUrl);

  if (!episodeId) {
    return null;
  }

  const detail = await captureEpisodeDetailFromEpisodePage(page, episodeUrl);

const canonicalEpisodeUrl = toAbsoluteTverEpisodeUrl(detail.canonicalUrl || episodeUrl);
const finalEpisodeUrl = canonicalEpisodeUrl || toAbsoluteTverEpisodeUrl(episodeUrl);

 const seriesUrlFromItem = toAbsoluteTverSeriesUrl(item.seriesHref || '');
const seriesUrlFromDetail = pickFirstSeriesUrlFromDetail(detail);

const seriesUrlCandidates = [
  seriesUrlFromDetail,
  seriesUrlFromItem,
]
  .filter(Boolean);

const seriesUrl = Array.from(new Set(seriesUrlCandidates))[0] || '';
const programId = extractProgramIdFromUrl(seriesUrl);

  if (!seriesUrl || !programId) {
    console.log({
      reason: 'series_url or program_id not found from talent episode',
      talent: talent.name,
      episodeUrl,
      episodeId,
      seriesUrlFromItem,
      seriesUrlFromDetail,
      seriesLinks: detail.seriesLinks,
      ogTitle: detail.ogTitle,
      pageTitle: detail.pageTitle,
    });
  }

  const textsForLabels = [
    ...(Array.isArray(item.subInfoTexts) ? item.subInfoTexts : []),
    ...(Array.isArray(detail.subInfoTexts) ? detail.subInfoTexts : []),
    item.cardText || '',
    detail.bodyText || '',
  ];

  const broadcastLabel = pickBroadcastLabelFromTexts(textsForLabels,
    (item.subInfoTexts?.length || 0) + (detail.subInfoTexts?.length || 0));
  const endLabel = pickEndLabelFromTexts(textsForLabels);

  const programTitle = pickProgramTitleFromSearchItem(item, detail);
  const episodeTitle = pickEpisodeTitleFromSearchItem(item, detail);

  // 放送日が確認できた場合、番組の放送時刻がなければ00:00を仮設定する。
  const masterProgram = programsById && programsById.get(programId);
  const programTime = masterProgram ? masterProgram.time : '';
  const startAt = isBroadcastLabel(broadcastLabel)
    ? buildStartAt(broadcastLabel, programTime)
    : '';
  const startAtText = isBroadcastLabel(broadcastLabel)
    ? buildStartAtText(broadcastLabel, programTime)
    : broadcastLabel;
  const appearanceType = masterProgram
    ? String(masterProgram.appearance_type || '').trim()
    : '';
  // regularの対象は番組ページで選択する。その他は出演者検索で見つけた回を対象にする。
  const isRankingTargetFromTalent = Boolean(programId) && appearanceType !== 'regular';

  return {
    source_type: 'talent_search',
    talent_name: talent.name,
    talent_url: talent.url,

    episode_id: episodeId,
    program_id: programId,
    program_title: programTitle,
    episode_title: episodeTitle,
    episode_url: finalEpisodeUrl,
    broadcast_label: broadcastLabel,
    start_at: startAt,
    start_at_text: startAtText,
    end_label: endLabel,
    end_at: parseEndAt(endLabel),
    end_flag: false,
    new_flag: isRankingTargetFromTalent,

    series_url: seriesUrl,
    members: '',
    memberFlags: createEmptyMemberFlags(),
  };
}

/**
 * talent_masterの出演者検索URLからepisodeを取得する。
 */
async function captureEpisodesForTalent(page, talent, programsById, talentFavorites) {
  const capture = await captureEpisodeLinksFromTalentSearchPage(page, talent, talentFavorites);
  const rawItems = capture.items;

  console.log(`  raw talent episodes: ${rawItems.length}; list complete: ${capture.complete}`);

  const episodes = [];
  let hasFailure = !capture.complete;

  for (const item of rawItems) {
    try {
      const episode = await enrichTalentSearchEpisode(page, item, talent, programsById);

      if (!episode) {
        hasFailure = true;
        continue;
      }

      if (
        !episode.episode_id ||
        !episode.program_id ||
        !episode.program_title ||
        !episode.episode_title ||
        !episode.episode_url ||
        !episode.series_url
      ) {
        console.log({
          reason: 'skip incomplete talent episode',
          talent: talent.name,
          episode,
        });
        hasFailure = true;
        continue;
      }

      episodes.push(episode);
    } catch (error) {
      hasFailure = true;
      console.error(`Failed talent episode detail: ${talent.name} / ${item.href}`);
      console.error(error);
    }
  }

  return {
    episodes,
    hasFailure,
  };
}

function collectTalentNamesFromEpisodes(episodes) {
  const names = [];
  const seen = new Set();

  episodes.forEach((episode) => {
    const candidates = [];

    if (episode.talent_name) {
      candidates.push(episode.talent_name);
    }

    if (episode.talentName) {
      candidates.push(episode.talentName);
    }

    if (Array.isArray(episode.talent_names)) {
      candidates.push(...episode.talent_names);
    }

    if (Array.isArray(episode.talentNames)) {
      candidates.push(...episode.talentNames);
    }

    if (Array.isArray(episode.detectedTalentNames)) {
      candidates.push(...episode.detectedTalentNames);
    }

    candidates.forEach((name) => {
      const text = String(name || '').trim();

      if (!text || seen.has(text)) {
        return;
      }

      seen.add(text);
      names.push(text);
    });
  });

  return names;
}

function mergeMemberFlags(episodes) {
  const merged = createEmptyMemberFlags();

  episodes.forEach((episode) => {
    const memberFlags = episode.memberFlags || {};

    Object.keys(merged).forEach((key) => {
      if (toBoolean(memberFlags[key])) {
        merged[key] = true;
      }
    });

    const members = String(episode.members || '')
      .replace(/\s+/g, '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);

    members.forEach((key) => {
      if (Object.prototype.hasOwnProperty.call(merged, key)) {
        merged[key] = true;
      }
    });
  });

  return merged;
}

function buildMembersText(memberFlags) {
  if (toBoolean(memberFlags.all)) {
    return 'all';
  }

  return [
    'sato',
    'kikuchi',
    'matsushima',
    'teranishi',
    'hara',
    'hashimoto',
    'inomata',
    'shinozuka',
  ].filter((key) => toBoolean(memberFlags[key])).join(',');
}

function firstNonEmpty(episodes, key) {
  for (const episode of episodes) {
    const value = episode[key];

    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return value;
    }
  }

  return '';
}

function hasSource(episode, sourceType) {
  const currentSourceType = String(episode.source_type || episode.sourceType || '').trim();

  if (currentSourceType === sourceType) {
    return true;
  }

  const sources = Array.isArray(episode.sources)
    ? episode.sources.map((source) => String(source || '').trim())
    : [];

  return sources.includes(sourceType);
}

function mergeEpisodeItemsBeforePost(items) {
  const programMasterItem = items.find((item) => {
    return hasSource(item, 'program_master');
  });

  const orderedItems = programMasterItem
    ? [programMasterItem, ...items.filter((item) => item !== programMasterItem)]
    : items;

  const memberFlags = mergeMemberFlags(items);
  const talentNames = collectTalentNamesFromEpisodes(items);

  const sources = Array.from(
    new Set(
      items
        .map((item) => String(item.source_type || item.sourceType || '').trim())
        .filter(Boolean)
    )
  );

  const merged = {
    source_type: sources.includes('program_master')
      ? 'program_master'
      : sources[0] || '',

    sources,
    talent_names: talentNames,

    program_id: firstNonEmpty(orderedItems, 'program_id'),
    episode_id: firstNonEmpty(orderedItems, 'episode_id'),
    program_title: firstNonEmpty(orderedItems, 'program_title'),
    episode_title: firstNonEmpty(orderedItems, 'episode_title'),
    episode_url: firstNonEmpty(orderedItems, 'episode_url'),
    broadcast_label: firstNonEmpty(orderedItems, 'broadcast_label'),
    start_at: firstNonEmpty(orderedItems, 'start_at'),
    start_at_text: firstNonEmpty(orderedItems, 'start_at_text'),
    end_label: firstNonEmpty(orderedItems, 'end_label'),
    end_at: firstNonEmpty(orderedItems, 'end_at'),
    end_flag: items.some((item) => toBoolean(item.end_flag)),
    new_flag: items.some((item) => toBoolean(item.new_flag)),
    series_url: firstNonEmpty(orderedItems, 'series_url'),

    memberFlags,
    members: buildMembersText(memberFlags),
  };

  return merged;
}

function mergeEpisodesBeforePost(episodes) {
  const grouped = new Map();

  episodes.forEach((episode) => {
    const episodeId = String(episode.episode_id || '').trim();

    if (!episodeId) {
      return;
    }

    if (!grouped.has(episodeId)) {
      grouped.set(episodeId, []);
    }

    grouped.get(episodeId).push(episode);
  });

  const mergedEpisodes = [];

  grouped.forEach((items) => {
    mergedEpisodes.push(mergeEpisodeItemsBeforePost(items));
  });

  return mergedEpisodes;
}

async function postEpisodesToGas({
  episodes,
  crawledSeriesUrls,
  noEpisodeSeriesUrls,
  searchedProgramUrls,
  programSearchCompleted,
  talentSearchCompleted,
  talentSearchEpisodes,
  talentFavorites,
  favoritesOnly = false,
}) {
  const response = await fetch(GAS_WEB_APP_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      token: GAS_WEB_APP_TOKEN,
      action: 'upsertEpisodes',
      episodes,
      crawledSeriesUrls,
      noEpisodeSeriesUrls,
      searchedProgramUrls,
      programSearchCompleted,
      talentSearchCompleted,

      // GAS側で出演確認・program_masterメンテにも使用する（episode配列とは別）。
      talentSearchEpisodes,
      talentFavorites,
      favoritesOnly,
    }),
  });

  const text = await response.text();

  let result;

  try {
    result = JSON.parse(text);
  } catch {
    throw new Error(`Invalid GAS response: ${text}`);
  }

  if (!result.ok) {
    throw new Error(`GAS error: ${JSON.stringify(result)}`);
  }

  return result;
}

/**
 * talent検索で見つけた未登録番組を、
 * 同一実行内の番組ページ取得対象へ追加する。
 *
 * members / memberFlags の決定はGASの責務。
 */
function buildProgramsForCrawl(basePrograms, talentEpisodes) {
  const programsByUrl = new Map();

  (basePrograms || []).forEach((program) => {
    const seriesUrl = normalizeUrlWithoutParams(program.url);

    if (!seriesUrl) {
      return;
    }

    programsByUrl.set(seriesUrl, program);
  });

  const discoveredByUrl = new Map();

  (talentEpisodes || []).forEach((episode) => {
    const seriesUrl = normalizeUrlWithoutParams(episode.series_url);
    const programTitle = normalizeText(episode.program_title);

    if (!seriesUrl || !programTitle) {
      return;
    }

    // 既存program_masterにある番組は、そのまま既存設定で番組ページを取得する。
    if (programsByUrl.has(seriesUrl)) {
      return;
    }

    if (!discoveredByUrl.has(seriesUrl)) {
      discoveredByUrl.set(seriesUrl, {
        url: seriesUrl,
        title: programTitle,
      });
    }
  });

  const discoveredPrograms = Array.from(
    discoveredByUrl.values()
  ).map((discovered) => {
    return {
      url: discovered.url,
      title: discovered.title,

      // 番組ページ取得用の暫定値。
      // 出演者情報の確定・program_master更新はGASだけで行う。
      active_flag: true,
      work_flag: true,
      rank_flag: false,
      appearance_type: 'guest',
      title_prefix_filter_flag: false,
      season_name: '本編',
      week: '',
      time: '',
      members: '',
      memberFlags: createEmptyMemberFlags(),

      _isNewTalentProgram: true,
    };
  });

  return [
    ...(basePrograms || []),
    ...discoveredPrograms,
  ];
}

async function main() {
  requireEnv('GAS_WEB_APP_URL', GAS_WEB_APP_URL);
  requireEnv('GAS_WEB_APP_TOKEN', GAS_WEB_APP_TOKEN);

  const programs = await fetchProgramsFromGas();
  const talents = await fetchTalentsFromGas();
  const programsById = new Map(programs
    .map((program) => [extractProgramIdFromUrl(program.url), program])
    .filter(([programId]) => Boolean(programId)));

  console.log(`Programs: ${programs.length}`);
  console.log(`Talents: ${talents.length}`);

  if (programs.length === 0 && talents.length === 0) {
    console.log('No active programs or talents found');
    return;
  }

  const browser = await chromium.launch({
    headless: true,
  });

  const page = await browser.newPage();

  // regular / semi_regularの番組ページ取得結果。
  const programPageEpisodes = [];

  // 全メンバーの出演者ページで検出した配信中エピソード。
  const talentSearchEpisodes = [];
  const talentFavorites = [];

  const crawledSeriesUrls = [];
  const noEpisodeSeriesUrls = [];

  // 既存program_masterだけを終了・active判定の対象にする。
  const searchedProgramUrls = programs
    .map((program) => normalizeUrlWithoutParams(program.url))
    .filter(Boolean);

  let programSearchCompleted = false;
  let successfulProgramCount = 0;
  let talentSearchCompleted = false;
  let talentSearchFailed = false;

  try {
    // 1. talent検索を先に実行する。
    for (const talent of talents) {
      try {
        console.log(`Capture talent: ${talent.name} / ${talent.url}`);

        const captureResult = await captureEpisodesForTalent(page, talent, programsById, talentFavorites);
        const episodes = captureResult.episodes || [];

        console.log(`  talent episodes: ${episodes.length}`);

        if (captureResult.hasFailure) {
          talentSearchFailed = true;
        }

        talentSearchEpisodes.push(...episodes);
      } catch (error) {
        talentSearchFailed = true;
        console.error(`Failed talent: ${talent.name} / ${talent.url}`);
        console.error(error);
      }
    }

    /*
     * 一部でもtalent検索が失敗した場合は、
     * GASで「今回検出されなかった」ことを根拠に
     * work_flagをFALSEへ更新しない。
     */
    // 出演者一覧が全件空になった場合はUI変更/取得異常の可能性があるため、
    // GAS側でゲストを一斉終了させない。
    talentSearchCompleted = !talentSearchFailed && talents.length > 0 && talentSearchEpisodes.length > 0;

    // 2. 番組ページはregular / semi_regularだけ巡回。
    // guestは出演者ページから直接取得し、番組ページを再巡回しない。
    const programsForCrawl = programs.filter((program) =>
      ['regular', 'semi_regular'].includes(String(program.appearance_type || '').trim())
    );
    console.log(`Regular/semi-regular programs for crawl: ${programsForCrawl.length}`);

    // 3. 番組ページからepisodeを取得する。
    for (const program of programsForCrawl) {
      try {
        console.log(`Capture program: ${program.title} / ${program.url}`);

        const captureResult = await captureEpisodesForProgram(page, program);
        successfulProgramCount += 1;
        const episodes = captureResult.episodes || [];

        console.log(`  raw episodes: ${captureResult.rawEpisodeCount}`);
        console.log(
          `  target raw episodes: ${captureResult.targetRawEpisodeCount}`
        );
        console.log(`  episodes: ${episodes.length}`);

        programPageEpisodes.push(...episodes);

        const normalizedProgramUrl = normalizeUrlWithoutParams(program.url);
        const isExistingProgram = !program._isNewTalentProgram;

        // 既存program_masterだけを既存episode終了判定の対象にする。
        if (isExistingProgram && episodes.length > 0) {
          crawledSeriesUrls.push(normalizedProgramUrl);
        }

        // 既存program_masterだけをactive_flag FALSE判定の対象にする。
        if (
          isExistingProgram &&
          captureResult.noEpisodesConfirmed === true
        ) {
          noEpisodeSeriesUrls.push(normalizedProgramUrl);
          // 配信中0件が明示された番組では、既存エピソードの終了判定も許可する。
          crawledSeriesUrls.push(normalizedProgramUrl);
        }
      } catch (error) {
        console.error(`Failed program: ${program.title} / ${program.url}`);
        console.error(error);
      }
    }

    if (programsForCrawl.length > 0 && successfulProgramCount === 0 && talentSearchEpisodes.length === 0) {
      if (talentFavorites.length) {
        await postEpisodesToGas({ talentFavorites, favoritesOnly: true });
      }
      throw new Error('All program page captures failed. Skipping episode POST to protect existing episode data.');
    }

    programSearchCompleted = true;

    // regular/semi_regular番組ページ + talent出演者ページの配信中回を
    // episode_idで統合する。guestはtalent検索由来のみでも送信する。
    // 番組ページのbroadcast_labelが空欄でもepisodeは除外しない。
    const episodesForPost = mergeEpisodesBeforePost([
      ...programPageEpisodes,
      ...talentSearchEpisodes,
    ]);

    console.log(
      `ProgramPageEpisodesBeforeMerge: ${programPageEpisodes.length}`
    );
    console.log(`MergedEpisodesForPost: ${episodesForPost.length}`);
    console.log(`TalentSearchEpisodesForPost: ${talentSearchEpisodes.length}`);
    console.log(`TalentSearchCompleted: ${talentSearchCompleted}`);

    const uniqueCrawledSeriesUrls = Array.from(
      new Set(crawledSeriesUrls)
    );

    const uniqueNoEpisodeSeriesUrls = Array.from(
      new Set(noEpisodeSeriesUrls)
    );

    console.log(JSON.stringify(episodesForPost, null, 2));

    const result = await postEpisodesToGas({
      episodes: episodesForPost,
      crawledSeriesUrls: uniqueCrawledSeriesUrls,
      noEpisodeSeriesUrls: uniqueNoEpisodeSeriesUrls,
      searchedProgramUrls,
      programSearchCompleted,
      talentSearchCompleted,
      talentSearchEpisodes,
      talentFavorites,
    });

    console.log(`TalentFavorites: ${talentFavorites.length}; saved: ${result.talentFavoritesSaved ?? 'not supported'}`);
    if (result.talentFavoritesError) console.warn(result.talentFavoritesError);
    console.log(`Total: ${result.total}`);
    console.log(`Appended: ${result.appended}`);
    console.log(`Updated: ${result.updated}`);
    console.log(`Ended: ${result.ended}`);

    if (result.appendedPrograms !== undefined) {
      console.log(`AppendedPrograms: ${result.appendedPrograms}`);
    }

    if (result.activatedPrograms !== undefined) {
      console.log(`ActivatedPrograms: ${result.activatedPrograms}`);
    }

    if (result.workActivatedPrograms !== undefined) {
      console.log(`WorkActivatedPrograms: ${result.workActivatedPrograms}`);
    }

    if (result.workDisabledPrograms !== undefined) {
      console.log(`WorkDisabledPrograms: ${result.workDisabledPrograms}`);
    }

    if (result.activeDisabledPrograms !== undefined) {
      console.log(`ActiveDisabledPrograms: ${result.activeDisabledPrograms}`);
    }

    if (result.memberUpdatedPrograms !== undefined) {
      console.log(`MemberUpdatedPrograms: ${result.memberUpdatedPrograms}`);
    }

    if (result.sentToTarget !== undefined) {
      console.log(`SentToTarget: ${result.sentToTarget}`);
    }

    if (result.updatedTargetExisting !== undefined) {
      console.log(`UpdatedTargetExisting: ${result.updatedTargetExisting}`);
    }

    if (result.skippedAlreadyExists !== undefined) {
      console.log(`SkippedAlreadyExists: ${result.skippedAlreadyExists}`);
    }

    if (result.skippedNotNew !== undefined) {
      console.log(`SkippedNotNew: ${result.skippedNotNew}`);
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

function isInvalidEpisodeTitleText(text) {
  const value = normalizeText(text);

  if (!value) {
    return true;
  }

  return value === 'カテゴリ' ||
    value === '配信中エピソード' ||
    value === 'すべて見る' ||
    value === '詳細を見る' ||
    value === '番組TOPへ' ||
    value === 'あとでみる' ||
    value === 'シェア' ||
    value === 'いいね登録' ||
    value === 'お気に入り登録' ||
    value.includes('見逃し無料配信') ||
    value.includes('TVer') ||
    value === 'ドラマ' ||
    value === 'バラエティ' ||
    value === 'アニメ' ||
    value === '報道・ドキュメンタリー' ||
    value === 'スポーツ';
}

function cleanBroadcastLabel(value, allowBareDate = false) {
  const text = normalizeForParse(value);
  if (!text) return '';

  // 終了予定・配信日を放送日として誤取得しない。
  const match = text.match(
    /(?:(\d{4})年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*[（(]([日月火水木金土])[）)])?\s*放送(?:分)?|(?:(\d{4})[/-])?(\d{1,2})[/-](\d{1,2})(?:\s*[（(]([日月火水木金土])[）)])?\s*放送(?:分)?/
  ) || (allowBareDate && !/配信|終了予定|公開|更新/.test(text) && text.length <= 40
    ? text.match(/^(?:(\d{4})年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*[（(]([日月火水木金土])[）)])?$|^(?:(\d{4})[/-])?(\d{1,2})[/-](\d{1,2})(?:\s*[（(]([日月火水木金土])[）)])?$/)
    : null);
  if (!match) return '';

  const year = match[1] || match[5] || '';
  const month = Number(match[2] || match[6]);
  const day = Number(match[3] || match[7]);
  const weekday = match[4] || match[8] || '';
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';

  return [year ? year + '年' : '', month + '月', day + '日', weekday ? '(' + weekday + ')' : '', '放送分'].join('');
}
