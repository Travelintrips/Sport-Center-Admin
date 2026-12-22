// Isolated network transport integration, NOT deployable. Requires a network
// namespace with only loopback. No real device, SSH, credentials, or SDK.
const http=require('node:http'),os=require('node:os'),c=require('node:crypto');
const m=require('./qaX904RelayAuthority.fixture.cjs');
const LIMIT=4096, HOST='127.0.0.1', PATH='/fixture/intent';
const resultCodes=new Set(['FIXTURE_COMPLETE','HOLD_AMBIGUOUS','HOLD_BYPASS','HOLD_TRANSPORT','HOLD_SCHEMA','HOLD_BUSY','HOLD_REPLAY','HOLD_AUTH','HOLD_FRESHNESS','HOLD_UPSTREAM']);
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
function guard(){if(Object.keys(os.networkInterfaces()).join()!=='lo'||!process.send)throw Error('ISOLATED_CHILD_LOOPBACK_ONLY')}
function answer(res,status,code){if(!res.destroyed&&!res.writableEnded){res.writeHead(status,{'content-type':'application/json','connection':'close'});res.end(JSON.stringify({result:code,actualDispatch:false}))}}
function receive(req,res,fn){
 const len=req.headers['content-length'];
 if(req.method!=='POST'||req.url!==PATH||req.headers['content-type']!=='application/json'||req.headers['transfer-encoding']||typeof len!=='string'||!/^\d+$/.test(len)||Number(len)<1||Number(len)>LIMIT){req.resume();answer(res,400,'HOLD_TRANSPORT');return}
 let chunks=[],size=0,failed=false;
 req.on('data',d=>{size+=d.length;if(size>LIMIT){failed=true;answer(res,400,'HOLD_TRANSPORT')}else chunks.push(d)});
 req.on('end',()=>{if(failed||size!==Number(len))return;let e;try{const raw=Buffer.concat(chunks).toString('utf8');e=JSON.parse(raw);if(JSON.stringify(e)!==raw||!exact(e,['payload','signature'])||!exact(e.payload,['mode','authority','head','review','route','principal','operation','id','issuedAt','expiresAt','dispatchAuthorized']))throw Error()}catch{return answer(res,400,'HOLD_SCHEMA')}
 if(e.payload.mode!=='FIXTURE_ONLY'||e.payload.operation!=='SYNTHETIC_NO_IO'||e.payload.dispatchAuthorized!==false)return answer(res,403,'HOLD_BYPASS');
 fn(e)});
}
function listen(fn){return new Promise((resolve,reject)=>{const s=http.createServer({maxHeaderSize:4096,requestTimeout:2000,headersTimeout:2000},(req,res)=>receive(req,res,e=>fn(e,res,req)));s.on('error',reject);s.listen(0,HOST,()=>resolve(s))})}
function tokenEqual(a,b){return typeof a==='string'&&a.length===64&&/^[a-f0-9]{64}$/.test(a)&&c.timingSafeEqual(Buffer.from(a),Buffer.from(b))}
function classify(e){if(/BUSY|AMBIGUOUS_HOLD/.test(e.message))return 'HOLD_BUSY';if(/REPLAY/.test(e.message))return 'HOLD_REPLAY';if(/FRESHNESS|EXPIRED/.test(e.message))return 'HOLD_FRESHNESS';return 'HOLD_AUTH'}
async function authority(x){
 const keys=Object.fromEntries(Object.entries(x.keys).map(([k,v])=>[k,c.createPublicKey(v)])),db=m.open(x.dir,keys);
 const accept=(remote)=>(e,res,req)=>{
  if(remote?!tokenEqual(req.headers['x-fixture-relay-token'],x.hop):req.headers['x-fixture-relay-token']!==undefined)return answer(res,403,'HOLD_AUTH');
  if((e.payload.route==='remote-mediated')!==remote)return answer(res,403,'HOLD_BYPASS');
  let t;try{t=db.reserve(e)}catch(z){return answer(res,409,classify(z))}
  process.send({event:'reserved',id:t.id,fence:t.fence,route:e.payload.route});
  let done=false;
  const finish=(result)=>{if(done)return;done=true;clearTimeout(timer);let code;try{code=db.finish(t,result)}catch{code='HOLD_AMBIGUOUS'};process.send({event:'finished',id:t.id,result:code});answer(res,code==='FIXTURE_COMPLETE'?200:409,code)};
  const timer=setTimeout(()=>finish('SYNTHETIC_COMPLETE'),200);
  res.on('close',()=>{if(!res.writableEnded)finish('SYNTHETIC_DISCONNECT')});
 };
 const local=await listen(accept(false)),remote=await listen(accept(true));
 process.send({event:'ready',local:local.address().port,remote:remote.address().port});
 process.on('message',msg=>{if(msg==='status')process.send({event:'status',...db.status()});if(msg==='stop'){local.close();remote.close();db.close();process.exit(0)}});
}
async function relay(x){
 if(!Number.isSafeInteger(x.port)||x.port<1024||x.port>65535||!tokenEqual(x.hop,x.hop))throw Error('FIXTURE_CONFIG');
 const s=await listen((e,res,req)=>{
  if(e.payload.route!=='remote-mediated'||req.headers['x-fixture-relay-token']!==undefined)return answer(res,403,'HOLD_BYPASS');
  const body=JSON.stringify(e);
  let upstream=http.request({host:HOST,port:x.port,path:PATH,method:'POST',headers:{'content-type':'application/json','content-length':Buffer.byteLength(body),'x-fixture-relay-token':x.hop},timeout:1500},r=>{
   let buf='',n=0; r.on('data',b=>{n+=b.length;if(n>LIMIT)r.destroy();else buf+=b});r.on('error',()=>answer(res,503,'HOLD_UPSTREAM'));
   r.on('end',()=>{try{const t=JSON.parse(buf);if(!exact(t,['result','actualDispatch'])||!resultCodes.has(t.result)||t.actualDispatch!==false)throw Error();answer(res,r.statusCode,t.result)}catch{answer(res,503,'HOLD_UPSTREAM')}});
  });
  upstream.on('timeout',()=>upstream.destroy());upstream.on('error',()=>answer(res,503,'HOLD_UPSTREAM'));
  res.on('close',()=>{if(!res.writableEnded)upstream.destroy()});upstream.end(body);
 });
 process.send({event:'ready',relay:s.address().port});process.on('message',msg=>{if(msg==='stop'){s.close();process.exit(0)}});
}
guard();
process.once('message',x=>{const f=x.role==='authority'?authority:x.role==='relay'?relay:null;if(!f)process.exit(1);f(x).catch(()=>{process.send({event:'fatal'});process.exit(1)})});
