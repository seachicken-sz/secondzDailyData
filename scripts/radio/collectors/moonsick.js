'use strict';
const {openPage}=require('../../common/browser');
const {normalize}=require('../normalize');
const BASE='https://moonsick.jp/onair-songs';
const HOURS=48;
const jstMinute=ms=>new Date(ms+9*3600000).toISOString().slice(0,16);
const stationKey=s=>normalize(s).toLowerCase().replace(/\s+/g,'');
function queryWindow(now=new Date()) {
  const end=Math.floor(now.getTime()/60000)*60000;
  const start=end-HOURS*3600000;
  const url=new URL(BASE);
  url.searchParams.set('from',jstMinute(start));
  url.searchParams.set('until',jstMinute(end));
  url.searchParams.set('artist','timelesz');
  return {url:url.href,start,end};
}
// Only inspect the visible search results and form, never embedded/private APIs.
function readPage(){
  const clean=s=>String(s||'').replace(/\s+/g,' ').trim();
  const countTexts=[...document.querySelectorAll('p')].map(e=>clean(e.textContent)).filter(s=>/^検索結果\s*[\d,]+件$/.test(s));
  const list=[...document.querySelectorAll('ul')].filter(ul=>[...ul.children].some(li=>li.tagName==='LI'&&li.querySelector(':scope > h2')));
  const rows=list.flatMap(ul=>[...ul.children].filter(li=>li.tagName==='LI').map(li=>{
    const ps=[...li.querySelectorAll(':scope > p')];
    const heading=[...ps[0]?.childNodes||[]].filter(n=>n.nodeType===3).map(n=>n.textContent).join(' ');
    return {heading:clean(heading),song:clean(li.querySelector(':scope > h2')?.textContent),artist:clean(ps[1]?.textContent),program:clean(li.querySelector('a[href*="/program/"]')?.textContent||ps[2]?.textContent),detail:clean(li.innerText)};
  }));
  const next=[...document.querySelectorAll('a[href]')].filter(a=>/^次の\s*\d+件$|^次へ$/.test(clean(a.textContent))||a.rel==='next').map(a=>a.href);
  const form={from:document.querySelector('#song-from')?.value,until:document.querySelector('#song-until')?.value,artist:document.querySelector('#song-artist')?.value,station:document.querySelector('#song-station')?.value};
  const stations=[...document.querySelectorAll('#song-station option')].filter(o=>o.value).map(o=>({sid:o.value,name:clean(o.textContent)}));
  return {countTexts,rows,next:[...new Set(next)],form,stations};
}
function normalizeRow(row,window){
  if(normalize(row.artist).toLowerCase()!=='timelesz')return {skip:'other artist'};
  if(!row.song)throw Error('Missing song title');
  // Program-window-derived records have no exact play time: never fabricate share URLs.
  const m=normalize(row.heading).match(/^(\d{4})\/(\d{2})\/(\d{2}) ([0-2]\d):([0-5]\d)(?:\:([0-5]\d))?\s*\(日本時間\)\s*・\s*(.+)$/);
  if(!m||+m[4]>23||/放送枠|放送時刻不明|番組説明由来/.test(row.detail||''))return {skip:'no exact timestamp'};
  const ms=Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]||'00'}+09:00`);
  if(!Number.isFinite(ms)||ms<window.start||ms>window.end)throw Error('Result lies outside the requested window');
  return {station:stationKey(m[7]),target_date:`${m[1]}-${m[2]}-${m[3]}`,item:{artist_name:'timelesz',song_name:normalize(row.song),program_name:normalize(row.program),onair_at:new Date(ms).toISOString()}};
}
function validatedPage(snapshot,window,expected){
  const u=new URL(window.url);const form=snapshot.form;
  if(form.from!==u.searchParams.get('from')||form.until!==u.searchParams.get('until')||normalize(form.artist).toLowerCase()!=='timelesz'||form.station!=='')throw Error('Moonsick search filters not confirmed');
  if(snapshot.countTexts.length!==1||snapshot.next.length>1||!snapshot.stations.length)throw Error('Unverified Moonsick search result');
  const total=Number(snapshot.countTexts[0].match(/[\d,]+/)[0].replace(/,/g,''));
  if(!Number.isSafeInteger(total)||total<0||(expected!==undefined&&expected!==total)||snapshot.rows.length>total||(!snapshot.rows.length&&total>0))throw Error('Moonsick count changed or cards missing');
  return total;
}
async function collect(page,now=new Date()){
  const window=queryWindow(now);const startUrl=new URL(window.url);let url=window.url,total,seen=0,records=[],skips=[],stations;const visited=new Set();
  for(let i=0;i<20;i++){
    if(visited.has(url))throw Error('Moonsick pagination loop');visited.add(url);
    await openPage(page,url);
    const current=new URL(page.url());
    if(current.pathname!==startUrl.pathname||['from','until','artist'].some(k=>current.searchParams.get(k)!==startUrl.searchParams.get(k)))throw Error('Unexpected Moonsick result URL');
    const data=await page.evaluate(readPage);
    total=validatedPage(data,window,total);seen+=data.rows.length;
    if(!stations)stations=data.stations;
    for(const row of data.rows){const entry=normalizeRow(row,window);if(entry.skip)skips.push(entry.skip);else records.push(entry);}
    if(seen===total){if(data.next.length)throw Error('Unexpected pagination after final row');return {window,records,skips,stations,total};}
    if(seen>total||data.next.length!==1)throw Error('Moonsick pagination incomplete');
    const next=new URL(data.next[0]);
    if(next.origin!==startUrl.origin||next.pathname!==startUrl.pathname||['from','until','artist'].some(k=>next.searchParams.get(k)!==startUrl.searchParams.get(k)))throw Error('Unsafe or mismatched pagination URL');
    url=next.href;await page.waitForTimeout(4000);
  }
  throw Error('Moonsick pagination limit reached');
}
module.exports={BASE,queryWindow,readPage,normalizeRow,stationKey,validatedPage,collect};
