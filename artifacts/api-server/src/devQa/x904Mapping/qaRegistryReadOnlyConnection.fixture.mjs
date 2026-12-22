import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createReadOnlyRegistryConnector} from './qaRegistryReadOnlyConnection.mjs';
const project='nzdweipzckfszczzqtuw',role='supabase_read_only_user';
const url='postgresql://supabase_read_only_user:synthetic-not-real@db.'+project+'.supabase.co:5432/postgres?sslmode=verify-full';
function fixture(fault={}){
 const calls=[],opts=[];
 class Client{
  constructor(o){opts.push(o)}
  async connect(){if(fault.connect)throw Error('private secret connection details');calls.push('CONNECT')}
  async query(q,p){calls.push(q);if(q.startsWith('WITH req')){assert.equal(p[0].length,12);return {rows:[{session_role:role,effective_role:role,db:'postgres',readonly:'on',readable:12,writable:0,schema_create:false,schema_usage:true,restricted:true,...fault.row}]}}return {rows:[]}}
  async end(){calls.push('END')}
 }
 return {Client,calls,opts};
}
test('pinned direct hostname, TLS full verification, read-only and restricted session',async()=>{const f=fixture(),open=createReadOnlyRegistryConnector({existingUrl:url,Client:f.Client});const c=await open({projectRef:project,readOnly:true});assert.equal(c.existingReadOnlyCredentialVerified,true);assert.equal(f.opts[0].ssl.rejectUnauthorized,true);assert.ok(f.calls.includes('BEGIN READ ONLY'));assert.ok(f.calls.includes('ROLLBACK'));await c.release();assert.equal(f.calls.at(-1),'END')});
for(const [name,override] of [['wrong project',url.replace(project,'different')],['wrong role',url.replace(role,'postgres')],['insecure SSL',url.replace('verify-full','disable')],['unexpected URL query',url+'&options=unsafe'],['wrong port',url.replace('5432','6543')],['no secret',url.replace(':synthetic-not-real','')]])test('target denies '+name,()=>{const f=fixture();assert.throws(()=>createReadOnlyRegistryConnector({existingUrl:override,Client:f.Client}),/REGISTRY_TARGET_OR_ROLE_NOT_PINNED/);assert.equal(f.opts.length,0)});
for(const [key,value] of [['session_role','postgres'],['effective_role','postgres'],['readonly','off'],['readable',5],['writable',1],['schema_create',true],['restricted',false]])test('role preflight denies '+key,async()=>{const f=fixture({row:{[key]:value}}),open=createReadOnlyRegistryConnector({existingUrl:url,Client:f.Client});await assert.rejects(open({projectRef:project,readOnly:true}),/REGISTRY_ROLE_PREFLIGHT_DENIED/);assert.deepEqual(f.calls.slice(-2),['ROLLBACK','END'])});
test('wrong scope does not open a connection',async()=>{const f=fixture(),open=createReadOnlyRegistryConnector({existingUrl:url,Client:f.Client});await assert.rejects(open({projectRef:'other',readOnly:true}),/REGISTRY_SCOPE_DENIED/);assert.equal(f.opts.length,0)});
test('actual connection errors do not reveal credentials',async()=>{const f=fixture({connect:true}),open=createReadOnlyRegistryConnector({existingUrl:url,Client:f.Client});await assert.rejects(open({projectRef:project,readOnly:true}),/^Error: REGISTRY_CONNECTION_BLOCKED$/)});
