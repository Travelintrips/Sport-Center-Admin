// Host-only SQL planner. This isn't a public API or replacement for the direct
// ledger publish_evidence gate. Existing connector auth is a trusted admin path.
// Execute the whole transaction once, only after authenticated Owner authorization.
const {project}=require('./qaConnectorEnrollment.cjs');
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const refer=x=>typeof x==='string'&&/^sha256:[a-f0-9]{64}$/.test(x);
const iso=x=>typeof x==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(x)&&Number.isFinite(Date.parse(x));
const requireOk=x=>{if(!x)throw Error('INVALID_CONNECTOR_ENROLLMENT_PLAN')};
const literal=x=>"'"+x+"'"; // caller validates every literal using strict alphabets
const flows=['ADMIN_PIN','LAPANGAN_PIN','MANDIRI_PIN','ADMIN_VIS','LAPANGAN_VIS','MANDIRI_VIS'];
function sql(plan,{target,fixture=false,now=Date.now()}){
 requireOk(target===(fixture?'DISPOSABLE_QA_ONLY':project)&&plan?.provenance==='DEV_CONNECTOR_ATTESTATION'&&['proofDigest','reviewedProofDigest','pairDigest','approvalDigest','roster'].every(k=>digest(plan[k]))&&refer(plan.pair?.PIN)&&refer(plan.pair?.VIS)&&plan.pair.PIN!==plan.pair.VIS&&iso(plan.observedAt)&&iso(plan.expiresAt)&&Date.parse(plan.observedAt)<=now&&now-Date.parse(plan.observedAt)<=300000&&Date.parse(plan.expiresAt)>now&&Date.parse(plan.expiresAt)<=Date.parse(plan.observedAt)+300000&&Number.isSafeInteger(plan.pr)&&plan.pr>0&&Number.isSafeInteger(plan.reviewId)&&plan.reviewId>0&&/^[a-f0-9]{40}$/.test(plan.head));
 const db=fixture?'x904_qa_durable_fixture':'postgres',actor=fixture?'qa_fixture_admin':'postgres';
 const vals=[plan.pair.PIN,plan.pair.VIS,plan.observedAt,plan.expiresAt,plan.roster,plan.proofDigest,plan.reviewedProofDigest,plan.pairDigest,plan.approvalDigest,plan.head].map(literal);
 const [pin,vis,obs,exp,roster,proof,reviewed,pair,approval,head]=vals;
 return `BEGIN;
SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='15s';
DO $$ BEGIN
 IF current_database() <> '${db}' OR session_user <> '${actor}' OR current_user<>session_user THEN RAISE EXCEPTION 'TARGET_MISMATCH'; END IF;
 IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('sc_qa_x904_owner','sc_qa_x904_evidence','sc_qa_x904_writer','sc_qa_x904_auditor') AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls)<>4 THEN RAISE EXCEPTION 'ROLE_GUARD'; END IF;
 IF EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid WHERE r.rolname LIKE 'sc_qa_x904_%' AND (m.set_option OR m.inherit_option)) THEN RAISE EXCEPTION 'ACTIVE_QA_MEMBERSHIP'; END IF;
END $$;
-- Existing dormant admin membership; transactional only, reverted before COMMIT.
GRANT sc_qa_x904_owner TO CURRENT_USER WITH SET TRUE, INHERIT FALSE;
SET LOCAL ROLE sc_qa_x904_owner;
SELECT pg_advisory_xact_lock(95620261222);
DO $$ BEGIN
 IF to_regclass('sc_x904_qa.connector_enrollment') IS NOT NULL THEN RAISE EXCEPTION 'ONE_TIME_ALREADY_RECORDED'; END IF;
 IF EXISTS(SELECT 1 FROM sc_x904_qa.evidence) OR EXISTS(SELECT 1 FROM sc_x904_qa.booking_case) THEN RAISE EXCEPTION 'EXISTING_LEDGER_PRESERVE'; END IF;
 IF ${obs}::timestamptz>clock_timestamp() OR ${obs}::timestamptz<clock_timestamp()-interval '5 minutes' OR ${exp}::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'STALE_AUTHORIZATION'; END IF;
END $$;
CREATE TABLE sc_x904_qa.connector_enrollment(
 singleton boolean PRIMARY KEY CHECK(singleton),
 pin_ref text NOT NULL CHECK(pin_ref ~ '^sha256:[a-f0-9]{64}$'),
 vis_ref text NOT NULL CHECK(vis_ref ~ '^sha256:[a-f0-9]{64}$' AND vis_ref<>pin_ref),
 observed_at timestamptz NOT NULL, accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 roster_digest text NOT NULL CHECK(roster_digest ~ '^[a-f0-9]{64}$'),
 proof_digest text NOT NULL CHECK(proof_digest ~ '^[a-f0-9]{64}$'),
 reviewed_proof_digest text NOT NULL CHECK(reviewed_proof_digest ~ '^[a-f0-9]{64}$'),
 pair_digest text NOT NULL CHECK(pair_digest ~ '^[a-f0-9]{64}$'),
 approval_digest text NOT NULL CHECK(approval_digest ~ '^[a-f0-9]{64}$'),
 review_pr integer NOT NULL CHECK(review_pr>0), review_id bigint NOT NULL CHECK(review_id>0),
 review_head text NOT NULL CHECK(review_head ~ '^[a-f0-9]{40}$'),
 provenance text NOT NULL CHECK(provenance='DEV_CONNECTOR_ATTESTATION'),
 CHECK(accepted_at>=observed_at AND accepted_at-observed_at<=interval '5 minutes')
);
ALTER TABLE sc_x904_qa.connector_enrollment ENABLE ROW LEVEL SECURITY;
ALTER TABLE sc_x904_qa.connector_enrollment FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_only ON sc_x904_qa.connector_enrollment TO sc_qa_x904_owner USING(true) WITH CHECK(true);
REVOKE ALL ON sc_x904_qa.connector_enrollment FROM PUBLIC,anon,authenticated,service_role,sc_qa_x904_evidence,sc_qa_x904_writer,sc_qa_x904_auditor;
INSERT INTO sc_x904_qa.connector_enrollment(singleton,pin_ref,vis_ref,observed_at,roster_digest,proof_digest,reviewed_proof_digest,pair_digest,approval_digest,review_pr,review_id,review_head,provenance)
VALUES(true,${pin},${vis},${obs},${roster},${proof},${reviewed},${pair},${approval},${plan.pr},${plan.reviewId},${head},'DEV_CONNECTOR_ATTESTATION');
RESET ROLE;
GRANT sc_qa_x904_owner TO CURRENT_USER WITH SET FALSE, INHERIT FALSE;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid WHERE r.rolname LIKE 'sc_qa_x904_%' AND (m.set_option OR m.inherit_option)) THEN RAISE EXCEPTION 'MEMBERSHIP_CLEANUP_FAILED'; END IF;
 IF ${exp}::timestamptz<=clock_timestamp() THEN RAISE EXCEPTION 'APPROVAL_EXPIRED_BEFORE_COMMIT'; END IF;
END $$;
COMMIT;`;
}
const readback=`SELECT flow,kind,(CASE kind WHEN 'PIN' THEN pin_ref ELSE vis_ref END IS NOT NULL) AS mapped,
 pin_ref<>vis_ref AS distinct_pair, provenance, observed_at, accepted_at,
 (observed_at BETWEEN clock_timestamp()-interval '5 minutes' AND clock_timestamp()) AS fresh_at_readback,
 false AS physical_acceptance,false AS booking_write,false AS device_command
 FROM sc_x904_qa.connector_enrollment CROSS JOIN (VALUES ${flows.map(f=>"('"+f+"','"+f.split('_').pop()+"')").join(',')}) AS f(flow,kind) ORDER BY flow;`;
function exactReadback(plan){
 requireOk(refer(plan?.pair?.PIN)&&refer(plan?.pair?.VIS)&&['proofDigest','pairDigest','approvalDigest'].every(k=>digest(plan[k])));
 return readback.replace('pin_ref<>vis_ref AS distinct_pair,','pin_ref<>vis_ref AS distinct_pair, (pin_ref='+literal(plan.pair.PIN)+' AND vis_ref='+literal(plan.pair.VIS)+' AND proof_digest='+literal(plan.proofDigest)+' AND pair_digest='+literal(plan.pairDigest)+' AND approval_digest='+literal(plan.approvalDigest)+') AS exact_reviewed_binding,');
}
module.exports={sql,readback,exactReadback};
