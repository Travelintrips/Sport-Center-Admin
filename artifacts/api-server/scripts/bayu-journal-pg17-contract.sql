\set ON_ERROR_STOP on
CREATE SCHEMA bayu_qa;
CREATE TABLE bayu_qa.journals(id int PRIMARY KEY, status text NOT NULL, gross numeric NOT NULL, original_id int, is_reversal boolean NOT NULL DEFAULT false);
CREATE UNIQUE INDEX only_one_reversal ON bayu_qa.journals(original_id) WHERE is_reversal;
CREATE TABLE bayu_qa.lines(journal_id int REFERENCES bayu_qa.journals(id),side text,code text,amount numeric);
INSERT INTO bayu_qa.journals VALUES(1128,'posted',300000,null,false);
INSERT INTO bayu_qa.lines VALUES (1128,'debit','1-1024-CST',300000),(1128,'credit','4-1017-CST',270270.27),(1128,'credit','2-1020-CST',29729.73);
BEGIN;
INSERT INTO bayu_qa.journals VALUES(2000,'posted',300000,1128,true);
INSERT INTO bayu_qa.lines VALUES(2000,'debit','4-1017-CST',270270.27),(2000,'debit','2-1020-CST',29729.73),(2000,'credit','1-1024-CST',300000);
DO $$ BEGIN IF (SELECT sum(CASE WHEN side='debit' THEN amount ELSE -amount END) FROM bayu_qa.lines WHERE journal_id=2000) <> 0 THEN RAISE EXCEPTION 'REVERSAL_UNBALANCED'; END IF; IF (SELECT count(*) FROM bayu_qa.journals WHERE original_id=1128 AND is_reversal)=1 THEN RAISE NOTICE 'PASS_ONE_REVERSAL'; ELSE RAISE EXCEPTION 'REVERSAL_COUNT_INVALID'; END IF; END $$;
COMMIT;
DO $$ BEGIN IF (SELECT count(*) FROM bayu_qa.journals WHERE id=1128 AND status='posted')=1 THEN RAISE NOTICE 'PASS_ORIGINAL_IMMUTABLE'; ELSE RAISE EXCEPTION 'ORIGINAL_CHANGED'; END IF; END $$;
