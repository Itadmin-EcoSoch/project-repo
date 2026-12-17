-- ===========================================================================
-- EcoSoch Project Repository — Change Requests
-- ===========================================================================
-- One row per Change Request raised on a project after it was logged
-- (client asks for 2 more batteries, an item removed, …). See
-- backend/routes/changeRequests.js.
--
--   CR_No            1, 2, 3 … per project; shown as "CR-2"
--   Request_Details  what the client asked for, in the salesperson's words
--   Changes          JSON array of {label, from, to} — the fields that changed
--   Proposal / Quote_Sheet / Files (+ _Name)  the files uploaded with this CR
--   Email_Sent_At / Email_Sent_By             set when the CR email goes out
--
-- RUN THIS BEFORE DEPLOYING THE APP CHANGE, on the staging Supabase project
-- first, then prod. Safe to run more than once.
--
-- Optional Sheet copy: if SHEET_WRITE_THROUGH is on, also add a
-- "Change_Requests" tab with these column headers, and a matching entry in
-- Code.gs's TABLES map (id column CR_Id). Without it, saves still work — the
-- Sheet copy is skipped with a warning in the logs.

create table if not exists "Change_Requests" (
  "CR_Id"            text primary key,
  "Project_ID"       text not null,
  "CR_No"            text,
  "Request_Details"  text,
  "Changes"          text,
  "Proposal"         text,
  "Proposal_Name"    text,
  "Quote_Sheet"      text,
  "Quote_Sheet_Name" text,
  "Files"            text,
  "Files_Name"       text,
  "Raised_By"        text,
  "Raised_Date"      text,
  "Email_Sent_At"    text,
  "Email_Sent_By"    text
);

create index if not exists "Change_Requests_Project_ID_idx"
  on "Change_Requests" ("Project_ID");

-- Same access model as the other tables: the backend uses the service key.
alter table "Change_Requests" enable row level security;
