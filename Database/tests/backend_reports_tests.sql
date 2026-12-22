-- Run on a disposable empty database with psql -X -f.
\set ON_ERROR_STOP on
BEGIN;
\ir ../migration/V1__init_schema.sql
\ir ../migration/V2__allow_guest_reports.sql
\ir ../migration/V3__guest_claims.sql
INSERT INTO reports(title,description,category,building) VALUES ('Legacy','Old','HVAC','LIBRARY');
\ir ../migration/V4__backend_reports.sql
DO $$
DECLARE
    tech uuid;
    quick uuid;
    other uuid;
    newer uuid;
BEGIN
    INSERT INTO users(full_name,email,password_hash,role,department)
        VALUES ('Tech','tech@example.invalid','test','technician','general') RETURNING id INTO tech;
    INSERT INTO reports(reference_number,title,description,room,guest_submitted)
        VALUES ('ENG-2026-' || nextval('report_reference_seq'),'Guest','Broken light','East stairs',true)
        RETURNING id INTO quick;
    IF NOT EXISTS (SELECT FROM reports WHERE id=quick AND status='pending'
        AND category IS NULL AND priority IS NULL AND guest_submitted) THEN
        RAISE EXCEPTION 'Quick submission lost from triage';
    END IF;
    INSERT INTO timeline_entries(report_id,type,title,message,status)
        VALUES (quick,'created','Report submitted','The report was submitted.','pending');
    UPDATE reports SET category='electrical', priority='urgent', assignee_id=tech,
        status='under_review' WHERE id=quick;
    IF EXISTS (SELECT FROM reports WHERE id=quick AND (category IS NULL OR priority IS NULL)) THEN
        RAISE EXCEPTION 'Triaged report still queued';
    END IF;
    INSERT INTO report_photos(report_id,file_name,mime_type,size_bytes,uploaded_at,content)
        VALUES (quick,'test.png','image/png',1,now(),decode('00','hex'));
    BEGIN
        UPDATE reports SET status='resolved',resolution_note=' ',resolved_at=now() WHERE id=quick;
        RAISE EXCEPTION 'Blank resolution accepted';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    UPDATE reports SET status='resolved',resolution_note='Fixed light',resolved_at='2026-01-01' WHERE id=quick;
    INSERT INTO timeline_entries(report_id,actor_id,type,title,message,status)
        VALUES (quick,tech,'resolved','Report status updated','Fixed light','resolved');
    INSERT INTO reports(title,description,category,priority,building_id,floor,room,status,resolution_note,resolved_at)
        VALUES ('Second','Network','internet','high','main',1,'A','resolved','Restored','2026-01-02')
        RETURNING id INTO other;
    SELECT id INTO newer FROM reports WHERE status='resolved' AND resolved_at IS NOT NULL
        AND resolution_note IS NOT NULL ORDER BY resolved_at DESC,id DESC LIMIT 1;
    IF newer IS DISTINCT FROM other THEN RAISE EXCEPTION 'Incorrect resolution order'; END IF;
    UPDATE reports SET status='in_progress',resolution_note=NULL,resolved_at=NULL WHERE id=quick;
    IF NOT EXISTS (SELECT FROM timeline_entries WHERE report_id=quick AND type='resolved'
        AND message='Fixed light' AND actor_id=tech)
        OR EXISTS (SELECT FROM timeline_entries WHERE report_id=other AND message='Fixed light')
        THEN RAISE EXCEPTION 'Incorrect resolution history'; END IF;
    IF NOT EXISTS (SELECT FROM reports WHERE title='Legacy' AND building='LIBRARY' AND category='HVAC')
        THEN RAISE EXCEPTION 'Legacy data lost'; END IF;
END $$;
ROLLBACK;
