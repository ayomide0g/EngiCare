-- Read-only inventory. Returns metadata only, including missing objects.
WITH expected(name) AS (
    VALUES ('users'), ('reports'), ('comments'), ('timeline_entries'),
           ('report_attachments'), ('report_photos'), ('report_ref_seq'), ('report_reference_seq')
), objects AS (
    SELECT e.name, c.oid, c.relkind, c.relrowsecurity, c.relowner
    FROM expected e LEFT JOIN pg_catalog.pg_class c
      ON c.relnamespace = 'public'::regnamespace AND c.relname = e.name
)
SELECT o.name, o.relkind, o.relrowsecurity AS rls_enabled,
       pg_get_userbyid(o.relowner) AS owner_role,
       (SELECT string_agg(a.attname || ' ' || format_type(a.atttypid,a.atttypmod)
                  || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END, ', ' ORDER BY a.attnum)
          FROM pg_attribute a WHERE a.attrelid=o.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns,
       (SELECT array_agg(conname ORDER BY conname) FROM pg_constraint WHERE conrelid=o.oid) AS constraints,
       (SELECT array_agg(polname ORDER BY polname) FROM pg_policy WHERE polrelid=o.oid) AS policies,
       (SELECT array_agg(rolname ORDER BY rolname) FROM pg_roles r
        WHERE rolname IN ('anon','authenticated','service_role') AND
        CASE WHEN o.relkind='S' THEN has_sequence_privilege(r.oid,o.oid,'USAGE,SELECT,UPDATE')
             WHEN o.relkind IN ('r','p') THEN has_table_privilege(r.oid,o.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                  OR has_any_column_privilege(r.oid,o.oid,'SELECT,INSERT,UPDATE,REFERENCES')
             ELSE false END) AS api_roles_with_grants
FROM objects o ORDER BY o.name;
