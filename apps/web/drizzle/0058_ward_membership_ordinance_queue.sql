-- Existing meeting references are optional history, not ownership.
ALTER TABLE public.meeting_membership_ordinance
  ALTER COLUMN meeting_id DROP NOT NULL,
  DROP CONSTRAINT meeting_membership_ordinance_meeting_same_ward_fk,
  ADD CONSTRAINT meeting_membership_ordinance_meeting_same_ward_fk
    FOREIGN KEY (ward_id, meeting_id) REFERENCES public.meeting (ward_id, id)
    ON DELETE SET NULL (meeting_id) NOT VALID;

-- Validate across all wards within the migration transaction, as in 0056.
ALTER TABLE public.meeting_membership_ordinance NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public.meeting NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public.meeting_membership_ordinance
  VALIDATE CONSTRAINT meeting_membership_ordinance_meeting_same_ward_fk;
ALTER TABLE public.meeting_membership_ordinance FORCE ROW LEVEL SECURITY;
ALTER TABLE public.meeting FORCE ROW LEVEL SECURITY;

CREATE INDEX meeting_membership_ordinance_ward_open_idx
  ON public.meeting_membership_ordinance (ward_id, created_at)
  WHERE status <> 'completed';