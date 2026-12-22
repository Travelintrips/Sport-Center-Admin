// Source-only exact installed gateway/SDK audit and inert candidate compilation.
// No actual source execution, no SDK import, no endpoint output or file writes.
const fs=require('node:fs'),path=require('node:path'),c=require('node:crypto'),vm=require('node:vm');
if(process.platform!=='win32')throw Error('VMSC_WINDOWS_ONLY');
const root='C:\\SportCenter-X904-Gateway',observer='C:\\ProgramData\\SC-X904-DEV-Observer';
const pins={
 gateway:[path.join(root,'gateway.js'),'3d475cf8f0e2e44b8b6e12ed80325724f5361214bfad6124b6497b285e2b5665'],
 wrapper:[path.join(root,'node_modules','node-zklib','zklib.js'),'e73a467fb27c2b2c0b58ef9f4991e3a2df82c0266ce8bea6ee0bcb7f2d5dd854'],
 tcp:[path.join(root,'node_modules','node-zklib','zklibtcp.js'),'09b4a7a275a9f69ef0f1c4fc766ac04a3810ef921cd2d8be7c3a9c9eeea700ce'],
 collector:[path.join(observer,'collect-observation.ps1'),'567bae6d06cf39b841b15f176fe9d62063d23d70da8a0c260dd30a2cc577c7ef'],
 sender:[path.join(observer,'sender.cjs'),'b4b3db5001050413698c9fcea4d77fb8d6028a27ac4558b2663fe892f45d6018']
};
let n=0;const check=(x,e)=>{if(!x)throw Error(e);n++},hash=x=>c.createHash('sha256').update(x).digest('hex');
const s={};for(const [role,[f,h]] of Object.entries(pins)){const st=fs.lstatSync(f);check(st.isFile()&&!st.isSymbolicLink(),'SOURCE_SCOPE_'+role);const b=fs.readFileSync(f);check(hash(b)===h,'SOURCE_DRIFT_'+role);s[role]=b.toString('utf8')}
const lines=s.gateway.split(/\r?\n/),match=lines[40]?.match(/await\s+([A-Za-z_$][A-Za-z0-9_$]*)\.createSocket\s*\(/),close=lines[56]?.match(/([A-Za-z_$][A-Za-z0-9_$]*)\.disconnect\s*\(/);
check(match&&close&&match[1]===close[1],'SESSION_ANCHORS');
check(/authenticated\s*[:=]\s*true/.test(lines[44]),'AUTH_INDICATOR');
check(/X904_DEVICE_SERIAL/.test(lines[18])&&!/getSerialNumber|getDeviceSerial/.test(s.gateway),'CONFIG_SERIAL_ONLY');
check(/this\.zklibTcp\s*=\s*new ZKLibTCP/.test(s.wrapper)&&/this\.connectionType\s*=\s*['"]tcp['"]/.test(s.wrapper)&&/this\.connectionType\s*=\s*['"]udp['"]/.test(s.wrapper),'WRAPPER_SHAPE');
check(/this\.socket\s*=\s*new net\.Socket\(\)/.test(s.tcp)&&/this\.socket\.connect\(/.test(s.tcp)&&/CMD_CONNECT/.test(s.tcp),'TCP_SHAPE');
check(!/remoteAddress|RemoteEndPoint|RemoteAddress/.test(s.collector)&&!/remoteAddress|RemoteEndPoint|RemoteAddress/.test(s.sender),'LEGACY_OBSERVER_NO_PEER');
const varName=match[1];
// Candidate only reads the existing native socket after the established call.
// It cannot sign machine binding or publish metadata; serial provenance absent.
const hook=[
 '    // SOURCE_ONLY: existing socket metadata, never open a new connection.',
 '    const scEndpointSocket = '+varName+'.connectionType === "tcp" ? '+varName+'.zklibTcp?.socket : null;',
 '    const scEndpointObserved = !!(scEndpointSocket && !scEndpointSocket.destroyed && scEndpointSocket.readyState === "open" && typeof scEndpointSocket.remoteAddress === "string" && Number.isInteger(scEndpointSocket.remotePort));',
 '    const scEndpointBindingStatus = scEndpointObserved ? "HOLD_MACHINE_SERIAL_UNOBSERVED" : "HOLD_PEER_UNAVAILABLE";',
 '    void scEndpointBindingStatus; // no publish, signature or actual authorization.'
];
const candidate=['throw new Error("SOURCE_ONLY_CANDIDATE_NOT_DEPLOYED");',...lines.slice(0,45),...hook,...lines.slice(45)].join('\n');
new vm.Script(s.gateway,{filename:'gateway-original.js'});new vm.Script(candidate,{filename:'gateway-inert-candidate.js'});check(candidate.startsWith('throw new Error("SOURCE_ONLY_CANDIDATE_NOT_DEPLOYED");'),'INERT_GUARD');
for(const token of ['createSocket','getAttendances','disconnect','executeCmd','getSerialNumber','getDeviceSerial','send','fetch']){
 const re=new RegExp('\\b'+token+'\\s*\\(','g');check((s.gateway.match(re)||[]).length===(candidate.match(re)||[]).length,'NO_NEW_CALL_'+token)
}
check(candidate.includes('HOLD_MACHINE_SERIAL_UNOBSERVED')&&candidate.includes('HOLD_PEER_UNAVAILABLE'),'FAIL_CLOSED');
for(const [role,[f,h]] of Object.entries(pins))check(hash(fs.readFileSync(f))===h,'SOURCE_UNCHANGED_'+role);
console.log(JSON.stringify({result:'GATEWAY_COLLECTOR_INERT_CANDIDATE_PASS',passed:n,candidateDigest:hash(candidate),sourceFiles:5,actualSourceChanged:0,actualMachineSerialObserved:false,actualBinding:false,deviceCommands:0,actualDeployment:false}));
