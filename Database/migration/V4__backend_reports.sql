-- Apply after V3 in one transaction. Preserve V1 values without guessing role
-- or status mappings. Only the new backend writes the lower-case vocabulary.
CREATE SEQUENCE IF NOT EXISTS public.report_reference_seq START WITH 1;
-- Never rewind an existing sequence.
SELECT setval('public.report_reference_seq',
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
