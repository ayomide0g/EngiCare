-- Run with psql -X -f guest_reporting_tests.sql against an empty test database.
\set ON_ERROR_STOP on
BEGIN;
\ir ../migration/V1__init_schema.sql

INSERT INTO users (full_name, email, password_hash)
VALUES ('Test owner', 'owner@example.invalid', 'test-only')
RETURNING id AS owner_id \gset

INSERT INTO reports (title, description, category, building, reporter_id)
VALUES ('Existing', 'Before migration', 'HVAC', 'LIBRARY', :'owner_id');

\ir ../migration/V2__allow_guest_reports.sql

INSERT INTO reports (title, description, category, building, reporter_id)
VALUES ('Guest', 'Explicit NULL', 'HVAC', 'LIBRARY', NULL),
       ('Signed in', 'After migration', 'HVAC', 'LIBRARY', :'owner_id');

INSERT INTO reports (title, description, category, building)
VALUES ('Guest without ID', 'Omitted reporter', 'NETWORK', 'LIBRARY');

DO $$
BEGIN
    IF (SELECT count(*) FROM reports WHERE reporter_id IS NULL) <> 2
       OR EXISTS (SELECT FROM reports WHERE reporter_id IS NULL AND title NOT LIKE 'Guest%') THEN
        RAISE EXCEPTION 'Guest filter returned incorrect reports';
    END IF;

    IF (SELECT count(*) FROM reports r JOIN users u ON u.id = r.reporter_id
        WHERE u.email = 'owner@example.invalid' AND r.title IN ('Existing', 'Signed in')) <> 2 THEN
        RAISE EXCEPTION 'Owner lookup lost a report';
    END IF;

    BEGIN
        UPDATE reports SET reporter_id = gen_random_uuid() WHERE title = 'Guest';
        RAISE EXCEPTION 'Unknown reporter accepted';
    EXCEPTION WHEN foreign_key_violation THEN NULL;
    END;

    BEGIN
        DELETE FROM users WHERE email = 'owner@example.invalid';
        RAISE EXCEPTION 'Linked reporter deletion allowed';
    EXCEPTION WHEN restrict_violation OR foreign_key_violation THEN NULL;
    END;
END $$;
ROLLBACK;
