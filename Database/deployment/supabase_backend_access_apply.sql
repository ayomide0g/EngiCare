-- EngiCare V4 only. One atomic statement. No password in source or history.
-- Requires a dedicated project and Spring Boot as the exclusive data gateway.
DO $access$
DECLARE
    backend text := 'engicare_backend';
    app_oid oid;
    obj text;
    client text;
    relation regclass;
    tables text[] := ARRAY['users','reports','comments','timeline_entries','report_attachments','report_photos'];
    sequences text[] := ARRAY['report_ref_seq','report_reference_seq'];
BEGIN
    SET LOCAL search_path = pg_catalog, public;
    SET LOCAL lock_timeout = '3s';
    IF to_regrole(backend) IS NOT NULL THEN
        RAISE EXCEPTION 'Existing backend role. Inspect it instead of reusing it.';
    END IF;
    IF (SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace
        AND relname=ANY(tables) AND relkind='r' AND relrowsecurity) <> 6
       OR to_regprocedure('public.guard_guest_claim()') IS NULL
       OR (SELECT count(*) FROM pg_attribute WHERE attrelid='public.reports'::regclass
           AND attname IN ('guest_submitted','claim_token_hash','claim_expires_at','resolution_note')
           AND NOT attisdropped) <> 4 THEN
        RAISE EXCEPTION 'Expected EngiCare V4 and RLS on all six tables';
    END IF;
    CREATE ROLE engicare_backend LOGIN NOINHERIT NOCREATEDB NOCREATEROLE;
    SELECT oid INTO app_oid FROM pg_catalog.pg_roles
    WHERE rolname = backend AND rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
      AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication;
    IF app_oid IS NULL OR backend IN ('anon','authenticated','service_role','authenticator','postgres',current_user)
       -- PostgreSQL 16+ can grant the creator ADMIN without SET or INHERIT.
       OR EXISTS (SELECT FROM pg_catalog.pg_auth_members m WHERE member=app_oid
           OR (roleid=app_oid AND NOT (
               member=current_user::regrole AND admin_option
               AND (to_jsonb(m)->>'set_option')::boolean IS FALSE
               AND (to_jsonb(m)->>'inherit_option')::boolean IS FALSE)))
       OR has_schema_privilege(app_oid, 'public', 'CREATE') THEN
        RAISE EXCEPTION 'Select a dedicated unprivileged backend login with no role memberships';
    END IF;
    IF EXISTS (SELECT FROM pg_catalog.pg_policy
               WHERE polrelid IN (SELECT c.oid FROM pg_catalog.pg_class c
                   WHERE c.relnamespace='public'::regnamespace AND c.relname=ANY(tables))) THEN
        RAISE EXCEPTION 'Review existing policies before applying the backend access script';
    END IF;

    FOREACH obj IN ARRAY tables || sequences LOOP
        relation := format('public.%I',obj)::regclass;
        IF EXISTS (SELECT FROM pg_catalog.pg_class WHERE oid=relation AND relowner=app_oid) THEN
            RAISE EXCEPTION 'Backend must not own %', relation;
        END IF;
        IF obj=ANY(tables) THEN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',obj);
            EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, %I',obj,backend);
        ELSE
            EXECUTE format('REVOKE ALL ON SEQUENCE public.%I FROM PUBLIC, %I',obj,backend);
        END IF;
        FOR client IN SELECT rolname FROM pg_catalog.pg_roles
                      WHERE rolname IN ('anon','authenticated','service_role') LOOP
            EXECUTE format('REVOKE ALL ON %s public.%I FROM %I',
                CASE WHEN obj=ANY(tables) THEN 'TABLE' ELSE 'SEQUENCE' END,obj,client);
            IF obj=ANY(tables) THEN
                IF has_table_privilege(client,relation,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                   OR has_any_column_privilege(client,relation,'SELECT,INSERT,UPDATE,REFERENCES') THEN
                    RAISE EXCEPTION 'Residual access for % on %',client,relation;
                END IF;
            ELSIF has_sequence_privilege(client,relation,'USAGE,SELECT,UPDATE') THEN
                RAISE EXCEPTION 'Residual access for % on %',client,relation;
            END IF;
        END LOOP;
    END LOOP;

    EXECUTE format('GRANT USAGE ON SCHEMA public TO %I',backend);
    EXECUTE format('GRANT USAGE ON SEQUENCE public.report_reference_seq TO %I',backend);
    FOREACH obj IN ARRAY ARRAY['users','reports','comments','timeline_entries','report_photos'] LOOP
        EXECUTE format('GRANT SELECT, INSERT ON public.%I TO %I',obj,backend);
        EXECUTE format('CREATE POLICY backend_read ON public.%I FOR SELECT TO %I USING (true)',obj,backend);
        EXECUTE format('CREATE POLICY backend_insert ON public.%I FOR INSERT TO %I WITH CHECK (true)',obj,backend);
    END LOOP;
    EXECUTE format('GRANT UPDATE ON public.reports TO %I',backend);
    EXECUTE format('CREATE POLICY backend_update ON public.reports FOR UPDATE TO %I USING (true) WITH CHECK (true)',backend);

    IF NOT has_database_privilege(app_oid,current_database(),'CONNECT')
       OR NOT has_schema_privilege(app_oid,'public','USAGE')
       OR NOT has_sequence_privilege(app_oid,'public.report_reference_seq','USAGE')
       OR has_sequence_privilege(app_oid,'public.report_ref_seq','USAGE,SELECT,UPDATE')
       OR has_sequence_privilege(app_oid,'public.report_reference_seq','SELECT,UPDATE') THEN
        RAISE EXCEPTION 'Unexpected database or sequence privileges';
    END IF;
    FOREACH obj IN ARRAY tables LOOP
        relation := format('public.%I',obj)::regclass;
        IF has_table_privilege(app_oid,relation,'DELETE,TRUNCATE,TRIGGER,REFERENCES')
           OR has_any_column_privilege(app_oid,relation,'REFERENCES')
           OR has_any_column_privilege(app_oid,relation,'UPDATE') <> (obj='reports')
           OR has_any_column_privilege(app_oid,relation,'SELECT') <> (obj<>'report_attachments')
           OR has_any_column_privilege(app_oid,relation,'INSERT') <> (obj<>'report_attachments') THEN
            RAISE EXCEPTION 'Unexpected backend privileges on %',obj;
        END IF;
    END LOOP;
END
$access$;
