import { afterAll, beforeAll, describe, expect, test } from "@jest/globals";

const url = process.env.SC_BANK_INCOMING_QA_URL;
const isolated = url && /^postgresql:\/\/[^@/]+@127\.0\.0\.1:55445\/sc_bank_income_isolated$/.test(url)
  && url === process.env.SUPABASE_DATABASE_URL_DEV && !process.env.SUPABASE_DATABASE_URL;
if (url && !isolated) throw new Error("BANK_INCOME_QA_REQUIRES_EXACT_DISPOSABLE_DATABASE");

(isolated ? describe : describe.skip)("actual PostgreSQL 17 incoming bank approval", () => {
  let database: typeof import("@workspace/db");
  let approval: typeof import("./bankIncomingApproval");
  let posting: typeof import("./bankPostingEvidence");
  let projection: typeof import("./bankOfficialProjection");
  beforeAll(async () => {
    database = await import("@workspace/db");
    approval = await import("./bankIncomingApproval");
    posting = await import("./bankPostingEvidence");
    projection = await import("./bankOfficialProjection");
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
        source_classification text, canonical_key text UNIQUE, uat_marker text,
        source text,source_app text,source_module text,source_table text,source_id text);
      CREATE TABLE sport_center.bank_reconciliation_matches (
        id serial PRIMARY KEY, mutation_id integer NOT NULL REFERENCES sport_center.bank_mutations(id),
        candidate_type text NOT NULL, candidate_id integer NOT NULL, match_score integer NOT NULL,
        match_reason text, amount_match boolean NOT NULL, date_match boolean NOT NULL, name_match boolean NOT NULL,
        order_id_match boolean NOT NULL, proof_match boolean NOT NULL, status_valid_match boolean NOT NULL,
        tolerance_used boolean NOT NULL, note text, status text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE sport_center.sport_payments (id integer PRIMARY KEY, booking_id integer NOT NULL,
        amount numeric NOT NULL, status text NOT NULL, net_amount numeric, mdr_amount numeric DEFAULT 0);
      CREATE TABLE sport_center.sport_payment_allocations (payment_id integer NOT NULL, booking_id integer NOT NULL, amount numeric NOT NULL);
      CREATE TABLE public.company_bank_accounts (id integer PRIMARY KEY,company_id integer,account_number text,is_active boolean);
      INSERT INTO public.company_bank_accounts VALUES(17,1,'fixture-sc-account',true);
      CREATE TABLE public.bank_sheet_configs (id integer PRIMARY KEY,company_id integer,bank_account_id integer,is_active boolean,sheet_id text,tab_name text);
      CREATE TABLE sport_center.bank_import_source_mappings (source_type text,source_id text,worksheet_name text,company_id integer,bank_account_id text,is_active boolean);
      CREATE TABLE public.bank_mutations (id serial PRIMARY KEY,canonical_key text UNIQUE,source_classification text,source text,
        direction text,suspected_duplicate boolean,company_id integer,bank_account_id text,sheet_config_id integer,
        transaction_date text,amount numeric,credit_amount numeric,debit_amount numeric,accounting_posted boolean,
        linked_transaction_id integer,journal_entry_id integer,description text,normalized_description text,provider_name text,provider_order_id text);
      CREATE TABLE public.bank_reconciliation_matches (mutation_id integer,status text);
      INSERT INTO public.bank_sheet_configs VALUES(1,1,17,true,'fixture-sheet','bank');
      INSERT INTO sport_center.bank_import_source_mappings VALUES('google_sheet','fixture-sheet','bank',1,'17',true);
 `);
  });
  afterAll(async () => { await database?.pool.end(); });
  async function fixture(key: string, classification: string | null = "bank_statement", score = 100, kind = "payment") {
    const m = (await database.pool.query(`INSERT INTO sport_center.bank_mutations
      (company_id,bank_account_id,transaction_date,description,amount,credit_amount,debit_amount,direction,mutation_key,status,source_classification,canonical_key)
      VALUES(1,'17','2026-12-01','synthetic test only',300000,300000,0,'IN',$1,'auto_matched',$2,$3) RETURNING id`, [key,classification,`fixture-${key}`])).rows[0].id as number;
    if (classification === "bank_statement" && !key.startsWith("SC-")) {
      await database.pool.query(`INSERT INTO public.bank_mutations
        (canonical_key,source_classification,source,direction,suspected_duplicate,company_id,bank_account_id,sheet_config_id,
         transaction_date,amount,credit_amount,debit_amount,accounting_posted)
        VALUES($1,'actual_bank_mutation','google_sheet','IN',false,1,'17',1,'2026-12-01',300000,300000,0,false)`,[`fixture-${key}`]);
      await database.pool.query(`UPDATE sport_center.bank_mutations SET source_app='bizportal',source_table='bank_mutations',
        source_id=(SELECT id::text FROM public.bank_mutations WHERE canonical_key=$1) WHERE id=$2`,[`fixture-${key}`,m]);

    }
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
  test("configured central import projects only the genuine unclaimed mutation and never duplicates it", async () => {
    await database.pool.query(`INSERT INTO public.bank_sheet_configs VALUES(2,1,17,true,'fixture-sheet-2','bank-2');
      INSERT INTO public.bank_mutations
        (canonical_key,source_classification,source,direction,suspected_duplicate,company_id,bank_account_id,sheet_config_id,transaction_date,amount,credit_amount,debit_amount,accounting_posted,description)
        VALUES('official-projection-fixture','actual_bank_mutation','google_sheet','IN',false,1,'17',2,'2026-12-02',123000,123000,0,false,'fixture receipt'),
          ('synthetic-projection-fixture','synthetic','google_sheet','IN',false,1,'17',2,'2026-12-02',123000,123000,0,false,'fixture synthetic'),
          ('posted-projection-fixture','actual_bank_mutation','google_sheet','IN',false,1,'17',2,'2026-12-02',123000,123000,0,true,'fixture posted');`);
    const input={sheetId:"fixture-sheet-2",worksheetName:"bank-2",companyId:1,bankAccountId:"fixture-sc-account",providerName:"mandiri_direct"};
    expect(await projection.importOfficialIncomingProjections(input)).toBe(0);
    await database.pool.query("INSERT INTO sport_center.bank_import_source_mappings VALUES('google_sheet','fixture-sheet-2','bank-2',1,'fixture-sc-account',true)");
    expect(await projection.importOfficialIncomingProjections({...input,bankAccountId:"18"})).toBe(0);
    expect(await projection.importOfficialIncomingProjections({...input,worksheetName:"other"})).toBe(0);
    await database.pool.query("INSERT INTO public.company_bank_accounts VALUES(18,1,'fixture-sc-account',true)");
    expect(await projection.importOfficialIncomingProjections(input)).toBe(0);
    await database.pool.query("DELETE FROM public.company_bank_accounts WHERE id=18");
    const imports = await Promise.all([projection.importOfficialIncomingProjections(input),projection.importOfficialIncomingProjections(input)]);
    expect(imports.sort()).toEqual([0,1]);
    expect(await projection.importOfficialIncomingProjections(input)).toBe(0);
    const rows=(await database.pool.query("SELECT id,source_classification,canonical_key,bank_account_id FROM sport_center.bank_mutations WHERE canonical_key LIKE '%projection-fixture'")).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({canonical_key:"official-projection-fixture",source_classification:"bank_statement",bank_account_id:"fixture-sc-account"});
    expect(await approval.bankOriginBlock(rows[0].id)).toBeNull();
    await database.pool.query("UPDATE sport_center.bank_import_source_mappings SET is_active=false WHERE source_id='fixture-sheet-2'");
    expect(await approval.bankOriginBlock(rows[0].id)).toBe("BANK_OFFICIAL_SOURCE_NOT_VERIFIED");
    await database.pool.query("UPDATE sport_center.bank_import_source_mappings SET is_active=true WHERE source_id='fixture-sheet-2'");
    await database.pool.query("UPDATE public.bank_mutations SET canonical_key='changed-official-projection-fixture',transaction_date='2026-12-03' WHERE canonical_key='official-projection-fixture'");
    expect(await projection.importOfficialIncomingProjections(input)).toBe(0);
    expect(await approval.bankOriginBlock(rows[0].id)).toBe("BANK_OFFICIAL_SOURCE_NOT_VERIFIED");

    await database.pool.query("UPDATE public.bank_sheet_configs SET is_active=false WHERE id=2");
    expect(await approval.bankOriginBlock(rows[0].id)).toBe("BANK_OFFICIAL_SOURCE_NOT_VERIFIED");
    expect(await projection.importOfficialIncomingProjections(input)).toBe(0);
  });
  test("a self-declared bank statement cannot substitute for active, correctly scoped, unused central evidence", async () => {
    for (const mode of ["missing", "inactive", "wrong-account", "posted", "claimed", "duplicate", "changed-amount"] as const) {
      const key = "BANK-UNVERIFIED-" + mode;
      const {m,ids} = await fixture(key);
      const canonical = `fixture-${key}`;
      if (mode === "missing") await database.pool.query("DELETE FROM public.bank_mutations WHERE canonical_key=$1",[canonical]);
      if (mode === "inactive") await database.pool.query("UPDATE public.bank_sheet_configs SET is_active=false WHERE id=1");
      if (mode === "wrong-account") await database.pool.query("UPDATE public.bank_mutations SET bank_account_id='18' WHERE canonical_key=$1",[canonical]);
      if (mode === "posted") await database.pool.query("UPDATE public.bank_mutations SET accounting_posted=true WHERE canonical_key=$1",[canonical]);
      if (mode === "claimed") await database.pool.query("INSERT INTO public.bank_reconciliation_matches SELECT id,'approved' FROM public.bank_mutations WHERE canonical_key=$1",[canonical]);
      if (mode === "duplicate") await database.pool.query("UPDATE public.bank_mutations SET suspected_duplicate=true WHERE canonical_key=$1",[canonical]);
      if (mode === "changed-amount") await database.pool.query("UPDATE public.bank_mutations SET amount=290000,credit_amount=290000 WHERE canonical_key=$1",[canonical]);
      await expect(approval.claimIncomingBankMatch(m,{matchId:ids[0]},"fixture-reviewer")).rejects.toHaveProperty("code","BANK_OFFICIAL_SOURCE_NOT_VERIFIED");
      await database.pool.query("UPDATE public.bank_sheet_configs SET is_active=true WHERE id=1");
      expect((await database.pool.query("SELECT status FROM sport_center.bank_mutations WHERE id=$1",[m])).rows[0].status).toBe("auto_matched");
    }
  });
  test("central receipt claim holding the existing row lock wins and SC approval rechecks", async () => {
    const key = "BANK-CROSS-APP-LOCK";
    const {m,ids} = await fixture(key);
    const owner = await database.pool.connect();
    let claim: Promise<unknown> | undefined;
    try {
      await owner.query("BEGIN");
      await owner.query("SELECT id FROM public.bank_mutations WHERE canonical_key=$1 FOR UPDATE",[`fixture-${key}`]);
      // Catch immediately to avoid an unhandled rejection and verify after release.
      claim = approval.claimIncomingBankMatch(m,{matchId:ids[0]},"fixture-sc-reviewer").then(
        () => ({unexpectedApproval:true}), error => ({code:error.code}));
      let waited = false;
      for (let poll=0;poll<50;poll++) {
        await owner.query("SELECT pg_stat_clear_snapshot()");
        const locks = await owner.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))");
        if (locks.rows[0].n>0) { waited=true; break; }
        await new Promise(resolve => setTimeout(resolve,20));
      }
      expect(waited).toBe(true);
      await owner.query("UPDATE public.bank_mutations SET accounting_posted=true,journal_entry_id=987 WHERE canonical_key=$1",[`fixture-${key}`]);
      await owner.query("COMMIT");
      await expect(claim).resolves.toEqual({code:"BANK_OFFICIAL_SOURCE_NOT_VERIFIED"});
      expect((await database.pool.query("SELECT status FROM sport_center.bank_mutations WHERE id=$1",[m])).rows[0].status).toBe("auto_matched");
    } finally {
      await owner.query("ROLLBACK").catch(()=>{});
      owner.release();
      await claim;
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
    const input = {paymentId:101,bookingId:201,companyId:1,bankAccountId:"17"};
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
    const source = {paymentId:301,bookingId:401,companyId:1,bankAccountId:"17"};
    const tx = await database.pool.connect();
    try {
      await tx.query("BEGIN");
      await expect(posting.assertIncomingBankPostingEvidence(tx,source)).rejects.toThrow("BANK_POSTING_EVIDENCE_REQUIRED");
      await tx.query("ROLLBACK");
      await approval.claimIncomingBankMatch(m,{matchId:ids[0]},"fixture-reviewer");
      await tx.query("BEGIN");
      await expect(posting.assertIncomingBankPostingEvidence(tx,source)).resolves.toBeUndefined();
      await tx.query("UPDATE public.bank_sheet_configs SET is_active=false WHERE id=1");
      await expect(posting.assertIncomingBankPostingEvidence(tx,source)).rejects.toThrow("BANK_POSTING_EVIDENCE_REQUIRED");
      await tx.query("UPDATE public.bank_sheet_configs SET is_active=true WHERE id=1");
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
    const input = {paymentId:601,bookingId:501,companyId:1,bankAccountId:"17"};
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
