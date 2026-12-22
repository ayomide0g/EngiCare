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
