// Supplemental evidence review for PR 1004 ONLY. Not an Actions status check,
// live gate substitute, release authorization, issuer enrollment, or signer.
import { createHash, verify } from 'node:crypto';

const REPO = 'Travelintrips/Sport-Center-Admin';
const SCHEMA = 'sc1004-supplemental-dev-evidence/v1';
const HEX40 = /^[a-f0-9]{40}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const GATES = new Set(['sport-center-x904-rls-parity', 'shared-dev-sql-integrity']);
const FIELDS = ['schema','repository','pr','headSha','baseSha','checkoutSha',
  'checkoutTreeSha','runId','runAttempt','gate','nonce','manifestSha256',
  'issuedAt','expiresAt','keyId','readOnly','exitCode','logSha256','finishedAt'];
const integer = v => Number.isSafeInteger(v) && v >= 0;
const check = (v, reason) => { if (!v) throw new Error(reason); };
const hash = v => createHash('sha256').update(v).digest('hex');
function canonical(v) {
  if (v === null || typeof v === 'string' || typeof v === 'boolean' || integer(v)) return JSON.stringify(v);
  if (v && Object.getPrototypeOf(v) === Object.prototype)
    return '{' + Object.keys(v).sort().map(k => JSON.stringify(k)+':'+canonical(v[k])).join(',') + '}';
  throw new Error('INVALID_VALUE');
}
function exactShape(v, keys) {
  return v && Object.getPrototypeOf(v) === Object.prototype &&
    JSON.stringify(Object.keys(v).sort()) === JSON.stringify([...keys].sort());
}
// expected must come from an independent, authorized source, not from the proof.
// No default key or trust anchor is embedded. This verifies format and signature,
// not the authority of the issuer, the underlying execution, or CI eligibility.
export function verifySupplementalEvidence(expected, payload, signature, publicKey, now) {
  const context = FIELDS.filter(k => !['readOnly','exitCode','logSha256','finishedAt'].includes(k));
  check(exactShape(expected,context) && exactShape(payload,FIELDS),'INVALID_FIELDS');
  check(expected.schema === SCHEMA && expected.repository === REPO && expected.pr === 1004,'WRONG_SUBJECT');
  for (const k of ['headSha','baseSha','checkoutSha','checkoutTreeSha']) check(typeof expected[k] === 'string' && HEX40.test(expected[k]),'BAD_REVISION');
  for (const k of ['keyId','nonce','manifestSha256']) check(typeof expected[k] === 'string' && HEX64.test(expected[k]),'BAD_DIGEST');
  check(GATES.has(expected.gate) && typeof expected.runId === 'string' && /^[1-9][0-9]{0,19}$/.test(expected.runId) && integer(expected.runAttempt) && expected.runAttempt > 0,'BAD_RUN');
  check(integer(now) && integer(expected.issuedAt) && integer(expected.expiresAt) &&
    expected.expiresAt - expected.issuedAt === 900 && expected.issuedAt <= now && now < expected.expiresAt,'EXPIRED');
  check(context.every(k => payload[k] === expected[k]),'CONTEXT_MISMATCH');
  check(publicKey?.type === 'public' && publicKey.asymmetricKeyType === 'ed25519' &&
    hash(publicKey.export({type:'spki',format:'der'})) === expected.keyId,'UNENROLLED_KEY');
  check(payload.readOnly === true && payload.exitCode === 0 && typeof payload.logSha256 === 'string' &&
    HEX64.test(payload.logSha256) && !/^0+$/.test(payload.logSha256) && integer(payload.finishedAt) &&
    payload.finishedAt >= expected.issuedAt && payload.finishedAt <= now,'INVALID_RESULT');
  check(Buffer.isBuffer(signature) && signature.length === 64 && verify(null,Buffer.from(canonical(payload)),publicKey,signature),'INVALID_SIGNATURE');
  return Object.freeze({signatureVerified:true,scope:'supplemental-review-only',
    ciAuthorized:false,releaseAuthorized:false});
}
