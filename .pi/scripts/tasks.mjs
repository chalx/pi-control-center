import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
const root = fileURLToPath(new URL('../../tasks/', import.meta.url));
const statuses = new Set(['backlog','ready','in_progress','qa','review','blocked','done']);
const priorities = ['P0','P1','P2','P3'];
const active = new Set(['in_progress','qa','review','blocked']);
const nonempty = s => typeof s === 'string' && s.trim().length > 0;
const fail = msg => { throw new Error(msg); };
export function validateTasks(tasks) {
  if (!Array.isArray(tasks) || !tasks.length) fail('No tasks found');
  const map = new Map();
  for (const t of tasks) {
    if (!t || !/^PCC-\d{3}$/.test(t.id) || map.has(t.id)) fail('Invalid or duplicate task ID');
    if (!nonempty(t.title) || !nonempty(t.scope) || !nonempty(t.nonGoals) || !priorities.includes(t.priority) || !statuses.has(t.status) || !Array.isArray(t.dependsOn) || new Set(t.dependsOn).size !== t.dependsOn.length || !Array.isArray(t.agents) || !t.agents.length || t.agents.some(a=>!/^pcc-(planner|observability|backend|frontend|data|design|qa|reviewer)$/.test(a))) fail('Invalid metadata: '+t.id);
    if (!Array.isArray(t.acceptance) || !t.acceptance.length || new Set(t.acceptance.map(a=>a?.id)).size !== t.acceptance.length || t.acceptance.some(a=>!a || !/^AC-\d+$/.test(a.id) || !nonempty(a.description) || !['pending','pass','fail','not_run','waived'].includes(a.result) || (a.result!=='pending' && !nonempty(a.evidence)))) fail('Invalid acceptance: '+t.id);
    if (!t.review || !['pending','pass','fail'].includes(t.review.result) || (t.review.result!=='pending' && !nonempty(t.review.evidence))) fail('Invalid review: '+t.id);
    if (t.status==='done' && (t.review.result!=='pass' || t.acceptance.some(a=>!['pass','waived'].includes(a.result)))) fail('Done without verified acceptance/review: '+t.id);
    map.set(t.id,t);
  }
  for(const t of tasks) for(const dep of t.dependsOn) if(!map.has(dep)) fail('Missing dependency: '+t.id+' -> '+dep);
  const visiting=new Set(), visited=new Set();
  function visit(id){if(visiting.has(id)) fail('Dependency cycle: '+id);if(visited.has(id)) return;visiting.add(id);for(const d of map.get(id).dependsOn)visit(d);visiting.delete(id);visited.add(id);}
  for(const id of map.keys()) visit(id);
  for(const t of tasks) if((t.status==='done'||active.has(t.status))&&t.dependsOn.some(d=>map.get(d).status!=='done'))fail('Unsatisfied dependencies for '+t.status+' task: '+t.id);
  if(tasks.filter(t=>active.has(t.status)).length>1) fail('Multiple active tasks; reconcile first');
  return map;
}
export function selectTask(tasks, requested) {
  const map=validateTasks(tasks);
  if(requested&&!map.has(requested))fail('Unknown task: '+requested);
  const current=tasks.find(t=>active.has(t.status));
  const result=(decision,task,reason)=>({decision,id:task?.id??null,status:task?.status??null,reason,task:task??null});
  if(current){
    if(requested&&requested!==current.id)return result('blocked',current,'Another task is active');
    if(current.status==='blocked')return result('blocked',current,'Resolve recorded blockers and explicitly reopen before resuming');
    return result('resume',current,'Resume existing task at current phase');
  }
  const eligible=t=>['backlog','ready'].includes(t.status)&&t.dependsOn.every(d=>map.get(d).status==='done');
  if(requested){const t=map.get(requested);return eligible(t)?result('start',t,'Dependencies satisfied'):result('blocked',t,'Already done or dependencies incomplete');}
  const next=tasks.filter(eligible).sort((a,b)=>priorities.indexOf(a.priority)-priorities.indexOf(b.priority)||a.id.localeCompare(b.id))[0];
  return next?result('start',next,'Highest priority eligible task'):result('none',null,'No eligible task');
}
export async function loadTasks(dir=root){
 const names=(await readdir(dir,{withFileTypes:true})).filter(e=>/^PCC-\d{3}\.json$/.test(e.name));
 if(names.some(e=>!e.isFile()))fail('Task must be a regular file');
 return Promise.all(names.map(async e=>{const t=JSON.parse(await readFile(join(dir,e.name),'utf8'));if(e.name!==t.id+'.json')fail('Filename/ID mismatch: '+e.name);return t;}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
   const tasks=await loadTasks(),[cmd='next',requested,...rest]=process.argv.slice(2);
   if(rest.length||(cmd!=='next'&&cmd!=='list')||(cmd==='list'&&requested))fail('Usage: tasks.mjs list | next [PCC-NNN]');
   validateTasks(tasks);
   const out=cmd==='list'?tasks.sort((a,b)=>a.id.localeCompare(b.id)).map(({id,title,priority,status,dependsOn})=>({id,title,priority,status,dependsOn})):selectTask(tasks,requested);
   console.log(JSON.stringify(out,null,2));if(out.decision==='blocked')process.exitCode=2;
 }catch(e){console.error('Task validation failed: '+e.message);process.exitCode=1;}
}
