"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseArticle, period, articleLinks } = require("../scripts/capture-lawson-onair");

const url = "https://www.lawson.co.jp/lab/cshotstation/art/1234567_7551.html";
const sec = (heading, ...paragraphs) => ({ heading, blocks: paragraphs.map(p => ({ paragraphs: [p] })) });
function fixture() {
  return { title: "ローソンCSほっとステーション 放送内容（2026/12/29～2027/1/4）", sections: [
    sec("今週のオンエア楽曲 2026年12月29日(火)～2027年1月4日(月)",
      "timelesz ／ テスト曲A　※1/2(土)までの放送です。\n1月1日発売", "作品紹介です。", "別のグループ ／ 曲A", "商品紹介のみ"),
    sec("CSほっとステーション リクエストショー 2026年12月29日(火)～2027年1月4日(月)放送分\n（毎日 10:02～、21:02～）",
      "12月29日(火)\nAさんのリクエスト timelesz ／ テスト曲B\nBさんのリクエスト TIMELESZ ／ テスト曲B\n12月30日(水)\nXさんのリクエスト 別のグループ ／ テスト\n12月31日(木)\nXさんのリクエスト 別のグループ ／ テスト\n1月1日(金)\nXさんのリクエスト ｔｉｍｅｌｅｓｚ ／ テスト曲C\n1月2日(土)\nXさんのリクエスト 別のグループ ／ テスト\n1月3日(日)\nXさんのリクエスト 別のグループ ／ テスト\n1月4日(月)\nお休みです。"),
    sec("ローソンクルーリクエストショー 2027年1月1日(金)～1月7日(木)放送分\n（毎日 8:17～、14:16～、18:16～、26:13～）",
      "2027年1月度テーマ「希望」\nCさんのリクエスト timelesz ／ テスト曲D\nDさんのリクエスト 別のグループ ／ テスト"),
    sec("深夜のJ-POP放送リスト 2026年12月28日(月)～2027年1月3日(日)放送分\n（毎日 0:00～3:00まで放送）", "timelesz「テスト曲E」\nNot timelesz「テスト曲F」")
  ] };
}

test("four sections, exact artist, year rollover, alternate timing and duplicates", () => {
  const parsed = parseArticle(fixture(), url);
  assert.equal(parsed.items.length, 5);
  const [regular, req, req2, crew, night] = parsed.items;
  assert.equal(regular.broadcast_to, "2027-01-02");
  assert.equal(regular.song_name, "テスト曲A");
  assert.equal(req.broadcast_from, "2026-12-29");
  assert.equal(req.listing_count, 2);
  assert.equal(req2.broadcast_from, "2027-01-01");
  assert.equal(req2.broadcast_to, "2027-01-01");
  assert.equal(crew.broadcast_to, "2027-01-07");
  assert.match(crew.note, /未発表/);
  assert.equal(night.broadcast_from, "2026-12-28");
  assert.equal(night.broadcast_to, "2027-01-03");
  assert.equal(new Set(parsed.items.map(x => x.record_key)).size, 5);
  assert.deepEqual(parseArticle(fixture(), url), parsed);
});

test("zero matches are valid when all sections parse", () => {
  const dom = fixture();
  for (const s of dom.sections) for (const b of s.blocks) b.paragraphs = b.paragraphs.map(p => p.replace(/timelesz|ｔｉｍｅｌｅｓｚ/gi, "DifferentArtist"));
  assert.equal(parseArticle(dom, url).items.length, 0);
});

test("missing section and partial dates fail closed", () => {
  const dom = fixture(); dom.sections.pop();
  assert.throws(() => parseArticle(dom, url), /missing/);
  const partial = fixture();
  partial.sections[1].blocks[0].paragraphs[0] = partial.sections[1].blocks[0].paragraphs[0].replace(/1月3日\(日\)\nXさんのリクエスト 別のグループ ／ テスト\n/, "");
  assert.throws(() => parseArticle(partial, url), /Incomplete/);
});

test("article discovery is filtered and sorted", () => {
  const rows = articleLinks([
    {url, text: "放送内容（2026/12/22～2026/12/28）"},
    {url: url.replace("1234567", "1234568"), text: "放送内容（2026/12/29～2027/1/4）"},
    {url: "https://example.org/lab/cshotstation/art/1_2.html", text: "放送内容（2027/1/5～2027/1/11）"},
    {url: url.replace("1234567", "1234569"), text: "リクエスト募集中！"}
  ]);
  assert.equal(rows.length, 2);
  assert.match(rows[0].url, /1234568/);
  assert.equal(new Date(period("2026年12月29日(火)～1月4日(月)").end).toISOString().slice(0,10), "2027-01-04");
});
