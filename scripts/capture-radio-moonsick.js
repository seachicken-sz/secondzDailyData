'use strict';
const fs=require('node:fs');
const {callGas}=require('./common/gas');
const {openBrowser}=require('./common/browser');
const {collect, stationKey, BASE}=require('./radio/collectors/moonsick');
const gas=(action,extra={})=>callGas(process.env.RADIO_WEB_APP_URL,process.env.RADIO_SYNC_TOKEN,action,extra);
const RECOVERY='radio-recovery/moonsick/pending.json';
const checkpoint=entries=>{fs.mkdirSync('radio-recovery/moonsick',{recursive:true,mode:0o700});fs.writeFileSync(RECOVERY+'.tmp',JSON.stringify({version:1,entries}),{mode:0o600});fs.renameSync(RECOVERY+'.tmp',RECOVERY);};
function makeEntries(result,mapping,run){
  const available=new Map(result.stations.map(s=>[stationKey(s.name),String(s.sid)]));
  const stations=new Map();const used=new Set();
  for(const s of mapping){const key=stationKey(s.station_name);if(!s.station_id||!key||used.has(s.station_id)||stations.has(key))throw Error('Duplicate/invalid station mapping');used.add(s.station_id);if(available.get(key)!==String(s.radiko_sid)){console.warn('Unavailable or changed station mapping:',s.station_name);continue;}stations.set(key,s);}
  if(!stations.size)throw Error('No Moonsick station mapping verified');
  const groups=new Map();
  // One log per station/date with real hits. No synthetic plays or unverified zero-day claims.
  for(const r of result.records){const s=stations.get(r.station);if(!s){console.warn('Unmapped or disabled station:',r.station);continue;}const key=s.station_id+'|'+r.target_date;const entry=groups.get(key)||{...run,station_id:s.station_id,target_date:r.target_date,source:'moonsick',source_url:BASE,fetched_count:0,items:[]};
    entry.fetched_count++;if(!entry.items.some(i=>i.onair_at===r.item.onair_at&&i.song_name===r.item.song_name))entry.items.push(r.item);groups.set(key,entry);
  }
  return [...groups.values()];
}
async function sync(entries){
  let pending=entries.slice();checkpoint(pending);
  const failed=[];
  while(pending.length){const batch=pending.slice(0,50);let response;
    for(let i=0;i<3;i++)try{response=await gas('upsertOnairBatch',{entries:batch});break;}catch(e){if(i===2||!(['TimeoutError','AbortError'].includes(e.name)||e.message==='fetch failed'||/^GAS HTTP (408|429|5\d\d)$/.test(e.message)))throw e;await new Promise(r=>setTimeout(r,2000*2**i));}
    if(!Array.isArray(response.results)||response.results.length!==batch.length||response.results.some((r,i)=>r.station_id!==batch[i].station_id||r.target_date!==batch[i].target_date||typeof r.ok!=='boolean'))throw Error('Invalid GAS batch response');
    response.results.forEach((r,i)=>{console.log('SYNC',r.station_id,r.target_date,r.ok?'ok':'failed',r.added??'',r.error??'');if(!r.ok)failed.push(batch[i]);});
    pending=pending.slice(batch.length);checkpoint([...failed,...pending]);
  }
  if(failed.length)throw Error(`${failed.length} pending sync failures`);
  fs.rmSync(RECOVERY,{force:true});
}
async function main(){
  const config=await gas('list');
  if(config.moonsick_version!==1||config.batch_version!==1||!Array.isArray(config.moonsick_stations)||!config.moonsick_stations.length)throw Error('GAS Moonsick support not deployed. Update GAS and run setupMoonsickStations first.');
  if(process.argv[2]==='--resume'){const data=JSON.parse(fs.readFileSync(process.argv[3],'utf8'));if(data.version!==1||!Array.isArray(data.entries))throw Error('Invalid recovery JSON');await sync(data.entries);return;}
  const run={run_id:process.env.GITHUB_RUN_ID?`${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}-moonsick`:crypto.randomUUID(),run_url:process.env.GITHUB_RUN_ID?`https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`:''};
  const {browser,context}=await openBrowser();let result;
  try{const page=await context.newPage();result=await collect(page);}finally{await browser.close();}
  const entries=makeEntries(result,config.moonsick_stations,run);
  console.log('MOONSICK',result.window.url,'hits=',result.total,'exact=',result.records.length,'skipped=',result.skips.length,'station/date groups=',entries.length);
  if(result.skips.length)console.warn('Skipped records:',result.skips);
  if(process.argv.includes('--dry-run')){console.log('Dry run; no GAS writes.');return;}
  if(entries.length)await sync(entries);
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={makeEntries};
