-- Only run via psql on an empty disposable cluster as a local test administrator.
\set ON_ERROR_STOP on
BEGIN;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
CREATE ROLE deployment_owner CREATEROLE;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
ALTER SCHEMA public OWNER TO deployment_owner;
SET LOCAL ROLE deployment_owner;
\ir ../migration/V1__init_schema.sql
\ir ../migration/V2__allow_guest_reports.sql
\ir ../migration/V3__guest_claims.sql
\ir ../migration/V4__backend_reports.sql
GRANT TRIGGER,TRUNCATE,REFERENCES ON ALL TABLES IN SCHEMA public TO anon,authenticated,service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon,authenticated,service_role;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE timeline_entries ENABLE ROW LEVEL SECURITY;
\ir ../deployment/supabase_backend_access_apply.sql
\ir ../security/verify_backend_access.sql
RESET ROLE;
SET LOCAL ROLE engicare_backend;
INSERT INTO reports(reference_number,title,description,room)
VALUES ('ENG-2026-'||nextval('report_reference_seq'),'Example','Example','Room');
UPDATE reports SET category='electrical',priority='high';
DO $checks$
DECLARE
    command text;
BEGIN
    IF (SELECT count(*) FROM reports WHERE priority='high')<>1 THEN
        RAISE EXCEPTION 'Backend read/write failed';
    END IF;
    FOREACH command IN ARRAY ARRAY['TRUNCATE comments','DELETE FROM reports',
       'CREATE TABLE public.forbidden(id int)','DROP TABLE comments',
       'ALTER TABLE reports ADD COLUMN forbidden int','UPDATE users SET role=''admin''',
       'SELECT * FROM report_attachments'] LOOP
        BEGIN
            EXECUTE command;
            RAISE EXCEPTION 'Unexpected permission: %',command;
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;
    END LOOP;
END
$checks$;
RESET ROLE;
ROLLBACK;
