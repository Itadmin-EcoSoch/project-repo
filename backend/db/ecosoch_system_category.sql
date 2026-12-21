-- ===========================================================================
-- EcoSoch Project Repository — System Category options + details box
-- ===========================================================================
-- 1. New column for the text box shown under System Category:
--      Hybrid / Off Grid -> battery brand, capacity, quantity, …
--      Others -> what the system is
--    Free text; 'NA' when neither applies.
-- 2. Option renames:  Grid-Tied -> On Grid,  Grid-Supported -> Others
--    in the admin-managed dropdown list (which the form reads first) and in
--    existing project rows.
--
-- RUN THIS BEFORE DEPLOYING THE APP CHANGE (step 1 is the one that matters:
-- the backend now writes System_Category_Details, and a save naming a column
-- the table lacks is rejected). Staging Supabase first, then prod. Safe to
-- run more than once.
--
-- Google Sheet: add a "System_Category_Details" header to the Projects tab
-- if write-through is on. The renames below touch Supabase only; rename the
-- values in the Sheet too (Find & replace on the System_Category column) if
-- the Sheet is still used for reports.

-- 1. details column
alter table "Projects" add column if not exists "System_Category_Details" text;

-- 2a. dropdown list (Manage Dropdown Lists reads this table)
update "dropdowns" set "Value" = 'On Grid'
 where "Field_Key" = 'System_Category' and "Value" = 'Grid-Tied'
   and not exists (select 1 from "dropdowns" where "Field_Key" = 'System_Category' and "Value" = 'On Grid');
update "dropdowns" set "Value" = 'Others'
 where "Field_Key" = 'System_Category' and "Value" = 'Grid-Supported'
   and not exists (select 1 from "dropdowns" where "Field_Key" = 'System_Category' and "Value" = 'Others');

-- 2b. existing projects
update "Projects" set "System_Category" = 'On Grid' where "System_Category" in ('Grid-Tied', 'Grid Tied');
update "Projects" set "System_Category" = 'Others'  where "System_Category" in ('Grid-Supported', 'Grid Supported');
