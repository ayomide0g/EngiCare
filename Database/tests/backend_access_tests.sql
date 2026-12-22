-- psql -X against a fresh disposable cluster only. All fixtures roll back.
\set ON_ERROR_STOP on
BEGIN;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE engicare_test_app LOGIN;
\ir ../migration/V1__init_schema.sql
\ir ../migration/V2__allow_guest_reports.sql
\ir ../migration/V3__guest_claims.sql
\ir ../migration/V4__backend_reports.sql
GRANT ALL ON ALL TABLES IN SCHEMA public TO PUBLIC,anon,authenticated,service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO PUBLIC,anon,authenticated,service_role;
SET LOCAL engicare.backend_role = 'engicare_test_app';
\ir ../security/backend_access.sql
\ir ../security/inspect_access.sql

SET LOCAL ROLE engicare_test_app;
INSERT INTO users(full_name,email,password_hash,role) VALUES ('Test','test@example.invalid','dummy','student');
INSERT INTO reports(reference_number,title,description,room,guest_submitted)
VALUES ('ENG-2026-' || nextval('report_reference_seq'),'Guest','Test incident','Library',true);
UPDATE reports SET claim_token_hash=repeat('a',64),claim_expires_at=timezone('UTC',now())+interval '1 hour';
UPDATE reports SET reporter_id=(SELECT id FROM users),claim_token_hash=NULL,claim_expires_at=NULL;
INSERT INTO timeline_entries(report_id,type,title,message,status)
SELECT id,'created','Report submitted','Example','pending' FROM reports;
INSERT INTO comments(report_id,author_id,content) SELECT reports.id,users.id,'Test' FROM reports CROSS JOIN users;
INSERT INTO report_photos(report_id,file_name,mime_type,size_bytes,uploaded_at,content)
SELECT id,'example.png','image/png',1,now(),decode('00','hex') FROM reports;
DO $$
BEGIN
    IF (SELECT count(*) FROM reports WHERE guest_submitted AND reporter_id IS NOT NULL)<>1
       OR (SELECT count(*) FROM timeline_entries)<>1 OR (SELECT count(*) FROM comments)<>1
       OR (SELECT count(*) FROM report_photos)<>1 THEN RAISE EXCEPTION 'Backend workflow failed'; END IF;
    BEGIN
        DELETE FROM reports;
        RAISE EXCEPTION 'Unexpected app delete';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END $$;
RESET ROLE;

DO $$
DECLARE
    obj text;
    client text;
BEGIN
    FOREACH obj IN ARRAY ARRAY['users','reports','timeline_entries','comments','report_photos','report_attachments'] LOOP
        IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=('public.'||obj)::regclass) THEN
            RAISE EXCEPTION 'RLS disabled on %',obj;
        END IF;
        FOREACH client IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
            IF has_table_privilege(client,'public.'||obj,'SELECT,UPDATE,INSERT,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                OR has_any_column_privilege(client,'public.'||obj,'SELECT,INSERT,UPDATE,REFERENCES')
                OR has_sequence_privilege(client,'public.report_reference_seq','USAGE,SELECT,UPDATE')
                OR has_sequence_privilege(client,'public.report_ref_seq','USAGE,SELECT,UPDATE') THEN
                RAISE EXCEPTION 'Unexpected grant on % to %',obj,client;
            END IF;
        END LOOP;
    END LOOP;
END $$;

-- Simulate accidental future grants. RLS must still hide rows and block writes.
GRANT SELECT,INSERT,UPDATE ON public.reports TO authenticated;
SET LOCAL ROLE authenticated;
DO $$
BEGIN
    IF EXISTS (SELECT FROM reports) THEN RAISE EXCEPTION 'Guest data exposed'; END IF;
    UPDATE reports SET claim_token_hash=NULL;
    IF FOUND THEN RAISE EXCEPTION 'Direct client update allowed'; END IF;
    BEGIN
        INSERT INTO reports(reference_number,title,description,room) VALUES ('test','Test','Test','Room');
        RAISE EXCEPTION 'Direct client insert allowed';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END $$;
RESET ROLE;
ROLLBACK;
