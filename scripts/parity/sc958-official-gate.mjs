// PR-958 only. Ordinary CI still runs the unmodified live command. The optional
// delegated route requires an owner-pinned head/base, a network-denied attempt
// and a fresh signed result for the exact gate and GitHub merge-test checkout.
// No check-run/status write API, private key, DB connection or raw log transport.
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const REPO = 'Travelintrips/Sport-Center-Admin';
const OWNER = 'Travelintrips';
const KEY_ID = 'cd770a7f8b7c3b317bbe6a8f42ced0a7996d5dd153a61a5cef0c23461365e68b';
const KEY = createPublicKey('-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAlvkxViSi5Ueg+zPJQqXxzM2254Ay8OFfovSbOelZgvk=\n-----END PUBLIC KEY-----\n');
const TTL = 900;
const HEX40 = /^[a-f0-9]{40}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const integer = n => Number.isSafeInteger(n) && n >= 0;
export const GATES = Object.freeze({
  'shared-dev-sql-integrity': Object.freeze({args:['--filter','@workspace/scripts','run','shared-dev:integrity:verify'], bindings:[
    ['.github/workflows/shared-dev-sql-integrity.yml','inspect-shared-dev'],
    ['.github/workflows/sport-center-ci.yml','build-test'],
  ]}),
  'admin-booking-dev-readonly-smoke': Object.freeze({args:['--filter','@workspace/api-server','exec','jest','--runInBand','src/routes/__tests__/adminBookingDevReadonlySmoke.test.ts'],bindings:[
    ['.github/workflows/admin-booking-dev-readonly-smoke.yml','dev-auth-get'],
  ]}),
  'sport-center-x904-rls-parity': Object.freeze({args:['--filter','@workspace/api-server','exec','node','scripts/verify-dev-x904-checkout-rls.mjs'],bindings:[
    ['.github/workflows/sport-center-ci.yml','build-test'],
  ]}),
});
function requireThat(value,code) { if(!value) throw new Error(code); }
export function canonical(v) {
  if(v===null||typeof v==='string'||typeof v==='boolean'||integer(v)) return JSON.stringify(v);
  if(Array.isArray(v)) return '['+v.map(canonical).join(',')+']';
  if(v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype)
    return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
  throw new Error('INVALID_JSON_VALUE');
}
const hash = v=>createHash('sha256').update(v).digest('hex');
function shape(v,k,code) {
  requireThat(v&&typeof v==='object'&&!Array.isArray(v)&&JSON.stringify(Object.keys(v).sort())===JSON.stringify([...k].sort()),code);
}
function decode(s,max) {
  requireThat(typeof s==='string'&&s.length>0&&s.length<=max&&/^[A-Za-z0-9_-]+$/.test(s),'INVALID_ENCODING');
  const b=Buffer.from(s,'base64url');requireThat(b.toString('base64url')===s,'INVALID_ENCODING');return b;
}
function parse(b) {
  const s=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b);
  const v=JSON.parse(s);requireThat(canonical(v)===s,'NONCANONICAL_PAYLOAD');return v;
}
const contextKeys=['schema','repository','pr','headSha','baseSha','checkoutSha','checkoutTreeSha','workflow','job','gate','runId','runAttempt','nonce','issuedAt','expiresAt','manifestSha256','keyId'];
export function validateContext(c) {
  shape(c,contextKeys,'INVALID_CONTEXT_FIELDS');
  requireThat(c.schema==='sc958-official-gate-challenge/v1'&&c.repository===REPO&&c.pr===958,'INVALID_SUBJECT');
  for(const k of ['headSha','baseSha','checkoutSha','checkoutTreeSha']) requireThat(typeof c[k]==='string'&&HEX40.test(c[k]),'INVALID_REVISION');
  for(const k of ['nonce','manifestSha256','keyId']) requireThat(typeof c[k]==='string'&&HEX64.test(c[k]),'INVALID_DIGEST');
  requireThat(Object.hasOwn(GATES,c.gate)&&GATES[c.gate].bindings.some(([w,j])=>w===c.workflow&&j===c.job),'INVALID_GATE_BINDING');
  requireThat(typeof c.runId==='string'&&/^[1-9][0-9]{0,19}$/.test(c.runId)&&integer(c.runAttempt)&&c.runAttempt>0,'INVALID_RUN');
  requireThat(integer(c.issuedAt)&&integer(c.expiresAt)&&c.expiresAt-c.issuedAt===TTL,'INVALID_CHALLENGE_WINDOW');
}
export function verifyProof(expected,comment,now,key=KEY) {
  validateContext(expected);
  requireThat(integer(now)&&expected.issuedAt<=now&&now<expected.expiresAt,'EXPIRED_CHALLENGE');
  requireThat(key.type==='public'&&key.asymmetricKeyType==='ed25519'&&hash(key.export({type:'spki',format:'der'}))===expected.keyId,'WRONG_KEY');
  requireThat(comment?.user?.login===OWNER&&comment.author_association==='OWNER'&&comment.created_at===comment.updated_at,'UNTRUSTED_COMMENT');
  const created=Date.parse(comment.created_at)/1000;
  requireThat(integer(created)&&created>=expected.issuedAt&&created<=now&&created<expected.expiresAt,'INVALID_COMMENT_TIME');
  requireThat(typeof comment.body==='string'&&comment.body.length<18000,'INVALID_COMMENT_SIZE');
  const m=/^SC958_OFFICIAL_GATE_PROOF_V1 ([a-f0-9]{64}) ([A-Za-z0-9_-]+) ([A-Za-z0-9_-]+)$/.exec(comment.body);
  requireThat(m&&m[1]===expected.nonce,'WRONG_NONCE');
  const bytes=decode(m[2],16000),sig=decode(m[3],86);
  requireThat(sig.length===64&&verify(null,bytes,key,sig),'INVALID_SIGNATURE');
  const p=parse(bytes);
  shape(p,['schema','challenge','result','exitCode','readOnly','startedAt','finishedAt','logSha256'],'INVALID_PROOF_FIELDS');
  requireThat(p.schema==='sc958-official-gate-proof/v1'&&canonical(p.challenge)===canonical(expected),'WRONG_CHALLENGE');
  requireThat(p.result==='PASS'&&p.exitCode===0&&p.readOnly===true&&typeof p.logSha256==='string'&&HEX64.test(p.logSha256)&&!/^0+$/.test(p.logSha256),'GATE_NOT_PASS');
  requireThat(integer(p.startedAt)&&integer(p.finishedAt)&&expected.issuedAt<=p.startedAt&&p.startedAt<=p.finishedAt&&p.finishedAt<=created,'INVALID_GATE_TIME');
  return Object.freeze({gate:expected.gate,proofSha256:hash(bytes),commentId:comment.id});
}
export function selectProof(comments,nonce) {
  const matched=comments.filter(c=>typeof c.body==='string'&&c.body.startsWith('SC958_OFFICIAL_GATE_PROOF_V1 '+nonce+' '));
  requireThat(matched.length<=1,'DUPLICATE_PROOF');
  return matched[0];
}
export function eligible(env,event) {
  const p=event?.pull_request;
  return env.GITHUB_EVENT_NAME==='pull_request'&&env.GITHUB_REPOSITORY===REPO&&p?.number===958&&
    p.head?.repo?.full_name===REPO&&p.base?.repo?.full_name===REPO&&p.base?.ref==='main'&&
    HEX40.test(p.head?.sha||'')&&HEX40.test(p.base?.sha||'')&&
    env.SC958_APPROVED_HEAD===p.head.sha&&env.SC958_APPROVED_BASE===p.base.sha;
}
export function networkDenied(status,log) {
  return status===1&&typeof log==='string'&&/\(EADDRNOTALLOWED\) address not in tenant allow_list/i.test(log);
}
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
// Read parent IDs from the hashed commit object, which is available even
// in a depth-1 Actions checkout. Never accept a missing or additional parent.
export function commitParents(commit) {
  const header=commit.split('\n\n',1)[0];
  const parents=header.split('\n').filter(l=>l.startsWith('parent ')).map(l=>l.slice(7));
  requireThat(parents.length===2&&parents.every(p=>HEX40.test(p)),'CHECKOUT_NOT_EXACT_MERGE');
  return parents;
}
export function newContext(gate,env,event,now) {
  const p=event.pull_request, checkoutSha=git('rev-parse','HEAD'), checkoutTreeSha=git('rev-parse','HEAD^{tree}');
  const parents=commitParents(git('cat-file','commit',checkoutSha));
  requireThat(checkoutSha===env.GITHUB_SHA&&parents[0]===p.base.sha&&parents[1]===p.head.sha,'CHECKOUT_NOT_EXACT_MERGE');
  const workflowRef=env.GITHUB_WORKFLOW_REF||'',prefix=REPO+'/',suffix='@refs/pull/958/merge';
  requireThat(workflowRef.startsWith(prefix)&&workflowRef.endsWith(suffix),'WRONG_WORKFLOW_REF');
  const workflow=workflowRef.slice(prefix.length,-suffix.length);
  const manifestSha256=hash(canonical({checkoutTreeSha,gate,command:['pnpm',...GATES[gate].args],policy:'exact-command-readonly-v1'}));
  const context={schema:'sc958-official-gate-challenge/v1',repository:REPO,pr:958,
    headSha:p.head.sha,baseSha:p.base.sha,checkoutSha,checkoutTreeSha,workflow,job:env.GITHUB_JOB,gate,
    runId:env.GITHUB_RUN_ID,runAttempt:Number(env.GITHUB_RUN_ATTEMPT),nonce:randomBytes(32).toString('hex'),
    issuedAt:now,expiresAt:now+TTL,manifestSha256,keyId:KEY_ID};
  validateContext(context);return context;
}
async function commentsSince(c,token) {
  const since=new Date(c.issuedAt*1000).toISOString();
  const all=[];
  for(let page=1;page<=10;page++) {
    const u=new URL('https://api.github.com/repos/'+REPO+'/issues/958/comments');
    u.searchParams.set('since',since);u.searchParams.set('per_page','100');u.searchParams.set('page',String(page));
    const r=await fetch(u,{headers:{Accept:'application/vnd.github+json',Authorization:'Bearer '+token,'X-GitHub-Api-Version':'2022-11-28'},redirect:'error',signal:AbortSignal.timeout(15000)});
    requireThat(r.ok,'GITHUB_COMMENTS_UNAVAILABLE');
    const data=await r.json();requireThat(Array.isArray(data),'BAD_COMMENTS_RESPONSE');
    all.push(...data);if(data.length<100)return all;
  }
  throw new Error('COMMENT_PAGINATION_LIMIT');
}
async function main(gate,mode='direct') {
  requireThat(Object.hasOwn(GATES,gate),'UNKNOWN_GATE');
  const env=process.env;
  let event=null;
  if(env.GITHUB_EVENT_NAME==='pull_request') event=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,'utf8'));
  const enabled=eligible(env,event);
  requireThat(['direct','prepare','verify'].includes(mode),'INVALID_MODE');
  const challengeFile=()=>{requireThat(env.RUNNER_TEMP&&env.GITHUB_OUTPUT,'MISSING_ACTIONS_PATH');return join(env.RUNNER_TEMP,'sc958-'+gate+'.challenge');};
  if(mode==='verify'){
    requireThat(enabled&&env.SC958_RECEIPT_READER_TOKEN,'DELEGATION_NOT_APPROVED');
    const raw=readFileSync(challengeFile(),'utf8').trim();
    const m=/^SC958_OFFICIAL_GATE_CHALLENGE_V1 ([A-Za-z0-9_-]+)$/.exec(raw);
    requireThat(m,'INVALID_CHALLENGE_FILE');
    const c=parse(decode(m[1],16000));validateContext(c);
    const expected=newContext(gate,env,event,c.issuedAt);
    requireThat(canonical({...expected,nonce:c.nonce})===canonical(c),'WRONG_CHALLENGE');
    requireThat(Math.floor(Date.now()/1000)>=c.issuedAt&&Math.floor(Date.now()/1000)<c.expiresAt,'EXPIRED_CHALLENGE');
    return await waitProof(c,env.SC958_RECEIPT_READER_TOKEN);
  }
  // Remove the receipt-reader token from the actual gate subprocess.
  const childEnv={...env};delete childEnv.SC958_RECEIPT_READER_TOKEN;
  // Unapproved runs retain precisely the original live command and failure.
  const result=spawnSync('pnpm',GATES[gate].args,{env:childEnv,encoding:'utf8',stdio:enabled?'pipe':'inherit',maxBuffer:4*1024*1024});
  if(result.error||result.signal)throw new Error('LIVE_COMMAND_EXECUTION_ERROR');
  if(result.status===0){if(mode==='prepare'){challengeFile();appendFileSync(env.GITHUB_OUTPUT,'delegated=false\n');}console.log('SC958_DIRECT_LIVE_GATE=PASS '+gate);return;}
  if(!enabled||!networkDenied(result.status,(result.stdout||'')+'\n'+(result.stderr||'')))throw new Error('DIRECT_LIVE_GATE_FAILED');
  requireThat(env.SC958_RECEIPT_READER_TOKEN,'MISSING_READ_TOKEN');
  const c=newContext(gate,env,event,Math.floor(Date.now()/1000));
  const line='SC958_OFFICIAL_GATE_CHALLENGE_V1 '+Buffer.from(canonical(c)).toString('base64url');
  console.log(line);
  if(mode==='prepare'){
    writeFileSync(challengeFile(),line+'\n',{flag:'wx',mode:0o600});
    appendFileSync(env.GITHUB_OUTPUT,'delegated=true\n');
    console.log('SC958_CHALLENGE_PREPARED');return;
  }
  return await waitProof(c,env.SC958_RECEIPT_READER_TOKEN);
}
async function waitProof(c,token) {
  console.log('SC958_NETWORK_DENIED_AWAITING_FRESH_SIGNED_LIVE_GATE');
  while(Math.floor(Date.now()/1000)<c.expiresAt) {
    const comment=selectProof(await commentsSince(c,token),c.nonce);
    if(comment){
      const r=verifyProof(c,comment,Math.floor(Date.now()/1000));
      console.log('SC958_DELEGATED_LIVE_GATE_VERIFIED '+JSON.stringify(r));return;
    }
    await new Promise(resolve=>setTimeout(resolve,15000));
  }
  throw new Error('FRESH_LIVE_PROOF_MISSING');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  main(process.argv[2],process.argv[3]).catch(e=>{console.error('SC958_GATE_FAIL '+(typeof e?.message==='string'&&/^[A-Z_]+$/.test(e.message)?e.message:'UNEXPECTED_ERROR'));process.exitCode=1;});
}
