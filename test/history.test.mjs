import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,mkdir,readFile,readdir,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {childEnv} from './child-env.mjs';
import {createHistory,HISTORY_FIELDS,HISTORY_DEFAULTS} from '../dist/server/history.js';
import {makeServer,parseArgs,serverOptions} from '../dist/server/server.js';
import {createIndexer} from '../dist/server/indexer.js';
import {createOllamaQuotaAdapter} from '../dist/server/ollama-quota.js';

// PCC-002: durable local history with retention, and the server wiring that uses it. History is
// written only when a history object is injected; demo mode never touches one. Every value is
// synthetic and no test binds the default port or writes under the real home directory.
const T0=1760000000000,iso=ms=>new Date(ms).toISOString(),DAY=86400000;
const serverPath=fileURLToPath(new URL('../dist/server/cli.js',import.meta.url));
const v3=fileURLToPath(new URL('./fixtures/v3/',import.meta.url));
const run=(o={})=>({id:'fx-a',state:'running',agent:'data',project:'Example-Project',startedAt:iso(T0),updatedAt:iso(T0+1000),tokens:1,toolCount:1,turnCount:1,stepCount:1,model:'zai/glm-5.4',thinking:'high',stale:false,...o});
const lines=async file=>(await readFile(file,'utf8')).split('\n').filter(Boolean).map(l=>JSON.parse(l));
async function withDir(run){const dir=await mkdtemp(join(tmpdir(),'pcc-history-'));try{return await run(dir);}finally{await rm(dir,{recursive:true,force:true});}}
const request=(port,{method='GET',path='/',headers={}})=>new Promise((resolve,reject)=>{
 const req=http.request({host:'127.0.0.1',port,method,path,headers},res=>{let body='';res.on('data',d=>{body+=d;});res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body}));});
 req.on('error',reject);req.end();
});
async function withServer(options,run){const server=makeServer(options);await new Promise(r=>server.listen(0,'127.0.0.1',r));const {port,address}=server.address();try{return await run({port,address});}finally{await new Promise(r=>server.close(r));}}

test('history appends one sample per run and only when a trigger field changes',()=>withDir(async dir=>{
 let clock=T0;const h=createHistory({dir,now:()=>clock});await h.open();
 assert.equal(h.count,0);await assert.rejects(stat(join(dir,'history.jsonl')),{code:'ENOENT'});
 assert.equal(await h.record({runs:[run()]}),1);
 clock+=1000;
 assert.equal(await h.record({runs:[run({tokens:5,toolCount:2,turnCount:3,durationMs:9})]}),0);
 assert.equal(await h.record({runs:[]}),0);
 clock+=1000;
 assert.equal(await h.record({runs:[run({state:'completed',endedAt:iso(clock),tokens:7,toolCount:4})]}),1);
 clock+=1000;
 assert.equal(await h.record({runs:[run({state:'completed',endedAt:iso(clock-1000),model:'ollama/minimax-m3:cloud'})]}),1);
 const rows=await lines(join(dir,'history.jsonl'));
 assert.deepEqual([rows.length,h.count,rows.map(r=>r.state),rows.map(r=>r.at)],[3,3,['running','completed','completed'],[iso(T0),iso(T0+2000),iso(T0+3000)]]);
 assert.deepEqual([rows[1].tokens,rows[1].toolCount,rows[2].model,rows[2].tokens],[7,4,'ollama/minimax-m3:cloud',1]);assert.deepEqual(rows.map(r=>r.artifact),['present','present','present']);
 for(const row of rows){assert.deepEqual(Object.keys(row),[...HISTORY_FIELDS]);assert.equal(row.v,1);}
 assert.deepEqual(h.summary(),{enabled:true,recordCount:3,runCount:1,missingRunCount:0,retained:{days:30,maxRecords:20000}});
}));

test('history survives restart and replays the same report',()=>withDir(async dir=>{
 let clock=T0;const first=createHistory({dir,now:()=>clock});await first.open();
 await first.record({runs:[run(),run({id:'fx-b',state:'waiting'})]});
 clock+=5000;await first.record({runs:[run({state:'completed',endedAt:iso(clock)})]});
 await first.close();
 const second=createHistory({dir,now:()=>clock});const loaded=await second.open();
 assert.deepEqual(loaded,{loaded:3,corrupt:0,torn:0});
 assert.equal(second.count,3);
 assert.deepEqual(second.report(),first.report());
 const report=second.report();
 assert.deepEqual([report.contractVersion,report.enabled,report.runCount,report.runs.map(r=>r.id),report.runs[0].transitions,report.runs[0].sampleCount,report.runs[0].firstSeenAt,report.runs[0].lastSeenAt,report.retention],[2,true,2,['fx-a','fx-b'],[{at:iso(T0),state:'running'},{at:iso(T0+5000),state:'completed'}],2,iso(T0),iso(T0+5000),{days:30,maxRecords:20000}]);
}));

test('retention drops runs last seen before the window and compacts atomically',()=>withDir(async dir=>{
 let clock=T0;const h=createHistory({dir,days:30,sweepEveryMs:365*DAY,now:()=>clock});await h.open();
 await h.record({runs:[run({id:'fx-old'})]});
 clock+=40*DAY;
 await h.record({runs:[run({id:'fx-new'})]});
 assert.equal(h.count,2,'no automatic sweep inside the sweep interval');
 const result=await h.retain();
 assert.deepEqual(result,{kept:1,removed:1});
 assert.deepEqual([(await lines(join(dir,'history.jsonl'))).map(r=>r.runId),h.report().runs.map(r=>r.id),h.report().recordCount],[['fx-new'],['fx-new'],1]);
 assert.deepEqual((await readdir(dir)).sort(),['history.jsonl']);
 clock+=29*DAY;assert.deepEqual(await h.retain(),{kept:1,removed:0});
 clock+=2*DAY;assert.deepEqual(await h.retain(),{kept:0,removed:1});
 assert.deepEqual(await lines(join(dir,'history.jsonl')),[]);
}));

test('retention is applied on the normal record path: an expired run disappears without calling retain()',()=>withDir(async dir=>{
 let clock=T0;const h=createHistory({dir,days:30,now:()=>clock});assert.equal(HISTORY_DEFAULTS.sweepEveryMs,3600000);
 await h.open();
 await h.record({runs:[run({id:'fx-old'})]});
 clock+=31*DAY;
 assert.equal(await h.record({runs:[run({id:'fx-new'})]}),1);
 const ids=h.report().runs.map(r=>r.id),fileIds=(await lines(join(dir,'history.jsonl'))).map(r=>r.runId);
 assert.deepEqual([h.count,ids,fileIds],[1,['fx-new'],['fx-new']]);
 clock+=DAY;
 assert.equal(await h.record({runs:[run({id:'fx-new'})]}),0,'a run whose trigger fields did not change adds no record');
 assert.deepEqual((await readdir(dir)).sort(),['history.jsonl']);
 const reopened=createHistory({dir,days:30,now:()=>clock});await reopened.open();
 assert.deepEqual([reopened.count,(await reopened.retain()).removed],[1,0]);
}));

test('retention keeps the newest records when maxRecords is exceeded',()=>withDir(async dir=>{
 const h=createHistory({dir,maxRecords:100,now:()=>T0});await h.open();
 const many=Array.from({length:150},(_,i)=>run({id:'fx-'+String(i).padStart(3,'0'),tokens:i}));
 assert.equal(await h.record({runs:many}),150);
 const rows=await lines(join(dir,'history.jsonl'));
 assert.deepEqual([rows.length,h.count,h.report().runCount,rows[0].runId,rows.at(-1).runId],[100,100,100,'fx-050','fx-149']);
 assert.deepEqual((await readdir(dir)).sort(),['history.jsonl']);
 const reopened=createHistory({dir,maxRecords:100,now:()=>T0});await reopened.open();
 assert.equal(reopened.count,100);
}));

test('history persists only allowlisted fields: no summaries, paths, events, costs or unknown keys',()=>withDir(async dir=>{
 const h=createHistory({dir,now:()=>T0});await h.open();
 await h.record({runs:[run({summary:{status:'available',fields:{task:'PRIVATE-TASK'}},cost:{costUsd:1},events:[{type:'tool_execution_start',args:'PRIVATE-ARGS'}],sessionPath:'/sessions/example/x.jsonl',cwd:'/workspace/Example-Project',description:'PRIVATE-DESCRIPTION',acceptance:{status:'verified',evidenceStatus:'PRIVATE-EVIDENCE'},foo:'bar'})]});
 const text=await readFile(join(dir,'history.jsonl'),'utf8');
 for(const marker of ['PRIVATE','/sessions/','/workspace/','"events"','"cost"','"foo"','"summary"','args'])assert.ok(!text.includes(marker),`history must not contain ${marker}`);
 const [row]=await lines(join(dir,'history.jsonl'));
 assert.deepEqual(Object.keys(row),[...HISTORY_FIELDS]);
 assert.equal(row.acceptance,'verified');
}));

test('a torn trailing line is healed on open and never parsed',()=>withDir(async dir=>{
 await mkdir(dir,{recursive:true});
 const good=JSON.stringify({v:1,at:iso(T0),runId:'fx-a',artifact:'present',state:'running'})+'\n';
 await writeFile(join(dir,'history.jsonl'),good+good.slice(0,40));
 const h=createHistory({dir,now:()=>T0});
 assert.deepEqual(await h.open(),{loaded:1,corrupt:0,torn:1});
 assert.equal(h.count,1);
 const text=await readFile(join(dir,'history.jsonl'),'utf8');
 assert.ok(text.endsWith('\n'));assert.equal(text.split('\n').filter(Boolean).length,1);
 await writeFile(join(dir,'history.jsonl'),good+'not json\n'+good);
 const again=createHistory({dir,now:()=>T0});
 assert.deepEqual(await again.open(),{loaded:2,corrupt:1,torn:0});
}));

test('missing runs are recorded once without an invented state, and again when they return',()=>withDir(async dir=>{
 let clock=T0;const h=createHistory({dir,now:()=>clock});await h.open();
 await h.record({runs:[run({state:'running'})]});
 clock+=1000;
 assert.equal(await h.record({runs:[],missing:[{id:'fx-a',state:'completed'}]}),1);
 assert.equal(await h.record({runs:[],missing:['fx-a']}),0);
 assert.equal(await h.record({runs:[],missing:['fx-never-seen']}),0);
 const [report]=h.report().runs;
 assert.deepEqual([report.artifact,report.lastState,report.sampleCount,report.transitions,h.summary().missingRunCount],['missing','running',2,[{at:iso(T0),state:'running'}],1]);
 clock+=1000;
 assert.equal(await h.record({runs:[run({state:'running'})]}),1);
 assert.deepEqual([h.report().runs[0].artifact,h.report().runs[0].transitions.length,h.summary().missingRunCount],['present',1,0]);
}));

test('history options fail closed',()=>{
 assert.throws(()=>createHistory({}),/history directory required/);
 assert.throws(()=>createHistory({dir:'/nonexistent-pcc',days:0}),/Invalid history retention days/);
 assert.throws(()=>createHistory({dir:'/nonexistent-pcc',days:3651}),/Invalid history retention days/);
 assert.throws(()=>createHistory({dir:'/nonexistent-pcc',maxRecords:99}),/Invalid history max records/);
 assert.equal(HISTORY_DEFAULTS.days,30);assert.equal(HISTORY_DEFAULTS.maxRecords,20000);
});

test('GET /api/history is loopback-guarded, GET-only and matches an exact path',()=>withDir(async dir=>{
 const h=createHistory({dir,now:()=>T0});await h.open();
 await withServer({roots:[],history:h},async({port})=>{
  const host=`127.0.0.1:${port}`;
  const ok=await request(port,{path:'/api/history'});
  assert.equal(ok.status,200);assert.match(ok.headers['content-type'],/application\/json/);
  assert.deepEqual([JSON.parse(ok.body).mode,JSON.parse(ok.body).enabled,JSON.parse(ok.body).retention],['local',true,{days:30,maxRecords:20000}]);
  for(const headers of [{Host:`evil.example:${port}`},{Origin:'https://evil.example'},{'Sec-Fetch-Site':'cross-site'}])assert.equal((await request(port,{path:'/api/history',headers})).status,403);
  assert.equal((await request(port,{method:'POST',path:'/api/history'})).status,405);
  for(const path of ['/api/history?x=1','/api/history/','//api/history'])assert.equal((await request(port,{path})).status,404,path);
  assert.equal((await request(port,{path:'/api/history',headers:{Origin:`http://${host}`}})).status,200);
 });
}));

test('demo mode serves a labelled empty history and never touches its history object',async()=>{
 let calls=0;
 const spy=new Proxy({},{get:(t,k)=>k==='record'?async()=>{calls++;return 0;}:k==='report'?()=>{calls++;return {};}:k==='summary'?()=>{calls++;return {};}:()=>{calls++;}});
 await withServer({demoMode:true,history:spy},async({port})=>{
  const history=JSON.parse((await request(port,{path:'/api/history'})).body);
  assert.deepEqual([history.mode,history.enabled,history.retention,history.recordCount,history.runs],['demo',false,null,0,[]]);
  const snapshot=JSON.parse((await request(port,{path:'/api/snapshot'})).body);
  assert.equal(snapshot.mode,'demo');assert.equal('history'in snapshot,false);
 });
 assert.equal(calls,0,'demo mode never calls record, report or summary');
});

test('a live server built without a history never uses one; with one, the snapshot carries its summary and a failure is contained',async()=>{
 const empty=await mkdtemp(join(tmpdir(),'pcc-empty-'));
 try{
  await withServer({roots:[empty]},async({port})=>{
   const snapshot=JSON.parse((await request(port,{path:'/api/snapshot'})).body);
   assert.deepEqual([snapshot.mode,snapshot.contractVersion,'history'in snapshot,snapshot.diagnostics,snapshot.quota.status],['local',2,false,{roots:1,scanned:0,unreadable:0,statusless:0,limited:false,discovery:'configured',truncatedListings:0},'unavailable']);
   const history=JSON.parse((await request(port,{path:'/api/history'})).body);
   assert.deepEqual([history.mode,history.enabled,history.recordCount,history.runs],['local',false,0,[]]);
  });
  const recorded=[];
  const fake={record:async arg=>{recorded.push(arg);return 0;},summary:()=>({enabled:true,recordCount:0,runCount:0,missingRunCount:0,retained:{days:30,maxRecords:20000}}),report:()=>({mode:'local',enabled:true,runs:[]})};
  await withServer({roots:[empty],history:fake},async({port})=>{
   const snapshot=JSON.parse((await request(port,{path:'/api/snapshot'})).body);
   assert.deepEqual([snapshot.history.enabled,recorded],[true,[{runs:[],missing:[]}]]);
   assert.equal(JSON.parse((await request(port,{path:'/api/history'})).body).enabled,true);
  });
  const broken={record:async()=>{throw new Error('disk');},report:async()=>{throw new Error('disk');}};
  await withServer({roots:[empty],history:broken},async({port})=>{
   const snapshot=await request(port,{path:'/api/snapshot'});
   assert.equal(snapshot.status,200);assert.deepEqual(JSON.parse(snapshot.body).history,{enabled:false,error:'history-unavailable'});
   const history=await request(port,{path:'/api/history'});
   assert.equal(history.status,200);assert.equal(JSON.parse(history.body).error,'history-unavailable');
  });
 }finally{await rm(empty,{recursive:true,force:true});}
});

test('the live snapshot keeps v0.1 diagnostics and equals the indexer output for the fixture root',async()=>{
 const expected=await createIndexer({roots:[v3],quotaReader:createOllamaQuotaAdapter({})}).update();
 await withServer({roots:[v3]},async({port})=>{
  const snapshot=JSON.parse((await request(port,{path:'/api/snapshot'})).body);
  assert.deepEqual({...snapshot,collectedAt:null},{...expected,collectedAt:null});
  assert.equal(snapshot.runs.length,4);assert.deepEqual(snapshot.sessions,[]);
 });
});

test('CLI flags parse additively and fail closed',async()=>{
 const exec=promisify(execFile);
 const defaults=parseArgs([]);
 assert.deepEqual([defaults.port,defaults.roots,defaults.demo,defaults.dataDir,defaults.retentionDays,defaults.historyMaxRecords,defaults.summaries,defaults.sessionScan],[3461,[],false,null,30,20000,false,false]);
 assert.ok(defaults.sessionsRoot.endsWith('/.pi/agent/sessions')&&defaults.missionsRoot.endsWith('/.pi/agent/missions'));
 const full=parseArgs(['--root','/a','--root','/b','--port','4000','--demo','--data-dir','/d','--retention-days','7','--history-max-records','500','--summaries','--session-scan','--sessions-root','/s','--missions-root','/m']);
 assert.deepEqual([full.roots,full.port,full.demo,full.dataDir,full.retentionDays,full.historyMaxRecords,full.summaries,full.sessionScan,full.sessionsRoot,full.missionsRoot],[['/a','/b'],4000,true,'/d',7,500,true,true,'/s','/m']);
 for(const [args,message] of [[['--root'],'--root requires an async run directory'],[['--port','0'],'Invalid port'],[['--port','abc'],'Invalid port'],[['--port'],'Invalid port'],[['--nope'],'Unknown option: --nope'],[['--retention-days','abc'],'Invalid --retention-days'],[['--retention-days','0'],'Invalid --retention-days'],[['--history-max-records','99'],'Invalid --history-max-records'],[['--data-dir'],'--data-dir requires a value']])assert.throws(()=>parseArgs(args),new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$'),args.join(' '));
 await assert.rejects(exec(process.execPath,[serverPath,'--port','3499','--retention-days','abc'],{env:childEnv()}),error=>error.code!==0&&/Invalid --retention-days/.test(error.stderr));
});

test('CLI options reach the server under the right names: --demo stays demo',()=>{
 const demo=serverOptions(parseArgs(['--demo','--data-dir','/d','--port','3499','--root','/a','--summaries','--session-scan','--sessions-root','/s','--missions-root','/m']));
 assert.deepEqual(demo,{demoMode:true,roots:['/a'],sessionsRoot:'/s',missionsRoot:'/m',summaries:true,sessionScan:true});
 const live=serverOptions(parseArgs(['--sessions-root','/s2']));
 assert.deepEqual([live.demoMode,live.roots,live.sessionsRoot,live.missionsRoot.endsWith('/missions'),live.summaries,live.sessionScan],[false,undefined,'/s2',true,false,false]);
 assert.equal('port'in live,false);assert.equal('dataDir'in live,false);
});

const freePort=()=>new Promise(resolve=>{const probe=http.createServer();probe.listen(0,'127.0.0.1',()=>{const {port}=probe.address();probe.close(()=>resolve(port));});});
async function untilReady(child,port,path){let body=null;for(let i=0;i<40&&!body;i++){await new Promise(r=>setTimeout(r,150));if(child.exitCode!==null)break;body=await fetch(`http://127.0.0.1:${port}${path}`).then(r=>r.json()).catch(()=>null);}return body;}

test('the CLI --demo process serves the demo snapshot and history and never creates its data directory',async()=>withDir(async dir=>{
 const port=await freePort(),data=join(dir,'nested','data');
 const child=spawn(process.execPath,[serverPath,'--demo','--port',String(port),'--data-dir',data],{stdio:['ignore','pipe','pipe'],env:childEnv()});
 let stderr='';child.stderr.on('data',d=>{stderr+=d;});
 try{
  const snapshot=await untilReady(child,port,'/api/snapshot');
  assert.ok(snapshot,'demo process answers');
  assert.equal(snapshot.mode,'demo');assert.ok(Array.isArray(snapshot.runs)&&snapshot.runs.length>0);assert.equal(snapshot.quota.source,'demo');assert.equal('history'in snapshot,false);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/history`).then(r=>r.json())).mode,'demo');
  assert.doesNotMatch(stderr,/History unavailable/,'demo mode opens no history');
  await assert.rejects(stat(data),{code:'ENOENT'},'demo mode never creates its data directory');
 }finally{child.kill('SIGTERM');await new Promise(r=>child.once('exit',r));}
}));

// PCC-009: the live-mode child is spawned without OLLAMA_API_KEY (childEnv), so this test never contacts the balance endpoint even when the developer shell holds the key.
test('the CLI live server keeps its history under the default data directory of HOME',()=>withDir(async dir=>{
 const port=await freePort(),home=join(dir,'nested','home'),data=join(home,'.pi-control-center');
 const child=spawn(process.execPath,[serverPath,'--port',String(port),'--root',join(dir,'empty-runs'),'--sessions-root',join(dir,'no-sessions'),'--missions-root',join(dir,'no-missions')],{stdio:['ignore','pipe','pipe'],env:childEnv({HOME:home})});
 try{
  const history=await untilReady(child,port,'/api/history');
  assert.ok(history,'live process answers');
  const snapshot=await untilReady(child,port,'/api/snapshot');
  assert.ok(snapshot,'live process serves /api/snapshot');
  assert.equal(snapshot.mode,'local');
  assert.deepEqual([snapshot.quota.status,snapshot.quota.reason,snapshot.quota.httpStatus,snapshot.quota.checkedAt,snapshot.quota.retryAt,snapshot.quota.sessionUsedPercent,snapshot.quota.weeklyUsedPercent,snapshot.quota.purchasedCreditUsd],['unavailable','key-not-set',null,null,null,null,null,null],'PCC-009: the live-mode child receives no OLLAMA_API_KEY, so it makes no balance request and reports key-not-set with no numbers');
  assert.equal(/sentinel/i.test(JSON.stringify(snapshot)),false,'a sentinel key exported in the shell never reaches a spawned snapshot');
  assert.deepEqual([history.mode,history.enabled,history.retention],['local',true,{days:30,maxRecords:20000}]);
  assert.equal(((await stat(data)).mode&0o777).toString(8),'700');
 }finally{child.kill('SIGTERM');await new Promise(r=>child.once('exit',r));}
}));

