-- Metadata only. Run after supabase_backend_access_apply.sql.
SELECT c.relname AS table_name, c.relrowsecurity AS rls,
       has_table_privilege('engicare_backend',c.oid,'SELECT') AS can_read,
       has_table_privilege('engicare_backend',c.oid,'INSERT') AS can_insert,
       has_table_privilege('engicare_backend',c.oid,'UPDATE') AS can_update,
       has_table_privilege('engicare_backend',c.oid,'DELETE,TRUNCATE,REFERENCES,TRIGGER') AS excess_access,
       (SELECT count(*) FROM pg_policy p WHERE p.polrelid=c.oid
           AND 'engicare_backend'::regrole=ANY(p.polroles)) AS backend_policies,
       EXISTS (SELECT FROM pg_roles r WHERE rolname IN ('anon','authenticated','service_role')
           AND (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
             OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS api_access
FROM pg_class c WHERE c.relnamespace='public'::regnamespace
AND c.relname IN ('users','reports','report_photos','timeline_entries','comments','report_attachments')
ORDER BY c.relname;
