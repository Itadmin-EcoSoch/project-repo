/*  backend/routes/changeRequests.js
    ----------------------------------------------------------------------------
    Change Requests — a client asks for a change after the project was logged
    (two more batteries, an item removed, …).

    The salesperson raises it from the project page. The form is the normal
    Edit Project form (so every field can be brought in line with the change),
    plus a "what did the client ask for?" box, and it insists on a NEW
    Proposal and Cost Breakdown Sheet; Other Files stays optional.

    The field edits are saved by the usual PATCH /api/projects/:id, which
    returns the {label, from, to} rows of what changed. The FILES are not:
    the revised proposal / cost sheet / other files belong to the CR and are
    stored on its row, so the project keeps its original attachments and
    every CR keeps its own. This route records the Change Request:

        GET   /api/change-requests?project_id=X   that project's CRs, newest first,
                                                  with a Drive link per file
        POST  /api/change-requests                { project_id, details, changes, files }
                                                  -> CR-n, numbered per project
        PATCH /api/change-requests/:crId          { details?, changes?, files? }
                                                  a second save of the same CR

        files = { Proposal, Proposal_Name, Quote_Sheet, Quote_Sheet_Name,
                  Files, Files_Name }  — paths from POST /api/uploads

    The "Change Request CR-n - <project>" email is sent from
    routes/newOrder.js (cr-preview / send-cr), which already owns the mail
    transport, recipients and attachment lookup.
--------------------------------------------------------------------------- */

const express = require('express');
const router  = express.Router();

const db = require('../db');
const { newChangeRequestId } = require('../lib/uniqueId');

/*  The CR's own files: column -> the label used in change rows and the
    email (the same labels the New Order email uses for these columns, so
    routes/newOrder.js can link and attach them). Proposal and Cost Breakdown
    Sheet are required on every CR; Other Files is optional.             */
const CR_FILES = [
  { col: 'Proposal',    label: 'Proposal',             required: true  },
  { col: 'Quote_Sheet', label: 'Cost Breakdown Sheet', required: true  },
  { col: 'Files',       label: 'Other Files',          required: false },
];
const FILE_LABELS = new Set(CR_FILES.map(f => f.label));

const baseName = p => String(p || '').split(',')[0].trim().split('/').pop();

/** Just the CR file columns from the request body, trimmed. */
function readFiles(body) {
  const src = body && typeof body === 'object' ? body : {};
  const out = {};
  for (const { col } of CR_FILES) {
    const path = String(src[col] || '').trim();
    if (!path) continue;
    out[col] = path;
    out[`${col}_Name`] = String(src[`${col}_Name`] || '').trim() || baseName(path);
  }
  return out;
}

/*  One change row per file the CR brings: "Proposal: proposal-v1.pdf ->
    proposal-v2.pdf". "From" is what the project (or the CR before this save)
    had, so the reader sees which document the new one supersedes.       */
function fileChangeRows(files, before) {
  const rows = [];
  for (const { col, label } of CR_FILES) {
    if (!files[col]) continue;
    rows.push({
      label,
      from: before[`${col}_Name`] || baseName(before[col]) || '',
      to  : files[`${col}_Name`] || baseName(files[col]),
    });
  }
  return rows;
}

const crLabel = n => `CR-${n}`;
const nowIST  = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 19);

function parseChanges(v) {
  if (Array.isArray(v)) return v;
  try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; }
  catch { return []; }
}

/** Same normalisation as readChanges in routes/newOrder.js. */
function cleanChanges(raw) {
  return (Array.isArray(raw) ? raw : [])
    .filter(c => c && c.label)
    .map(c => ({
      label: String(c.label),
      from : c.from === null || c.from === undefined ? '' : String(c.from),
      to   : c.to   === null || c.to   === undefined ? '' : String(c.to),
    }))
    .filter(c => c.from !== c.to);
}

/*  A second save of the same CR adds to the first: a field changed twice
    keeps its ORIGINAL "from" and its latest "to", and drops out entirely if
    it ended up back where it started.                                     */
function mergeChanges(prev, next) {
  const byLabel = new Map(prev.map(c => [c.label, { ...c }]));
  for (const c of next) {
    const had = byLabel.get(c.label);
    byLabel.set(c.label, had ? { ...had, to: c.to } : { ...c });
  }
  return [...byLabel.values()].filter(c => c.from !== c.to);
}

function toApi(r) {
  const no = Number(r.CR_No) || 0;
  return {
    id           : r.CR_Id,
    project_id   : r.Project_ID,
    cr_no        : no,
    cr_label     : crLabel(no),
    details      : r.Request_Details || '',
    changes      : parseChanges(r.Changes),
    files        : {
      proposal   : { path: r.Proposal    || '', name: r.Proposal_Name    || baseName(r.Proposal) },
      quote_sheet: { path: r.Quote_Sheet || '', name: r.Quote_Sheet_Name || baseName(r.Quote_Sheet) },
      files      : { path: r.Files       || '', name: r.Files_Name       || baseName(r.Files) },
    },
    raised_by    : r.Raised_By || '',
    raised_at    : r.Raised_Date || '',
    email_sent_at: r.Email_Sent_At || '',
    email_sent_by: r.Email_Sent_By || '',
  };
}

async function crsFor(projectId) {
  const { data } = await db.list('change_requests', { where: { Project_ID: String(projectId) } }, { fresh: true });
  return (data || []).sort((a, b) => (Number(b.CR_No) || 0) - (Number(a.CR_No) || 0));
}

/*  Drive links for the CR files, so the project page can open them. Best
    effort and time-boxed: a slow Drive lookup must not hold up the list,
    which then simply shows the names without links.                    */
async function withLinks(list) {
  const paths = [...new Set(list.flatMap(cr =>
    Object.values(cr.files).map(f => f.path).filter(p => p && !/^https?:/i.test(p))))];
  if (!paths.length || typeof db.resolveFiles !== 'function') return list;
  let found = {};
  try {
    found = await Promise.race([
      db.resolveFiles(paths),
      new Promise(r => setTimeout(() => r({}), 10000)),
    ]) || {};
  } catch { found = {}; }
  for (const cr of list) {
    for (const f of Object.values(cr.files)) {
      const hit = found[f.path];
      if (hit && hit.view) f.view = hit.view;
      else if (/^https?:/i.test(f.path)) f.view = f.path;
    }
  }
  return list;
}

/* GET /api/change-requests?project_id=X */
router.get('/', async (req, res, next) => {
  try {
    const projectId = String(req.query.project_id || '').trim();
    if (!projectId) return res.status(400).json({ success: false, error: 'project_id is required' });

    const rows = await crsFor(projectId);
    const last = rows.length ? (Number(rows[0].CR_No) || 0) : 0;
    const data = await withLinks(rows.map(toApi));
    res.json({ success: true, data, next_no: last + 1, next_label: crLabel(last + 1) });
  } catch (err) { next(err); }
});

/* POST /api/change-requests   { project_id, details, changes } */
router.post('/', async (req, res, next) => {
  try {
    const projectId = String(req.body?.project_id || '').trim();
    const details   = String(req.body?.details || '').trim();
    const files     = readFiles(req.body?.files);

    if (!projectId) return res.status(400).json({ success: false, error: 'project_id is required' });
    if (!details) {
      return res.status(400).json({ success: false,
        error: 'Describe what the client has asked to change.' });
    }

    /*  The rule that makes it a Change Request rather than an edit: the
        revised Proposal and Cost Breakdown Sheet are uploaded with it.  */
    const missing = CR_FILES.filter(f => f.required && !files[f.col]).map(f => `updated ${f.label}`);
    if (missing.length) {
      return res.status(400).json({ success: false,
        error: `A Change Request needs the ${missing.join(' and ')}. Upload ${missing.length > 1 ? 'them' : 'it'} and submit again.` });
    }

    const project = await db.get('projects', projectId, { fresh: true });
    if (!project) return res.status(404).json({ success: false, error: 'Project not found' });

    /*  Field changes from the edit, then one row per file. Any file rows the
        client sent are ignored — the server builds them from what it holds. */
    const changes = [
      ...cleanChanges(req.body?.changes).filter(c => !FILE_LABELS.has(c.label)),
      ...fileChangeRows(files, project),
    ];

    /*  Numbered per project from a FRESH read. Two people raising a CR on
        the same project in the same second is the only way to collide, and
        the CR_Id primary key still keeps the rows apart if they do.     */
    const existing = await crsFor(projectId);
    const no = (existing.length ? (Number(existing[0].CR_No) || 0) : 0) + 1;

    const row = await db.insert('change_requests', {
      CR_Id          : await newChangeRequestId(),
      Project_ID     : projectId,
      CR_No          : String(no),
      Request_Details: details,
      Changes        : JSON.stringify(changes),
      Proposal: '', Proposal_Name: '', Quote_Sheet: '', Quote_Sheet_Name: '', Files: '', Files_Name: '',
      ...files,
      Raised_By      : (req.user && (req.user.email || req.user.name)) || req.body?.raised_by || 'staff',
      Raised_Date    : nowIST(),
      Email_Sent_At  : '',
      Email_Sent_By  : '',
    });

    res.status(201).json({ success: true, data: toApi(row) });
  } catch (err) { next(err); }
});

/* PATCH /api/change-requests/:crId   { details?, changes? } */
router.patch('/:crId', async (req, res, next) => {
  try {
    const cr = await db.get('change_requests', req.params.crId, { fresh: true });
    if (!cr) return res.status(404).json({ success: false, error: 'Change Request not found' });

    const patch = {};
    if (typeof req.body?.details === 'string' && req.body.details.trim()) {
      patch.Request_Details = req.body.details.trim();
    }
    /*  A second save may swap a file again. The CR keeps the latest one; its
        change row keeps the ORIGINAL "from" (what the project had), and only
        its "to" moves on — mergeChanges does exactly that.               */
    const files = readFiles(req.body?.files);
    Object.assign(patch, files);

    if (Array.isArray(req.body?.changes) || Object.keys(files).length) {
      const project = (await db.get('projects', cr.Project_ID, { fresh: true })) || {};
      const fieldRows = cleanChanges(req.body?.changes).filter(c => !FILE_LABELS.has(c.label));
      patch.Changes = JSON.stringify(
        mergeChanges(parseChanges(cr.Changes), [...fieldRows, ...fileChangeRows(files, project)]));
    }

    const row = await db.update('change_requests', req.params.crId, patch);
    res.json({ success: true, data: toApi({ ...cr, ...row }) });
  } catch (err) { next(err); }
});

module.exports = router;
module.exports.toApi = toApi;
module.exports.crLabel = crLabel;
