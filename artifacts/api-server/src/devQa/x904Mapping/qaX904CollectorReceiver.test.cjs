const a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),c=require('node:crypto'),net=require('node:net'),p=require('./qaX904EndpointAttestation.fixture.cjs'),v=require('./qaX904CollectorReceiver.fixture.cjs');
let n=0;const ok=(x,y)=>{a.equal(x,y);n++},reject=(f,r)=>{a.throws(f,r);n++},gen=()=>c.generateKeyPairSync('ed25519');
const cfg=gen(),obs=gen(),rec=gen(),machine=gen(),wrong=gen(),serial=p.sha('SYNTHETIC_MACHINE_SERIAL'),dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sc-x904-attestation-fixture-')));
const peers=[],server=net.createServer(s=>peers.push(s));let receiver;const clients=[];
let now=Date.now();
async function pair(){const accepted=new Promise(r=>server.once('connection',r));const client=net.createConnection({host:'127.0.0.1',port:server.address().port});clients.push(client);const [peer]=await Promise.all([accepted,new Promise((r,j)=>{client.once('connect',r);client.once('error',j)})]);a.ok(peer);return {socket:client,peer,wrapper:{connectionType:'tcp',zklibTcp:{socket:client}}}}
async function run(){try{
 await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r)});ok(server.address().address,'127.0.0.1');
 const ep=v.endpointDigest('127.0.0.1',server.address().port),keys={config:cfg.publicKey,observer:obs.publicKey,receiver:rec.privateKey,machine:machine.publicKey};
 reject(v.actualAdmission,/HOLD/);reject(()=>v.createReceiver(dir,{...keys,machine:cfg.publicKey},{endpointDigest:ep,serialDigest:serial}),/INDEPENDENT/);
 receiver=v.createReceiver(dir,keys,{endpointDigest:ep,serialDigest:serial},()=>now);
 const collector=v.createCollector(obs.privateKey,machine.publicKey,()=>now);reject(()=>v.createCollector(obs.privateKey,obs.publicKey),/INDEPENDENT/);
 const ch=receiver.challenge(),x=await pair(),y=await pair(),ce=p.config(ch,ep,serial,now,cfg.privateKey),proof=v.simulatedMachineProof(x.peer,ch,serial,now,machine.privateKey);
 reject(()=>collector.collect({connectionType:'udp',zklibUdp:{socket:x.socket}},proof,ch),/TCP_REQUIRED/);
 reject(()=>collector.collect({connectionType:'tcp',zklibTcp:{socket:{remoteAddress:'127.0.0.1',remotePort:server.address().port}}},proof,ch),/EXISTING_SOCKET/);
 reject(()=>collector.collect(y.wrapper,proof,ch),/SOCKET_PROOF_CORRELATION/);
 reject(()=>collector.collect(x.wrapper,v.simulatedMachineProof(x.peer,ch,serial,now,wrong.privateKey),ch),/PEER_SIGNATURE/);
 reject(()=>collector.collect(x.wrapper,v.simulatedMachineProof(x.peer,ch,serial,now-31000,machine.privateKey),ch),/PEER_FRESHNESS/);
 reject(()=>collector.collect(x.wrapper,v.simulatedMachineProof(x.peer,ch,serial,now,machine.privateKey,{authenticated:false}),ch),/PEER_SCOPE/);
 reject(()=>collector.collect(x.wrapper,proof,c.randomUUID()),/SOCKET_PROOF_CORRELATION/);
 const collected=collector.collect(x.wrapper,proof,ch);reject(()=>collector.collect(x.wrapper,proof,ch),/EXISTING_SOCKET/);
 const good=receiver.accept(ce,collected),z=p.verifyReceipt(good,rec.publicKey,ce,collected.observer,now);
 ok(z.actualBinding,false);ok(z.physicalAck,false);ok(z.dispatchAuthorized,false);ok(receiver.status().used,1);reject(()=>receiver.accept(ce,collected),/CHALLENGE_REPLAY/);
 const ch2=receiver.challenge(),q2=v.simulatedMachineProof(y.peer,ch2,p.sha('WRONG_SERIAL'),now,machine.privateKey),c2=collector.collect(y.wrapper,q2,ch2);
 reject(()=>receiver.accept(p.config(ch2,ep,serial,now,cfg.privateKey),c2),/RECEIVER_PROOF_CORRELATION/);
 const ch3=receiver.challenge(),fake=p.observe(ch3,ep,serial,now,obs.privateKey),wrongProof=v.simulatedMachineProof(y.peer,ch3,serial,now,machine.privateKey);
 reject(()=>receiver.accept(p.config(ch3,ep,serial,now,cfg.privateKey),{proof:wrongProof,observer:fake}),/RECEIVER_PROOF_CORRELATION/);
 reject(()=>receiver.accept(p.config(ch3,ep,serial,now,cfg.privateKey),{observer:fake}),/COLLECTION_SCHEMA/);
 x.socket.destroy();reject(()=>collector.collect(x.wrapper,proof,ch),/EXISTING_SOCKET/);ok(receiver.status().used,1);
 console.log(JSON.stringify({result:'COLLECTOR_RECEIVER_EXISTING_SOCKET_FIXTURE_PASS',passed:n,loopbackOnly:true,actualMachineSerial:false,actualBinding:false,physicalAck:false,deviceCommands:0,collectorInitiatedConnections:0}));
 }finally{receiver?.close();for(const s of [...clients,...peers])s.destroy();server.close();fs.rmSync(dir,{recursive:true,force:true})}}
run().catch(e=>{console.error(e);process.exitCode=1});
