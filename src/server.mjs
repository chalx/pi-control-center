#!/usr/bin/env node
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {createIndexer} from './indexer.mjs';
import {CONTRACT_VERSION} from './contract.mjs';
import {createHistory,HISTORY_DEFAULTS} from './history.mjs';
import {demo} from './demo.mjs';
const assets={'/':['index.html','text/html; charset=utf-8'],'/app.js':['app.js','text/javascript; charset=utf-8'],'/style.css':['style.css','text/css; charset=utf-8']};
const agentDir=()=>join(homedir(),'.pi','agent');
const emptyHistory=mode=>({mode,contractVersion:CONTRACT_VERSION,enabled:false,retention:null,recordCount:0,runCount:0,missingRunCount:0,runs:[]});

// CLI flags. v0.1 flags and their messages are unchanged; the rest is additive.
export function parseArgs(args){
 const options={port:3461,roots:[],demo:false,dataDir:null,retentionDays:HISTORY_DEFAULTS.days,historyMaxRecords:HISTORY_DEFAULTS.maxRecords,summaries:false,sessionScan:false,sessionsRoot:join(agentDir(),'sessions'),missionsRoot:join(agentDir(),'missions')};
 let i=0;
 const value=flag=>{if(!args[i+1])throw Error(flag+' requires a value');return args[++i];};
 const integer=(flag,min,max)=>{const v=Number(value(flag));if(!Number.isInteger(v)||v<min||v>max)throw Error('Invalid '+flag);return v;};
 for(;i<args.length;i++){
  const flag=args[i];
  if(flag==='--root'){if(!args[i+1])throw Error('--root requires an async run directory');options.roots.push(args[++i]);}
  else if(flag==='--port'){if(!args[i+1])throw Error('Invalid port');const v=Number(args[++i]);if(!Number.isInteger(v)||v<1||v>65535)throw Error('Invalid port');options.port=v;}
  else if(flag==='--demo')options.demo=true;
  else if(flag==='--data-dir')options.dataDir=value(flag);
  else if(flag==='--sessions-root')options.sessionsRoot=value(flag);
  else if(flag==='--missions-root')options.missionsRoot=value(flag);
  else if(flag==='--retention-days')options.retentionDays=integer(flag,1,3650);
  else if(flag==='--history-max-records')options.historyMaxRecords=integer(flag,100,1000000);
  else if(flag==='--summaries')options.summaries=true;
  else if(flag==='--session-scan')options.sessionScan=true;
  else throw Error('Unknown option: '+flag);
 }
 return options;
}

// The CLI option names map explicitly onto makeServer's options; nothing is spread blindly.
export function serverOptions(options){
 return {demoMode:options.demo,roots:options.roots.length?options.roots:undefined,sessionsRoot:options.sessionsRoot,missionsRoot:options.missionsRoot,summaries:options.summaries,sessionScan:options.sessionScan};
}

// Live mode reads through the indexer. History is touched only when a history object is injected
// (the CLI main passes one outside demo mode), so tests and embedders never write to disk. Demo
// mode never reads real artifacts or history.
export function makeServer({demoMode=false,roots,collector,history=null,sessionsRoot=null,missionsRoot=null,summaries=false,sessionScan=false,limits,now=Date.now}={}){
 let cache=null,pending=null,indexer=null;
 const collect=collector?()=>collector({roots}):async()=>{
  indexer??=createIndexer({roots,sessionsRoot,missionsRoot,summaries,sessionScan,limits,now});
  const data=await indexer.update();
  if(history){
   try{await history.record({runs:data.runs,missing:data.index.missing});data.history=history.summary();}
   catch{data.history={enabled:false,error:'history-unavailable'};}
  }
  return data;
 };
 async function snapshot(){
  if(demoMode)return demo();
  if(cache&&Date.now()-cache.time<1500)return cache.data;
  if(!pending)pending=collect().then(data=>{cache={time:Date.now(),data};return data;}).finally(()=>pending=null);
  return pending;
 }
 return http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  const port=res.socket?.localPort;const host=req.headers.host;
  if(![`127.0.0.1:${port}`,`localhost:${port}`].includes(host)||req.headers['sec-fetch-site']==='cross-site'||(req.headers.origin&&req.headers.origin!==`http://${host}`)){res.writeHead(403);return res.end('Forbidden');}
  if(req.method!=='GET'){res.writeHead(405);return res.end('Read-only');}
  try{
   if(req.url==='/api/snapshot'){res.setHeader('Content-Type','application/json; charset=utf-8');return res.end(JSON.stringify(await snapshot()));}
   if(req.url==='/api/history'){
    res.setHeader('Content-Type','application/json; charset=utf-8');
    if(demoMode)return res.end(JSON.stringify(emptyHistory('demo')));
    if(!history)return res.end(JSON.stringify(emptyHistory('local')));
    let report;try{report=await history.report();}catch{report={...emptyHistory('local'),error:'history-unavailable'};}
    return res.end(JSON.stringify(report));
   }
   const asset=assets[req.url];
   if(!asset){res.writeHead(404);return res.end('Not found');}
   res.setHeader('Content-Type',asset[1]);res.end(await readFile(fileURLToPath(new URL('../web/'+asset[0],import.meta.url))));
  }catch{res.writeHead(503);res.end('Collector unavailable');}
 });
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const options=parseArgs(process.argv.slice(2));
 let history=null;
 if(!options.demo){
  try{history=createHistory({dir:options.dataDir??join(homedir(),'.pi-control-center'),days:options.retentionDays,maxRecords:options.historyMaxRecords});await history.open();}
  catch(error){history=null;console.error('History unavailable: '+(error?.code??'unavailable'));}
 }
 const server=makeServer({...serverOptions(options),history});
 server.listen(options.port,'127.0.0.1',()=>console.log(`Pi Control Center: http://127.0.0.1:${options.port} (${options.demo?'demo':'local read-only'})`));
}
