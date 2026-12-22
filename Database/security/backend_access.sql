-- Optional deployment step after V4. Run inside a transaction with
-- SET LOCAL engicare.backend_role = '...'; use a dedicated application login.
-- Require review of existing policies instead of replacing them.
DO $access$
DECLARE
    backend text := nullif(current_setting('engicare.backend_role', true), '');
    app_oid oid;
    obj text;
    client text;
    relation regclass;
    tables text[] := ARRAY['users','reports','comments','timeline_entries','report_attachments','report_photos'];
    sequences text[] := ARRAY['report_ref_seq','report_reference_seq'];
BEGIN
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
END
$access$;
