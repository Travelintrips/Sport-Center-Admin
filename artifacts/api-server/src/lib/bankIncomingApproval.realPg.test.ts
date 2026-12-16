import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";

const url = process.env.SC_BANK_INCOMING_QA_URL;
const isolated = url && /^postgresql:\/\/[^@/]+@127\.0\.0\.1:55445\/sc_bank_income_isolated$/.test(url)
  && url === process.env.SUPABASE_DATABASE_URL_DEV && !process.env.SUPABASE_DATABASE_URL;
if (url && !isolated) throw new Error("BANK_INCOME_QA_REQUIRES_EXACT_DISPOSABLE_DATABASE");

(isolated ? describe : describe.skip)("actual PostgreSQL 17 incoming bank approval", () => {
  let database: typeof import("@workspace/db");
  let approval: typeof import("./bankIncomingApproval");
  let posting: typeof import("./bankPostingEvidence");
  beforeAll(async () => {
    database = await import("@workspace/db");
    approval = await import("./bankIncomingApproval");
    posting = await import("./bankPostingEvidence");
    await database.pool.query(`CREATE SCHEMA sport_center;
      CREATE TABLE sport_center.bank_mutations (
        id serial PRIMARY KEY, company_id integer, bank_account_id text, transaction_date text NOT NULL,
        description text NOT NULL, credit_amount numeric(14,2), debit_amount numeric(14,2), amount numeric(14,2) NOT NULL,
        direction text NOT NULL, mutation_key text NOT NULL UNIQUE, normalized_description text, provider_name text,
        provider_detection_source text, provider_order_id text, raw_payload jsonb, status text NOT NULL,
        matched_payment_id integer, matched_order_id integer, uploaded_proof_url text, transaction_type text,
        tax_type text, tax_period text, tax_payment_reference text, accounting_posted boolean NOT NULL DEFAULT false,
        journal_id text, approved_by text, approved_at timestamptz, rejected_by text, rejected_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        source_classification text, canonical_key text UNIQUE, uat_marker text);
      CREATE TABLE sport_center.bank_reconciliation_matches (
        id serial PRIMARY KEY, mutation_id integer NOT NULL REFERENCES sport_center.bank_mutations(id),
        candidate_type text NOT NULL, candidate_id integer NOT NULL, match_score integer NOT NULL,
        match_reason text, amount_match boolean NOT NULL, date_match boolean NOT NULL, name_match boolean NOT NULL,
        order_id_match boolean NOT NULL, proof_match boolean NOT NULL, status_valid_match boolean NOT NULL,
        tolerance_used boolean NOT NULL, note text, status text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE sport_center.sport_payments (id integer PRIMARY KEY, booking_id integer NOT NULL,
        amount numeric NOT NULL, status text NOT NULL, net_amount numeric, mdr_amount numeric DEFAULT 0);
      CREATE TABLE sport_center.sport_payment_allocations (payment_id integer NOT NULL, booking_id integer NOT NULL, amount numeric NOT NULL); `);
  });
  afterAll(async () => { await database?.pool.end(); });
  async function fixture(key: string, classification: string | null = "bank_statement", score = 100, kind = "payment") {
    const m = (await database.pool.query(`INSERT INTO sport_center.bank_mutations
      (company_id,bank_account_id,transaction_date,description,amount,credit_amount,debit_amount,direction,mutation_key,status,source_classification,canonical_key)
      VALUES(1,'fixture-bank','2026-12-01','synthetic test only',300000,300000,0,'IN',$1,'auto_matched',$2,$3) RETURNING id`, [key,classification,`fixture-${key}`])).rows[0].id as number;
    const ids: number[] = [];
    for (const candidateId of [101,102]) ids.push((await database.pool.query(`INSERT INTO sport_center.bank_reconciliation_matches
      (mutation_id,candidate_type,candidate_id,match_score,amount_match,date_match,name_match,order_id_match,proof_match,status_valid_match,tolerance_used,status)
      VALUES($1,$2,$3,$4,true,true,false,true,false,true,false,'candidate') RETURNING id`,[m,kind,candidateId,score])).rows[0].id);
    return { m, ids };
  }
  test("two concurrent approvals cannot claim one bank mutation twice; generic reset cannot recycle it", async () => {
    const { m, ids } = await fixture("BANK-REF-ONE");
    const attempts = await Promise.allSettled(ids.map(matchId => approval.claimIncomingBankMatch(m,{matchId},"fixture-reviewer")));
    expect(attempts.map(x => x.status).sort()).toEqual(["fulfilled","rejected"]);
    const denied = attempts.find(x => x.status === "rejected") as PromiseRejectedResult;
    expect(denied.reason).toHaveProperty("code", "BANK_MUTATION_ALREADY_APPROVED");
    const row = (await database.pool.query("SELECT status,matched_payment_id,approved_by FROM sport_center.bank_mutations WHERE id=$1",[m])).rows[0];
    expect(row.status).toBe("approved"); expect([101,102]).toContain(row.matched_payment_id);
    expect((await database.pool.query("SELECT count(*)::int n FROM sport_center.bank_reconciliation_matches WHERE mutation_id=$1 AND status='approved'",[m])).rows[0].n).toBe(1);
    expect(await database.db.update(database.bankMutationsTable).set({status:"unmatched"}).where(approval.bankMutationResetAllowed(m)).returning({id:database.bankMutationsTable.id})).toEqual([]);
  });
  test("rejects generated and unclassified incoming sources without changing candidate or mutation status", async () => {
    for (const [key,classification,code] of [["SC-MBP-51","bank_statement","APPLICATION_GENERATED_BANK_MUTATION"],["BANK-UNCLASSIFIED",null,"BANK_STATEMENT_SOURCE_REQUIRED"]] as const) {
      const {m,ids} = await fixture(key,classification);
      await expect(approval.claimIncomingBankMatch(m,{matchId:ids[0]},"fixture-reviewer")).rejects.toHaveProperty("code",code);
      expect((await database.pool.query("SELECT status FROM sport_center.bank_mutations WHERE id=$1",[m])).rows[0].status).toBe("auto_matched");
      expect((await database.pool.query("SELECT count(*)::int n FROM sport_center.bank_reconciliation_matches WHERE mutation_id=$1 AND status='candidate'",[m])).rows[0].n).toBe(2);
    }
  });
  test("rejects a low-score or missing actual rule candidate", async () => {
    const {m,ids} = await fixture("BANK-LOW-SCORE","bank_statement",50);
    await expect(approval.claimIncomingBankMatch(m,{matchId:ids[0]},"fixture-reviewer")).rejects.toHaveProperty("code","BANK_MATCH_RULE_REQUIRED");
    await expect(approval.claimIncomingBankMatch(m,{candidateType:"payment",candidateId:999},"fixture-reviewer")).rejects.toHaveProperty("code","BANK_MATCH_RULE_REQUIRED");
    expect((await database.pool.query("SELECT status FROM sport_center.bank_mutations WHERE id=$1",[m])).rows[0].status).toBe("auto_matched");
  });
  test("new direct posting requires the exact approved, correctly scoped bank evidence", async () => {
    await database.pool.query("INSERT INTO sport_center.sport_payments(id,booking_id,amount,status) VALUES (101,201,300000,'confirmed'),(102,202,300000,'confirmed')");
    const input = {paymentId:101,bookingId:201,companyId:1,bankAccountId:"fixture-bank"};
    const client = await database.pool.connect();
    try {
      await client.query("BEGIN");
      await expect(posting.assertIncomingBankPostingEvidence(client,{...input,companyId:8})).rejects.toThrow("BANK_POSTING_EVIDENCE_REQUIRED");
      await expect(posting.assertIncomingBankPostingEvidence(client,{...input,bankAccountId:"other-bank"})).rejects.toThrow("BANK_POSTING_EVIDENCE_REQUIRED");
      await client.query("ROLLBACK");
    } finally { client.release(); }
    const {m,ids} = await fixture("BANK-POSTING-EVIDENCE");
    // Isolate this scenario from the concurrency fixture's payment IDs.
    await database.pool.query("UPDATE sport_center.bank_reconciliation_matches SET candidate_id=301 WHERE id=$1",[ids[0]]);
    await database.pool.query("INSERT INTO sport_center.sport_payments(id,booking_id,amount,status) VALUES (301,401,300000,'confirmed'),(302,402,300000,'confirmed')");
    const source = {paymentId:301,bookingId:401,companyId:1,bankAccountId:"fixture-bank"};
    const tx = await database.pool.connect();
    try {
      await tx.query("BEGIN");
      await expect(posting.assertIncomingBankPostingEvidence(tx,source)).rejects.toThrow("BANK_POSTING_EVIDENCE_REQUIRED");
      await tx.query("ROLLBACK");
      await approval.claimIncomingBankMatch(m,{matchId:ids[0]},"fixture-reviewer");
      await tx.query("BEGIN");
      await expect(posting.assertIncomingBankPostingEvidence(tx,source)).resolves.toBeUndefined();
      await expect(posting.assertIncomingBankPostingEvidence(tx,{...source,paymentId:302,bookingId:402})).rejects.toThrow("BANK_POSTING_EVIDENCE_REQUIRED");
      await tx.query("ROLLBACK");
      const duplicate = await fixture("BANK-AMBIGUOUS-EVIDENCE");
      await database.pool.query("UPDATE sport_center.bank_reconciliation_matches SET candidate_id=301 WHERE id=$1",[duplicate.ids[0]]);
      await approval.claimIncomingBankMatch(duplicate.m,{matchId:duplicate.ids[0]},"fixture-reviewer");
      await tx.query("BEGIN");
      await expect(posting.assertIncomingBankPostingEvidence(tx,source)).rejects.toThrow("BANK_POSTING_EVIDENCE_REQUIRED");
      await tx.query("ROLLBACK");
    } finally { tx.release(); }
  });
  test("group posting accepts a sole full allocation, but not overlapping allocations", async () => {
    const {m,ids} = await fixture("BANK-GROUP-POST","bank_statement",100,"group_payment");
    await database.pool.query("UPDATE sport_center.bank_reconciliation_matches SET candidate_id=501 WHERE id=$1",[ids[0]]);
    await database.pool.query("INSERT INTO sport_center.sport_payments(id,booking_id,amount,status) VALUES (601,501,300000,'confirmed'),(602,502,100000,'confirmed')");
    await database.pool.query("INSERT INTO sport_center.sport_payment_allocations VALUES(601,501,200000),(601,502,100000)");
    await approval.claimIncomingBankMatch(m,{matchId:ids[0]},"fixture-reviewer");
    const input = {paymentId:601,bookingId:501,companyId:1,bankAccountId:"fixture-bank"};
    const tx = await database.pool.connect();
    try {
      await tx.query("BEGIN");
      await expect(posting.assertIncomingBankPostingEvidence(tx,input)).resolves.toBeUndefined();
      await tx.query("ROLLBACK");
      await database.pool.query("INSERT INTO sport_center.sport_payment_allocations VALUES(602,502,100000)");
      await tx.query("BEGIN");
      await expect(posting.assertIncomingBankPostingEvidence(tx,input)).rejects.toThrow("BANK_POSTING_EVIDENCE_REQUIRED");
      await tx.query("ROLLBACK");
    } finally { tx.release(); }
  });
  test("a rule-backed group keeps one mutation claim and one group linkage", async () => {
    const {m,ids} = await fixture("BANK-GROUP","bank_statement",100,"group_payment");
    await approval.claimIncomingBankMatch(m,{matchId:ids[0]},"fixture-reviewer");
    expect((await database.pool.query("SELECT matched_payment_id,matched_order_id FROM sport_center.bank_mutations WHERE id=$1",[m])).rows[0]).toEqual({matched_payment_id:null,matched_order_id:101});
  });
});
