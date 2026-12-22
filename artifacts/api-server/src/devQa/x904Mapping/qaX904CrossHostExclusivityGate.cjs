// Passive evidence evaluator and SOURCE-ONLY cross-host mediation model.
// No actual network, SDK, worker, filesystem, database or dispatch interface.
const w=require('./qaX904CrossHostPassiveWitness.json');
const {sha}=require('./qaConnectorEnrollment.cjs');
const guard=(x,m)=>{if(!x)throw Error(m)};
const head='103d3b6cb1e5213aaf1327f6545f151188a00924',review=6460472939;
const baseline='b6c5489e688398aa1580964b363b1f9a540cff1d3db068070329a384d62d8af8';
const roles=['observer','gateway','sync','worker','heartbeat'];
function evaluatePassive(x=w,now=Date.now()){
 guard(x.scope==='PASSIVE_CROSS_HOST_OBSERVATION_ONLY'&&x.review.pr===977&&x.review.head===head&&x.review.reviewId===review&&x.review.ownerId===343134351&&x.review.state==='APPROVED','REVIEW');
 guard(x.actualGlobalLockProven===false&&x.actualCustomerScanObserved===false&&x.operationalChange===false&&x.actualDeployment===false&&x.deviceCommands===0,'UNSUPPORTED_ACTUAL_CLAIM');
 const after=Date.parse(x.review.submittedAt);guard(Number.isFinite(after)&&after<=now,'REVIEW_TIME');
 const time=s=>{const t=Date.parse(s);guard(Number.isFinite(t)&&t>=after&&t<=now,'OBSERVATION_TIME');return t};
 guard(Array.isArray(x.hosts)&&x.hosts.length===3&&new Set(x.hosts.map(h=>h.host)).size===3&&['VMSC','ALMANO','DELL'].every(k=>x.hosts.some(h=>h.host===k))&&x.offlineHosts===2,'HOST_SCOPE');
 for(const h of x.hosts){time(h.observedAt);guard(h.readOnly===true&&h.deviceCommands===0&&h.devicePolled===false,'HOST_READONLY')}
 const v=x.hosts.find(h=>h.host==='VMSC'),a=x.hosts.find(h=>h.host==='ALMANO');
 guard(v.gatewayRootPresent===true&&v.localEndpointKnown===true&&v.tcpStateChecked===true&&v.matchingTasks.length===roles.length&&roles.every(r=>v.matchingTasks.filter(t=>t.role===r).length===1),'VMSC_TASKS');
 guard(a.matchingTasks.length===2&&a.matchingTasks.some(t=>t.state==='Disabled')&&a.matchingTasks.some(t=>t.state==='Running'),'ALMANO_TASKS');
 guard(x.relay.taskState==='Running'&&x.relay.sshIndicator===true&&x.relay.reverseForwardIndicator===true&&x.relay.devicePortIndicator===true&&x.relay.forwardCount===1&&x.relay.reverseProcessCount===1&&x.relay.reverseEstablishedSockets===1&&x.relay.targetNoProbe===true&&x.relay.actualCommands===0,'RELAY_EVIDENCE');
 time(x.relay.observedAt);time(x.vmscTargetMatch.observedAt);time(x.vpsListener.observedAt);
 guard(x.vmscTargetMatch.relayTargetMatchesConfiguredVmscTarget===true&&x.vmscTargetMatch.targetNotDisclosed===true&&x.vmscTargetMatch.devicePolled===false,'TARGET_CORRELATION');
 guard(x.vpsListener.noNetworkProbe===true&&x.vpsListener.matchingListeners.length===1&&x.vpsListener.matchingListeners[0].ownerCategory==='sshd'&&x.vpsListener.matchingListeners[0].state==='LISTEN'&&x.vpsListener.matchingListeners[0].bindScope==='loopback','LISTENER_EVIDENCE');
 guard(Array.isArray(x.vpsListener.matchingEstablished),'SOCKET_EVIDENCE');
 guard(Array.isArray(x.tcp)&&x.tcp.length===3&&new Set(x.tcp.map(h=>h.host)).size===3&&x.tcp.every(h=>['VMSC','ALMANO','DELL'].includes(h.host)&&h.addressNotDisclosed===true&&h.noNetworkProbe===true&&Number.isFinite(time(h.observedAt))&&Array.isArray(h.matchingEndpointTcp)),'CROSS_HOST_SOCKET_EVIDENCE');
 const s=x.snapshot,obs=Date.parse(s.observedAt),evalAt=time(s.evaluatedAt);
 guard(Number.isFinite(obs)&&obs<=evalAt&&evalAt-obs<=300000&&Math.abs(s.ageSeconds-(evalAt-obs)/1000)<1&&s.stable===true&&s.devicePolled===false&&s.actualCommands===0,'SNAPSHOT_AT_EVALUATION');
 const rosterMatch=s.canonicalRosterDigest===baseline&&s.priorRosterMatch===true;
 const qa=s.slots?.length===2&&['PIN','VIS'].every(k=>s.slots.filter(q=>q.kind===k&&q.matches===1&&q.group2Role0Enabled===1).length===1);
 const complete=s.count===112&&s.unique===s.count&&s.complete===s.count&&s.g1+s.g2===s.count&&s.other===0;
 const receipt=x.receipt;time(receipt.checkedAt);
 const receiptAge=(Date.parse(receipt.checkedAt)-Date.parse(receipt.observedAt))/1000,acceptedAge=(Date.parse(receipt.acceptedAt)-Date.parse(receipt.observedAt))/1000;
 guard(Number.isFinite(receiptAge)&&receiptAge>=0&&Math.abs(receiptAge-receipt.currentAgeSeconds)<1&&acceptedAge>=0&&Math.abs(acceptedAge-receipt.ageAtAcceptanceSeconds)<1&&receiptAge>=acceptedAge,'RECEIPT_TIMES');
 const receiptValid=receipt.serialMatches===true&&receipt.environment==='DEV'&&receipt.authenticated===true&&receipt.readOnly===true&&receipt.sendEnabled===false&&receipt.businessDatabaseWrites===0&&receipt.deviceCommandsIssued===0&&acceptedAge<=900;
 return {result:'PASSIVE_CROSS_HOST_AUDIT_COMPLETE',alternatePathProven:true,relayLoopbackOnlyAtObservation:true,activeRelayConnectionsAtObservation:x.vpsListener.matchingEstablished.length,exclusiveActual:false,exclusiveGate:'HOLD_REVERSE_RELAY_OUTSIDE_VMSC_MUTEX',customerSnapshot:rosterMatch&&qa&&complete?'PASS_AT_OBSERVATION':'HOLD_RECONCILE_ROSTER',customerAccessActual:'NOT_PROVEN_NO_PHYSICAL_SCAN',receiptAtAcceptance:receiptValid?'PASS_METADATA':'HOLD',receiptAtObservation:receiptValid&&receiptAge<=900?'FRESH_METADATA':'STALE_OR_UNPROVEN',offlineHosts:x.offlineHosts,physicalAcceptance:false,dispatchAuthorized:false,evidenceDigest:sha(x)};
}
// This models one approved local executor owning all device I/O, including
// a mediated remote request. No real relay/call, keys, transport or lease.
function newMediationFixture({mode}){
 guard(mode==='FIXTURE_ONLY','SOURCE_ONLY');let owner=null,held=false,calls=0,halt=false;
 const routes=new Set(['gateway-attendance','heartbeat','prod-sync-chain','snapshot-readonly','user-command-executor','qa','remote-mediated']);
 return {
  async run({route,origin,viaAuthority,qaOnly=false,customerImpact=false},body){
   if(halt)return 'HOLD_AMBIGUOUS';
   if(!routes.has(route)||viaAuthority!=='VMSC_FIXTURE_AUTHORITY'||(route==='remote-mediated'?origin!=='VPS_FIXTURE':origin!=='VMSC_FIXTURE'))return 'HOLD_BYPASS';
   if(customerImpact||route==='qa'&&!qaOnly)return 'HOLD_CUSTOMER_SCOPE';
   if(held)return 'BUSY_NO_IO';
   guard(typeof body==='function','FIXTURE_BODY');held=true;owner=route;
   try{calls++;await body();return 'FIXTURE_MEDIATED'}catch{halt=true;return 'HOLD_AMBIGUOUS'}finally{held=false;owner=null}
  },status:()=>({owner,held,calls,halt,actualDispatch:false})
 };
}
function executeActual(){throw Error('HOLD_ACTUAL_CROSS_HOST_ENFORCEMENT_ABSENT')}
module.exports={evaluatePassive,newMediationFixture,executeActual,witness:w};
