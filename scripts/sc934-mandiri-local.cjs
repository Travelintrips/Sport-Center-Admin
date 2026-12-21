// Run from a clean Windows checkout with the Vite test build already present.
// Local test only. No existing database service, session or environment file is used.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const full = process.argv.includes('--full');
const root = path.resolve(__dirname, '..');
const api = path.join(root, 'artifacts/api-server');
const ui = path.join(root, 'artifacts/sport-center/dist/public/index.html');
const bin = path.join(process.env.ProgramFiles, 'PostgreSQL/17/bin');
const env = {};
for (const k of ['Path','SystemRoot','TEMP','TMP','USERPROFILE','HOME','LOCALAPPDATA','APPDATA',
                 'ProgramFiles','ProgramFiles(x86)','ProgramData','ComSpec','PATHEXT','WINDIR','SystemDrive']) {
  if (process.env[k]) env[k] = process.env[k];
}
const port = '55445';
const dbname = 'pin700_pipeline_isolated';
const disposablePassword = crypto.randomBytes(24).toString('hex');
const dburl = '127.0.0.1:' + port + '/' + dbname;
const pg = (exe, args, extra={}) => cp.execFileSync(path.join(bin,exe+'.exe'), args, {
  cwd: api, env: {...env, ...extra}, encoding:'utf8', windowsHide:true, stdio:exe==='pg_ctl' ? 'ignore' : ['ignore','pipe','pipe']
});
assert.equal(process.platform, 'win32');
assert.match(pg('initdb',['--version']),/PostgreSQL\) 17\./);
assert.ok(fs.existsSync(ui));
assert.ok(fs.existsSync(path.join(api,'node_modules/jest/bin/jest.js')));
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'sc934-jest-'));
const data = path.join(dir,'pgdata');
const pw = path.join(dir,'init.tmp');
let started = false;
let stopped = false;
try {
  console.log('SC934 NODE',process.version,pg('initdb',['--version']).trim());
  console.log('UI_SHA256',crypto.createHash('sha256').update(fs.readFileSync(ui)).digest('hex'));
  fs.writeFileSync(pw,disposablePassword+'\n',{flag:'wx',mode:0o600});
  pg('initdb',['-D',data,'-U','postgres','--pwfile='+pw,'--auth=scram-sha-256','-E','UTF8','--locale=C']);
  fs.unlinkSync(pw);
  console.log('SC934_INIT=PASS');
  pg('pg_ctl',['-D',data,'-l',path.join(dir,'pg.log'),'-o','-h 127.0.0.1 -p '+port+' -c max_connections=50','-w','start']);
  started = true;
  console.log('SC934_PG_START=PASS');
  const connection = ['-U','postgres','-h','127.0.0.1','-p',port,'-w'];
  const pwEnv = {PGPASSWORD:disposablePassword};
  const owned = pg('psql',[...connection,'-d','postgres','-XAtc','SHOW data_directory'],pwEnv).trim();
  assert.equal(path.resolve(owned).toLowerCase(),path.resolve(data).toLowerCase());
  pg('createdb',[...connection,dbname],pwEnv);
  console.log('DISPOSABLE_POSTGRES_OWNERSHIP=PASS');
  const testEnv = {...env, NODE_ENV:'test', TZ:'Asia/Jakarta', SKIP_SECRET_MANAGER:'true',
    SESSION_SECRET:crypto.randomBytes(36).toString('hex'), SC934_MANDIRI_BROWSER:'1',
    GYM_PIN_PIPELINE_PG_URL:'postgresql://postgres:'+disposablePassword+'@'+dburl,
    SUPABASE_DATABASE_URL_DEV:'postgresql://sport_center_app:pipeline_local_only@'+dburl,
    GYM_X904_PAID_GYM_FAST_WAKE_ENABLED:'false', FORCE_COLOR:'0'};
  const res=cp.spawnSync(process.execPath,['--experimental-vm-modules','--require',path.join(__dirname,'sc934-loopback-only.cjs'),
    'node_modules/jest/bin/jest.js','--runInBand','--runTestsByPath','src/routes/__tests__/gymPublicPinPipeline.realPg.test.ts',
    ...(full ? [] : ['--testNamePattern','SC934 (browser|cancel|protected paid|guard)|finance-rejected receipt can subsequently be cancelled']),'--verbose=false','--testTimeout=90000'],{
    cwd:api,env:testEnv,windowsHide:true,encoding:'utf8',timeout:full ? 1200000 : 240000,maxBuffer:16777216});
  const logs=[res.stdout||'',res.stderr||''].join('\n').replace(/https?:\/\/[^\s"']+|postgres(?:ql)?:\/\/[^\s"']+/g,'<URL>')
    .replace(/(ticket|authorization|bearer|secret|token)[=: ]+[\w.=/-]{12,}/ig,'[redacted]')
    .replaceAll(disposablePassword,'[local]').replaceAll(testEnv.SESSION_SECRET,'[local]');
  const evidence = logs.split('\n').filter(line=>/^\s*SC934 |ISOLATED_CLOCK_RESTORED|^Tests:|^Time:|^Test Suites:/.test(line));
  console.log(evidence.join('\n'));
  if(res.status!==0) {
    const lines=logs.split('\n');
    const failures=lines.flatMap((line,i)=> /^\s*● .*›/.test(line) ? lines.slice(i,i+42) : []);
    console.log(failures.join('\n'));
    console.log(logs.slice(-3200));
  }
  if(res.error) throw new Error('Test process failed: '+res.error.code);
  const ok = res.status===0 && (full ? /Tests:\s+312 passed, 312 total/.test(logs) : /\b15 passed,/.test(logs)) && (logs.match(/CANCEL_PASS/g)||[]).length===6 &&
    (logs.match(/PAID_LIFECYCLE_PASS/g)||[]).length===4 && (logs.match(/BROWSER_PASS/g)||[]).length===2 &&
    logs.includes('SC934 ROLLBACK_PASS') && logs.includes('SC934 KEEP_HISTORY_PASS') &&
    logs.includes('ISOLATED_CLOCK_RESTORED') && logs.includes('"restored":true');
  console.log('SC934_RESULT='+(ok?'PASS':'INCOMPLETE')+' jest_exit='+res.status);
  process.exitCode=ok?0:1;
} catch(error) {
  console.error('SC934_SETUP_FAILED',String(error.message).replaceAll(disposablePassword,'[local]').slice(0,1000));
  process.exitCode=1;
} finally {
  if(fs.existsSync(pw)) fs.unlinkSync(pw);
  if(fs.existsSync(path.join(data,'postmaster.pid'))) {
    pg('pg_ctl',['-D',data,'-m','fast','-w','stop']);
    stopped=true;
  }
  if(!started || stopped || !fs.existsSync(path.join(data,'postmaster.pid'))) {
    fs.rmSync(dir,{force:true,recursive:true,maxRetries:4,retryDelay:250});
    console.log('DISPOSABLE_POSTGRES_REMOVED='+!fs.existsSync(dir));
  }
}
