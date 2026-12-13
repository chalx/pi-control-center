// Versioned normalized contracts (contractVersion 2) for Pi Control Center.
// Pure functions: artifact JSON in, allowlisted normalized metadata out. Nothing here reads a file,
// returns a path, or returns text from a prompt, tool payload or transcript. Sources, null rules and
// what is withheld are documented in docs/ARTIFACTS.md. A missing or malformed value becomes null
// with a reason from REASONS, never a guess; state is never derived from text.
import {basename} from 'node:path';
import {normalizeRun,safeId,safeLabel,num,tok,date,state} from './collector.mjs';

export const CONTRACT_VERSION=2;
// Why a related record is absent from a snapshot. A non-null reason always accompanies a null field.
export const REASONS=Object.freeze({
 parent:['no-parent-recorded','parent-not-in-live-set'],
 mission:['no-mission-pointer','mission-pointer-outside-root','mission-unreadable','mission-invalid','mission-not-found'],
 session:['no-session-id','session-id-not-uuid-form','session-outside-root','session-unreadable','session-not-found','session-link-mismatch'],
 childSession:['no-child-session-file','child-session-outside-root','child-session-not-found','child-session-unreadable','child-header-invalid','parent-session-not-uuid-form']
});
// Pi names a session file `<timestamp>_<uuid>.jsonl`; only the uuid is ever kept, never the path.
const UUID_TAIL=/^.+_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;
// Enum-shaped values accept identifiers only: no separator, space or long phrase can pass as a label.
const SAFE_ENUM=/^[\w.:-]{1,64}$/;
// A goal slug is an identifier only in strict kebab-case; any other shape could be free text.
const SLUG=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ACCEPTANCE=new Set(['attested','verified','not-required','rejected']);
const TERMINAL=new Set(['observed','pending','unknown']);
const enumLabel=v=>typeof v==='string'&&SAFE_ENUM.test(v)?v:null;
const int=v=>Number.isInteger(v)?v:null;
const len=a=>Array.isArray(a)?a.length:null;
const text=v=>typeof v==='string'&&v.trim()?v:undefined;
const object=v=>v&&typeof v==='object'&&!Array.isArray(v)?v:null;
export const sessionKey=p=>typeof p==='string'?(UUID_TAIL.exec(basename(p))?.[1]??null):null;

// Removes material that could identify a machine, account or credential before text is shown.
// Order matters: control characters, URLs, paths, secret assignments, token shapes, e-mail
// addresses, long mixed tokens, then whitespace and a length bound.
export function redact(v){
 if(typeof v!=='string')return null;
 let t=v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g,'')
  .replace(/\b(?:https?|file|sftp|ssh|ws|wss):\/\/[^\s"'`<>|)\]]+|\bgit@[^\s:]+:[^\s]+/gi,'[url]')
  .replace(/(?:\/(?:Users|home|private|var|etc|opt|tmp|srv|mnt|data|Volumes|workspace|runs|sessions)\/|~\/)[^\s"'`<>|)\]]*|[A-Za-z]:\\[^\s"'`<>|)\]]*|\b[\w.-]+(?:\/[\w.-]+){2,}\/?/g,'[path]')
  .replace(/(\b(?:api[_-]?key|token|secret|password|passwd|pwd|authorization|credential|private[_-]?key|access[_-]?key|client[_-]?secret)\b["']?\s*[:=]\s*)("[^"\n]*"?|'[^'\n]*'?|[^\s,;)]+)/gi,'$1[redacted]')
  .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,'[token]')
  .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,'[email]')
  .replace(/\b[A-Za-z0-9+/_\-=]{32,}\b/g,m=>/[0-9]/.test(m)&&/[A-Za-z]/.test(m)?'[token]':m);
 t=t.split('\n').map(l=>l.replace(/[ \t]+/g,' ').trim()).filter(Boolean).slice(0,6).join('\n');
 if(!t)return '';
 return t.length>280?t.slice(0,280).replace(/\s+\S*$/,'')+'…':t;
}
// sources: {name: text|undefined}. Text is returned only when opted in, and only redacted.
export function summarize({summaries=false}={},sources={}){
 const defined=Object.entries(sources).filter(([,v])=>typeof v==='string'&&v.trim());
 if(!defined.length)return {status:'unavailable',reason:'no-source-text',fields:{}};
 if(!summaries)return {status:'withheld',reason:'summaries-disabled',fields:{}};
 const fields={};
 for(const [name,source] of defined){const r=redact(source);if(r)fields[name]=r;}
 return Object.keys(fields).length?{status:'available',reason:null,fields}:{status:'unavailable',reason:'redacted-empty',fields:{}};
}

// Event metadata: the same four fields and the same precedence as the v0.1 tail parser.
export const normalizeEvent=e=>{
 const type=safeId(e?.type??e?.event??e?.eventType);
 if(!type)return null;
 return {type,at:date(e.timestamp??e.at??e.time??e.ts??e.observedAt),tool:safeId(e.toolName??e.tool?.name),state:e.state?state(e.state):(type==='subagent.run.completed'&&e.status?state(e.status):null)};
};
const normalizeProcessTerminal=raw=>{
 const p=object(raw?.processTerminal);
 if(!p)return null;
 const runner=Array.isArray(p.instances)?p.instances.find(i=>i?.kind==='runner'):null;
 return {state:TERMINAL.has(p.state)?p.state:null,exitCode:int(runner?.exitCode),observedAt:date(p.observedAt)};
};
const normalizeAcceptance=a=>{
 if(!object(a))return null;
 return {status:ACCEPTANCE.has(a.status)?a.status:null,evidenceStatus:enumLabel(a.evidenceStatus),criteriaCount:len(a.criteria),runtimeCheckCount:len(a.runtimeChecks),verifyRunCount:len(a.verifyRuns)};
};
const normalizeCost=c=>object(c)?{costUsd:num(c.costUsd),inputTokens:num(c.inputTokens),outputTokens:num(c.outputTokens)}:null;
const normalizeChildren=w=>(Array.isArray(w?.children)?w.children:[]).slice(0,100).flatMap(c=>{const runId=safeId(c?.runId);return runId?[{runId,agent:safeLabel(c.agent)??'Unknown agent',state:c.state??c.status?state(c.state??c.status):null,present:null}]:[];});

// Run contract v2: every v0.1 field keeps its name and meaning; sessionId additionally accepts the
// uuid of a Pi session file name. The indexer fills parentPresent, children[].present, missionId,
// childSessionParentId and reasons once it knows the live set.
export function normalizeRunV2(raw,fallbackId,{summaries=false}={}){
 const base=normalizeRun(raw,fallbackId);
 if(!base)return null;
 const steps=Array.isArray(raw.steps)?raw.steps:[],f=steps[0]??{};
 const parentRunId=safeId(raw.parentWorkflowRunId??f.parentWorkflowRunId),sessionId=base.sessionId??sessionKey(raw.sessionId);
 return {...base,
  sessionId,
  parentRunId,workflowKey:safeLabel(raw.workflowKey??f.workflowKey),
  missionId:null,parentPresent:null,children:normalizeChildren(raw.workflowChildren),childSessionParentId:null,
  // The indexer replaces these reasons once it knows the live set, the roots and the child header.
  reasons:{parent:parentRunId?'parent-not-in-live-set':'no-parent-recorded',mission:'no-mission-pointer',session:sessionId?null:typeof raw.sessionId==='string'?'session-id-not-uuid-form':'no-session-id',childSession:'no-child-session-file'},
  processTerminal:normalizeProcessTerminal(raw),
  acceptance:normalizeAcceptance(f.acceptance),
  exitCode:int(f.exitCode),
  timedOut:typeof raw.timedOut==='boolean'?raw.timedOut:typeof f.timedOut==='boolean'?f.timedOut:null,
  tokenBreakdown:object(raw.totalTokens)?{input:num(raw.totalTokens.input),output:num(raw.totalTokens.output),window:num(raw.totalTokens.window),windowPeak:num(raw.totalTokens.windowPeak)}:null,
  cost:normalizeCost(raw.totalCost),
  events:[],eventCounts:{},eventsIndexed:0,invalidEvents:0,oversizeEvents:0,eventsTruncated:false,
  summary:summarize({summaries},{task:text(f.description),label:text(f.label)})};
}

// Mission record as pi-subagents writes it. Paths (cwd beyond its basename, asyncDir, artifact
// paths, ownerSessionId) and text (title, objective, summary unless opted in) are withheld.
export function normalizeMission(record,pointerId=null,{summaries=false}={}){
 const id=safeId(record?.id)??safeId(pointerId);
 if(!id||!object(record))return null;
 // One entry per distinct run id: a repeated id is counted once, so totals never double-count it.
 const byId=new Map();
 for(const r of Array.isArray(record.runs)?record.runs:[]){const id=safeId(r?.runId);if(id&&!byId.has(id))byId.set(id,r);}
 const runIds=[...byId.keys()].slice(0,500),numeric=[...byId.values()].slice(0,500).map(r=>tok(r?.usage?.tokens)).filter(t=>t!==null);
 return {id,status:enumLabel(record.status)??'unknown',project:typeof record.cwd==='string'?(safeLabel(basename(record.cwd))??'Unknown project'):null,createdAt:date(record.createdAt),updatedAt:date(record.updatedAt),
  runIds,runCount:runIds.length,workflowChildCount:len(record.workflowChildren),decisionCount:len(record.decisions),receiptCount:len(record.receipts),artifactCount:len(record.artifacts),
  usageTokens:numeric.length?numeric.reduce((a,b)=>a+b,0):null,
  summary:summarize({summaries},{title:text(record.title),objective:text(record.objective),summary:text(record.summary)})};
}
export function normalizeSessionHeader(h){
 if(!object(h)||h.type!=='session')return null;
 return {id:safeId(h.id),version:int(h.version),startedAt:date(h.timestamp),project:typeof h.cwd==='string'?(safeLabel(basename(h.cwd))??'Unknown project'):null,parentSessionId:sessionKey(h.parentSession)};
}
// Session entry metadata: type, time, message role and the allowlisted model, thinking-level and
// goal-state fields. The content of any message, tool call or custom entry is never returned.
export function normalizeSessionEntry(e){
 const type=enumLabel(e?.type);
 if(!type||!object(e))return null;
 const message=type==='message'?object(e.message):null;
 return {type,at:date(e.timestamp),role:message?enumLabel(message.role):null,customType:type==='custom'?enumLabel(e.customType):null,
  model:type==='model_change'&&typeof e.provider==='string'&&typeof e.modelId==='string'?safeLabel(e.provider+'/'+e.modelId):null,
  thinkingLevel:type==='thinking_level_change'?enumLabel(e.thinkingLevel):null,
  goal:type==='custom'&&e.customType==='goal-state'?object(e.data):null};
}
// Agent goal as Pi persists it in a goal-state custom entry. Objective and criteria text is opt-in.
export function normalizeGoal(data,{summaries=false}={}){
 const goalId=safeId(data?.goalId);
 if(!goalId||!object(data))return null;
 const criteria=Array.isArray(data.successCriteria)?data.successCriteria.filter(s=>typeof s==='string'&&s.trim()):null;
 return {goalId,slug:typeof data.slug==='string'&&data.slug.length<=64&&SLUG.test(data.slug)?data.slug:null,status:enumLabel(data.status),phase:enumLabel(data.phase),tokensUsed:num(data.tokensUsed),budget:num(data.budget?.tokens)??num(data.budget),timeStartedAt:date(data.timeStartedAt),criterionCount:len(data.successCriteria),
  summary:summarize({summaries},{objective:text(data.objective),criteria:criteria?.length?criteria.join('\n'):undefined})};
}
