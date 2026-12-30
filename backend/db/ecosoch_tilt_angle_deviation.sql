-- ===========================================================================
-- EcoSoch Project Repository — panel tilt angle deviation (Projects)
-- ===========================================================================
-- New required question on the Add/Edit Project form, under
-- "Scope & Commitments", beside the wind-speed question:
--   "Is there any deviation other than 10⁰ tilt angle for the panels?"
--   -> Tilt_Angle_Deviation, free text
--      (e.g. "Yes, 7⁰ panel tilt angle" / "No, only 10⁰" / "No, it is not flat roof")
--
-- RUN THIS BEFORE DEPLOYING THE APP CHANGE. The backend now writes this
-- column, and a save naming a column the table lacks is rejected — every
-- project save would fail. Staging Supabase first, then prod. Safe to re-run.
--
-- Also add a "Tilt_Angle_Deviation" header to the Projects tab of the Google
-- Sheet if write-through is on.

alter table "Projects" add column if not exists "Tilt_Angle_Deviation" text;
