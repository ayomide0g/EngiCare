-- EngiCare only. Permanent V1 -> V4. Run the entire statement once after a verified backup.
-- Stop all writers first. Do not run V2-V4 a second time.
DO $deploy$
DECLARE
    original_counts bigint[];
    original_owners jsonb;
    api_role text;
BEGIN
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, public;
SET LOCAL row_security = off;
LOCK TABLE public.users, public.reports, public.timeline_entries,
    public.comments, public.report_attachments IN ACCESS EXCLUSIVE MODE;


    IF to_regclass('public.report_reference_seq') IS NOT NULL
       OR to_regclass('public.report_photos') IS NOT NULL
       OR to_regclass('public.report_ref_seq') IS NULL
       OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.reports'::regclass
                      AND attname='reporter_id' AND attnotnull AND NOT attisdropped)
       OR EXISTS (SELECT FROM public.reports WHERE reporter_id IS NULL) THEN
        RAISE EXCEPTION 'Expected V1. Check for a partial or prior migration.';
    END IF;
    IF (SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace
        AND relname IN ('users','reports','timeline_entries','comments','report_attachments')
        AND relkind='r' AND relrowsecurity) <> 5 THEN
        RAISE EXCEPTION 'Expected five V1 tables with RLS enabled';
    END IF;
    original_counts := ARRAY[(SELECT count(*) FROM public.users),
        (SELECT count(*) FROM public.reports),
        (SELECT count(*) FROM public.timeline_entries),
        (SELECT count(*) FROM public.comments),
        (SELECT count(*) FROM public.report_attachments)];
    IF original_counts IS DISTINCT FROM ARRAY[2,1,1,1,1]::bigint[] THEN
        RAISE EXCEPTION 'Counts changed since review: %. Stop and recheck the target and backup.', original_counts;
    END IF;
    original_owners := (SELECT jsonb_object_agg(id, jsonb_build_array(reporter_id, reference_number))
        FROM public.reports);

-- #36: Admins can identify unlinked guest reports with reporter_id IS NULL.
-- Keep the foreign key and ON DELETE RESTRICT for signed-in reporters.
ALTER TABLE public.reports ALTER COLUMN reporter_id DROP NOT NULL;

-- Matches Report.enableGuestClaim and linkGuestReporter. Times are UTC LocalDateTime.
ALTER TABLE public.reports
    ADD COLUMN guest_submitted boolean NOT NULL DEFAULT false,
    ADD COLUMN claim_token_hash varchar(64),
    ADD COLUMN claim_expires_at timestamp without time zone;

-- V2 guests have no recoverable token. Do not issue a new one during migration.
UPDATE public.reports SET guest_submitted = true WHERE reporter_id IS NULL;

ALTER TABLE public.reports ADD CONSTRAINT reports_claim_state CHECK (
    (claim_token_hash IS NULL AND claim_expires_at IS NULL)
    OR (guest_submitted AND reporter_id IS NULL
        AND claim_token_hash IS NOT NULL AND claim_token_hash ~ '^[0-9a-f]{64}$'
        AND claim_expires_at IS NOT NULL)
);

-- Hibernate can insert the guest first and attach the token in a later flush.
-- Reject stale writes that would undo or replace an already completed claim.
CREATE FUNCTION public.guard_guest_claim() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.guest_submitted := NEW.reporter_id IS NULL;
    ELSIF NEW.guest_submitted IS DISTINCT FROM OLD.guest_submitted THEN
        RAISE EXCEPTION 'Submission origin cannot change' USING ERRCODE = '23514';
    ELSIF OLD.guest_submitted AND NEW.reporter_id IS DISTINCT FROM OLD.reporter_id THEN
        IF OLD.reporter_id IS NOT NULL OR OLD.claim_token_hash IS NULL
           OR OLD.claim_expires_at <= timezone('UTC', clock_timestamp()) THEN
            RAISE EXCEPTION 'Guest claim unavailable' USING ERRCODE = '23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER guard_guest_claim
BEFORE INSERT OR UPDATE ON public.reports
FOR EACH ROW EXECUTE FUNCTION public.guard_guest_claim();

-- Apply after V3 in one transaction. Preserve V1 values without guessing role
-- or status mappings. Only the new backend writes the lower-case vocabulary.
CREATE SEQUENCE public.report_reference_seq START WITH 1;
-- Never rewind an existing sequence.
PERFORM setval('public.report_reference_seq',
    greatest((SELECT last_value FROM public.report_reference_seq),
             (SELECT max(substring(reference_number FROM '^ENG-[0-9]{4}-([0-9]+)$')::bigint)
              FROM public.reports)), true)
WHERE EXISTS (SELECT FROM public.reports WHERE reference_number ~ '^ENG-[0-9]{4}-[0-9]+$');

ALTER TABLE public.users
    DROP CONSTRAINT users_role_check,
    DROP CONSTRAINT users_department_check,
    ALTER COLUMN full_name TYPE varchar(255),
    ALTER COLUMN department TYPE varchar(255),
    ADD CONSTRAINT users_role_check CHECK (role IN
        ('USER','REPORTER','ENGINEER','TECHNICIAN','ADMIN',
         'student','staff','faculty_member','technician','admin'));

ALTER TABLE public.reports
    ALTER COLUMN title TYPE varchar(255),
    ALTER COLUMN building DROP NOT NULL,
    ADD COLUMN building_id varchar(255),
    ADD COLUMN floor integer,
    ADD COLUMN room varchar(255),
    ADD COLUMN rejection_reason text,
    ADD COLUMN resolved_at timestamp without time zone,
    ADD COLUMN resolution_note varchar(1000),
    ALTER COLUMN category DROP NOT NULL,
    ALTER COLUMN priority DROP NOT NULL,
    ALTER COLUMN priority DROP DEFAULT,
    ALTER COLUMN status SET DEFAULT 'pending',
    DROP CONSTRAINT reports_category_check,
    DROP CONSTRAINT reports_priority_check,
    DROP CONSTRAINT reports_status_check,
    ADD CONSTRAINT reports_category_check CHECK (category IN
        ('ELECTRICAL','PLUMBING','HVAC','STRUCTURAL','NETWORK','SAFETY','OTHER',
         'electrical','plumbing','hvac','furniture','it_equipment','lab_equipment',
         'internet','cleanliness','safety','structural','other')),
    ADD CONSTRAINT reports_priority_check CHECK (priority IN
        ('LOW','MEDIUM','HIGH','CRITICAL','low','medium','high','urgent')),
    ADD CONSTRAINT reports_status_check CHECK (status IN
        ('OPEN','ASSIGNED','IN_PROGRESS','RESOLVED','CLOSED','REJECTED',
         'pending','under_review','in_progress','resolved','rejected')),
    ADD CONSTRAINT reports_location_check CHECK (building IS NOT NULL OR room IS NOT NULL),
    ADD CONSTRAINT reports_resolution_check CHECK (status <> 'resolved' OR
        (resolved_at IS NOT NULL AND resolution_note IS NOT NULL AND resolution_note ~ '[^[:space:]]'));

-- Keep legacy timeline data readable. Do not infer a status from arbitrary old_value/new_value.
ALTER TABLE public.timeline_entries
    ALTER COLUMN action_type DROP NOT NULL,
    ADD COLUMN type varchar(255),
    ADD COLUMN title varchar(255),
    ADD COLUMN message text,
    ADD COLUMN status varchar(255),
    ADD CONSTRAINT timeline_entry_shape CHECK
        (action_type IS NOT NULL OR (type IS NOT NULL AND title IS NOT NULL AND message IS NOT NULL));

CREATE TABLE public.report_photos (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id uuid NOT NULL REFERENCES public.reports(id) ON DELETE CASCADE,
    file_name varchar(255) NOT NULL,
    mime_type varchar(255) NOT NULL,
    size_bytes integer NOT NULL,
    uploaded_at timestamp without time zone NOT NULL,
    content bytea NOT NULL,
    CHECK (size_bytes = octet_length(content))
);
ALTER TABLE public.report_photos ENABLE ROW LEVEL SECURITY;
CREATE INDEX idx_report_photos_report ON public.report_photos(report_id);
CREATE INDEX idx_reports_untriaged ON public.reports(created_at DESC, id DESC)
    WHERE category IS NULL OR priority IS NULL;
CREATE INDEX idx_reports_recent_resolutions ON public.reports(resolved_at DESC, id DESC)
    WHERE status = 'resolved' AND resolved_at IS NOT NULL AND resolution_note IS NOT NULL;


    IF original_counts IS DISTINCT FROM ARRAY[(SELECT count(*) FROM public.users),
        (SELECT count(*) FROM public.reports),
        (SELECT count(*) FROM public.timeline_entries),
        (SELECT count(*) FROM public.comments),
        (SELECT count(*) FROM public.report_attachments)]
       OR original_owners IS DISTINCT FROM (SELECT jsonb_object_agg(id, jsonb_build_array(reporter_id, reference_number))
        FROM public.reports)
       OR EXISTS (SELECT FROM public.reports WHERE guest_submitted) THEN
        RAISE EXCEPTION 'Record counts, report references or ownership changed';
    END IF;
    IF (SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace
        AND relname IN ('users','reports','timeline_entries','comments','report_attachments','report_photos')
        AND relrowsecurity) <> 6 OR EXISTS (
        SELECT FROM pg_attribute WHERE attrelid='public.reports'::regclass
        AND attname IN ('reporter_id','category','priority','building') AND attnotnull
    ) THEN
        RAISE EXCEPTION 'Unexpected RLS or nullability after V4';
    END IF;

    -- Restrict only the new objects. Existing grants and policies are a separate review.
    REVOKE ALL ON TABLE public.report_photos FROM PUBLIC;
    REVOKE ALL ON SEQUENCE public.report_reference_seq FROM PUBLIC;
    REVOKE EXECUTE ON FUNCTION public.guard_guest_claim() FROM PUBLIC;
    FOR api_role IN SELECT rolname FROM pg_roles
        WHERE rolname IN ('anon','authenticated','service_role') LOOP
        EXECUTE format('REVOKE ALL ON TABLE public.report_photos FROM %I', api_role);
        EXECUTE format('REVOKE ALL ON SEQUENCE public.report_reference_seq FROM %I', api_role);
        EXECUTE format('REVOKE EXECUTE ON FUNCTION public.guard_guest_claim() FROM %I', api_role);
        IF has_table_privilege(api_role,'public.report_photos','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
           OR has_any_column_privilege(api_role,'public.report_photos','SELECT,INSERT,UPDATE,REFERENCES')
           OR has_sequence_privilege(api_role,'public.report_reference_seq','USAGE,SELECT,UPDATE') THEN
            RAISE EXCEPTION 'Unexpected inherited access for %', api_role;
        END IF;
    END LOOP;
    RAISE NOTICE 'EngiCare V2-V4 checks passed. Counts: %', original_counts;
END
$deploy$;
