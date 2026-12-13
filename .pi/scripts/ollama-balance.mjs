// Read-only quota check; only the official HTTPS balance endpoint receives the environment API key.
import { pathToFileURL } from 'node:url';

export function assessBalance(data,now=new Date().toISOString()){
 const session=data?.included?.session,weekly=data?.included?.weekly,credit=data?.purchased?.balance_usd;
 const valid=x=>typeof x==="number"&&Number.isFinite(x)&&x>=0&&x<=100;
 const date=x=>typeof x==="string"&&Number.isFinite(Date.parse(x))?x:null;
 if(!valid(session?.remaining_percent)||!valid(weekly?.remaining_percent))return {status:"unknown",allowOllama:false,reason:"missing_or_invalid_legacy_balance",checkedAt:now};
 const allowed=session.remaining_percent>20&&weekly.remaining_percent>20;
 return {status:allowed?"ok":"blocked",allowOllama:allowed,reason:allowed?"within_legacy_limits":"legacy_threshold_reached",checkedAt:now,sessionUsedPercent:100-session.remaining_percent,weeklyUsedPercent:100-weekly.remaining_percent,sessionResetsAt:date(session.resets_at),weeklyResetsAt:date(weekly.resets_at),purchasedCreditUsd:typeof credit==="number"&&Number.isFinite(credit)&&credit>=0?credit:null,autoReload:"NOT_AVAILABLE"};
}
export async function checkBalance({key,request,now=new Date().toISOString(),makeSignal=()=>AbortSignal.timeout(8000)}){
 const unknown=reason=>({status:"unknown",allowOllama:false,reason,checkedAt:now});
 if(typeof key!=="string"||!key.trim())return unknown("OLLAMA_API_KEY_not_set");
 try{
 const response=await request("https://ollama.com/api/balance",{method:"GET",headers:{Authorization:"Bearer "+key.trim(),Accept:"application/json"},redirect:"error",signal:makeSignal()});
 if(!response.ok)return {...unknown("balance_http_"+response.status),...(response.status===429?{retryAfterSeconds: /^\d+$/.test(response.headers.get("Retry-After")??"")?Number(response.headers.get("Retry-After")):null}:{})};
 return assessBalance(await response.json(),now);
 }catch{return unknown("balance_request_or_response_failed");}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await checkBalance({ key: process.env.OLLAMA_API_KEY, request: globalThis.fetch });
  console.log(JSON.stringify(result));
  process.exitCode = result.allowOllama ? 0 : result.status === "blocked" ? 2 : 3;
}
