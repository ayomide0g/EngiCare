-- psql -X -f guest_claim_tests.sql on an empty disposable PostgreSQL database.
\set ON_ERROR_STOP on
BEGIN;
\ir ../migration/V1__init_schema.sql
\ir ../migration/V2__allow_guest_reports.sql
INSERT INTO reports(title,description,category,building)
VALUES ('Legacy guest','Example','HVAC','LIBRARY');
\ir ../migration/V3__guest_claims.sql

DO $$
DECLARE
    first_user uuid;
    second_user uuid;
    guest uuid;
    expiry timestamp := timezone('UTC', clock_timestamp()) + interval '24 hours';
BEGIN
    IF NOT EXISTS (SELECT FROM reports WHERE guest_submitted AND claim_token_hash IS NULL) THEN
        RAISE EXCEPTION 'Legacy guest migration failed';
    END IF;
    INSERT INTO users(full_name,email,password_hash) VALUES ('First','first@example.invalid','test')
        RETURNING id INTO first_user;
    INSERT INTO users(full_name,email,password_hash) VALUES ('Second','second@example.invalid','test')
        RETURNING id INTO second_user;
    INSERT INTO reports(title,description,category,building,guest_submitted)
        VALUES ('Guest','Example','HVAC','LIBRARY',true) RETURNING id INTO guest;
    BEGIN
        UPDATE reports SET claim_token_hash = 'invalid', claim_expires_at = expiry WHERE id = guest;
        RAISE EXCEPTION 'Malformed hash accepted';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    UPDATE reports SET claim_token_hash = repeat('a',64), claim_expires_at = expiry - interval '2 days'
        WHERE id = guest;
    BEGIN
        UPDATE reports SET reporter_id = first_user, claim_token_hash = NULL, claim_expires_at = NULL
            WHERE id = guest;
        RAISE EXCEPTION 'Expired claim accepted';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    UPDATE reports SET claim_expires_at = expiry WHERE id = guest;
    UPDATE reports SET reporter_id = first_user, claim_token_hash = NULL, claim_expires_at = NULL
        WHERE id = guest;
    BEGIN
        UPDATE reports SET reporter_id = second_user WHERE id = guest;
        RAISE EXCEPTION 'Claim overwritten';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    IF NOT EXISTS (SELECT FROM reports WHERE id = guest AND guest_submitted
                   AND reporter_id = first_user AND claim_token_hash IS NULL AND claim_expires_at IS NULL) THEN
        RAISE EXCEPTION 'Claim state incorrect';
    END IF;
END $$;
ROLLBACK;
