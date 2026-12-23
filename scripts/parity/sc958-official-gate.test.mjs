import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { canonical, verifyProof, eligible, selectProof, networkDenied, GATES } from './sc958-official-gate.mjs';

const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const keyId=createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex');
const issued=1800000000, now=issued+60;
const head='a'.repeat(40),base='b'.repeat(40),tree='c'.repeat(40),checkout='d'.repeat(40);
const repo='Travelintrips/Sport-Center-Admin';
const c={schema:'sc958-official-gate-challenge/v1',repository:repo,pr:958,headSha:head,baseSha:base,checkoutSha:checkout,checkoutTreeSha:tree,
 workflow:'.github/workflows/sport-center-ci.yml',job:'build-test',gate:'sport-center-x904-rls-parity',
 runId:'123456789',runAttempt:2,nonce:'e'.repeat(64),issuedAt:issued,expiresAt:issued+900,manifestSha256:'f'.repeat(64),keyId};
const ts=n=>new Date(n*1000).toISOString();
function payload(context=c){return {schema:'sc958-official-gate-proof/v1',challenge:context,result:'PASS',exitCode:0,readOnly:true,
 startedAt:issued+10,finishedAt:issued+20,logSha256:'1'.repeat(64)};}
function comment(p=payload(),key=privateKey,nonce=c.nonce) {
 const bytes=Buffer.from(canonical(p)),sig=sign(null,bytes,key);
 return {id:42,body:'SC958_OFFICIAL_GATE_PROOF_V1 '+nonce+' '+bytes.toString('base64url')+' '+sig.toString('base64url'),
 user:{login:'Travelintrips'},author_association:'OWNER',created_at:ts(issued+30),updated_at:ts(issued+30)};
}
test('fresh signed exact run and gate proof',()=>assert.equal(verifyProof(c,comment(),now,publicKey).gate,c.gate));
test('synthetic key cannot satisfy actual pinned key default',()=>assert.throws(()=>verifyProof(c,comment(),now),/WRONG_KEY/));
test('wrong key signature',()=>assert.throws(()=>verifyProof(c,comment(payload(),generateKeyPairSync('ed25519').privateKey),now,publicKey),/INVALID_SIGNATURE/));
test('tampered payload',()=>{const x=comment();let a=x.body.split(' ');a[2]=Buffer.from(canonical({...payload(),exitCode:1})).toString('base64url');x.body=a.join(' ');assert.throws(()=>verifyProof(c,x,now,publicKey),/INVALID_SIGNATURE/);});
for(const [field,value] of Object.entries({headSha:'1'.repeat(40),baseSha:'2'.repeat(40),checkoutSha:'3'.repeat(40),checkoutTreeSha:'4'.repeat(40),
 runId:'999',runAttempt:1,nonce:'5'.repeat(64),manifestSha256:'6'.repeat(64),job:'wrong',workflow:'.github/workflows/other.yml',gate:'shared-dev-sql-integrity',repository:'other/repo',pr:959})) {
 test('reject different '+field,()=>assert.throws(()=>verifyProof(c,comment(payload({...c,[field]:value})),now,publicKey),/WRONG_CHALLENGE/));
}
for(const [field,value] of Object.entries({result:'FAIL',exitCode:1,readOnly:false,logSha256:'0'.repeat(64)})) {
 test('reject unsuccessful '+field,()=>assert.throws(()=>verifyProof(c,comment({...payload(),[field]:value}),now,publicKey),/GATE_NOT_PASS/));
}
test('legacy local V4 scope cannot satisfy the official proof',()=>assert.throws(()=>verifyProof(c,comment({...payload(),schema:'sc958-local-live-evidence/v1'}),now,publicKey),/WRONG_CHALLENGE/));
test('reject expired proof',()=>assert.throws(()=>verifyProof(c,comment(),c.expiresAt,publicKey),/EXPIRED_CHALLENGE/));
test('reject edited comment',()=>assert.throws(()=>verifyProof(c,{...comment(),updated_at:ts(issued+31)},now,publicKey),/UNTRUSTED_COMMENT/));
test('reject other account',()=>assert.throws(()=>verifyProof(c,{...comment(),user:{login:'other'}},now,publicKey),/UNTRUSTED_COMMENT/));
test('reject non-owner association',()=>assert.throws(()=>verifyProof(c,{...comment(),author_association:'MEMBER'},now,publicKey),/UNTRUSTED_COMMENT/));
test('reject gate started before challenge',()=>assert.throws(()=>verifyProof(c,comment({...payload(),startedAt:issued-1}),now,publicKey),/INVALID_GATE_TIME/));
test('reject claimed execution after proof posting',()=>assert.throws(()=>verifyProof(c,comment({...payload(),finishedAt:issued+31}),now,publicKey),/INVALID_GATE_TIME/));
test('reject proof posted before challenge',()=>assert.throws(()=>verifyProof(c,{...comment(),created_at:ts(issued-1),updated_at:ts(issued-1)},now,publicKey),/INVALID_COMMENT_TIME/));
test('reject extra payload field',()=>assert.throws(()=>verifyProof(c,comment({...payload(),databaseUrl:'not-a-real-secret'}),now,publicKey),/INVALID_PROOF_FIELDS/));
test('duplicate proof fails',()=>assert.throws(()=>selectProof([comment(),comment()],c.nonce),/DUPLICATE_PROOF/));
test('unrelated comment is not a proof',()=>assert.equal(selectProof([{body:'unrelated'}],c.nonce),undefined));
const ev={pull_request:{number:958,head:{repo:{full_name:repo},sha:head},base:{repo:{full_name:repo},sha:base,ref:'main'}}};
const env={GITHUB_EVENT_NAME:'pull_request',GITHUB_REPOSITORY:repo,SC958_APPROVED_HEAD:head,SC958_APPROVED_BASE:base};
test('owner-pinned exact same-repo PR eligible',()=>assert(eligible(env,ev)));
test('default disabled when pin absent',()=>assert(!eligible({...env,SC958_APPROVED_HEAD:''},ev)));
test('different base disables fallback',()=>assert(!eligible({...env,SC958_APPROVED_BASE:head},ev)));
test('push main and manual workflow dispatch never eligible',()=>{for(const e of ['push','workflow_dispatch','pull_request_target'])assert(!eligible({...env,GITHUB_EVENT_NAME:e},ev));});
test('fork PR never eligible',()=>assert(!eligible(env,{pull_request:{...ev.pull_request,head:{...ev.pull_request.head,repo:{full_name:'fork/repo'}}}})));
test('other PR never eligible',()=>assert(!eligible(env,{pull_request:{...ev.pull_request,number:959}})));
test('only actual allowlist denial can request delegated proof',()=>{assert(networkDenied(1,'(EADDRNOTALLOWED) address not in tenant allow_list'));assert(!networkDenied(1,'password authentication failed'));assert(!networkDenied(1,'EADDRNOTALLOWED'));assert(!networkDenied(0,'(EADDRNOTALLOWED) address not in tenant allow_list'));});
test('all three exact original commands retained',()=>{
 assert.deepEqual(GATES['shared-dev-sql-integrity'].args,['--filter','@workspace/scripts','run','shared-dev:integrity:verify']);
 assert.deepEqual(GATES['admin-booking-dev-readonly-smoke'].args,['--filter','@workspace/api-server','exec','jest','--runInBand','src/routes/__tests__/adminBookingDevReadonlySmoke.test.ts']);
 assert.deepEqual(GATES['sport-center-x904-rls-parity'].args,['--filter','@workspace/api-server','exec','node','scripts/verify-dev-x904-checkout-rls.mjs']);
});
// Exercise process exit codes, not just the pure classifiers. A fake pnpm is
// used only in this synthetic test, with no credentials or network.
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
test('unapproved run executes direct command and propagates failure',()=>{
 const dir=mkdtempSync(join(tmpdir(),'sc958-gate-fixture-'));
 try {
  writeFileSync(join(dir,'pnpm'),'#!/bin/sh\n[ -z "$SC958_RECEIPT_READER_TOKEN" ] || exit 99\necho "(EADDRNOTALLOWED) address not in tenant allow_list"\nexit 1\n',{mode:0o700});
  const entry=fileURLToPath(new URL('./sc958-official-gate.mjs',import.meta.url));
  const r=spawnSync(process.execPath,[entry,'shared-dev-sql-integrity'],{env:{PATH:dir+':/usr/bin:/bin',GITHUB_EVENT_NAME:'push',SC958_RECEIPT_READER_TOKEN:'synthetic-token'},encoding:'utf8'});
  assert.equal(r.status,1);
  assert.match(r.stderr,/DIRECT_LIVE_GATE_FAILED/);
  assert.doesNotMatch(r.stdout,/SC958_OFFICIAL_GATE_CHALLENGE_V1/);
 } finally {rmSync(dir,{recursive:true,force:true});}
});
test('unapproved run succeeds only if direct command succeeds',()=>{
 const dir=mkdtempSync(join(tmpdir(),'sc958-gate-fixture-'));
 try {
  writeFileSync(join(dir,'pnpm'),'#!/bin/sh\n[ -z "$SC958_RECEIPT_READER_TOKEN" ] || exit 99\nexit 0\n',{mode:0o700});
  const entry=fileURLToPath(new URL('./sc958-official-gate.mjs',import.meta.url));
  const r=spawnSync(process.execPath,[entry,'shared-dev-sql-integrity'],{env:{PATH:dir+':/usr/bin:/bin',GITHUB_EVENT_NAME:'push',SC958_RECEIPT_READER_TOKEN:'synthetic-token'},encoding:'utf8'});
  assert.equal(r.status,0);
  assert.match(r.stdout,/SC958_DIRECT_LIVE_GATE=PASS/);
 } finally {rmSync(dir,{recursive:true,force:true});}
});
