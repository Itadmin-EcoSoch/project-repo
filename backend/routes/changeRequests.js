/*  backend/routes/changeRequests.js
    ----------------------------------------------------------------------------
    Change Requests — a client asks for a change after the project was logged
    (two more batteries, an item removed, …).

    The salesperson raises it from the project page. The form is the normal
    Edit Project form (so every field can be brought in line with the change),
    plus a "what did the client ask for?" box, and it insists on a NEW
    Proposal and Cost Breakdown Sheet; Other Files stays optional.

    The edit itself is saved by the usual PATCH /api/projects/:id, which
    returns the {label, from, to} rows of what changed. This route then
    records the Change Request around that edit:

        GET   /api/change-requests?project_id=X   that project's CRs, newest first
        POST  /api/change-requests                { project_id, details, changes }
                                                  -> CR-n, numbered per project
        PATCH /api/change-requests/:crId          { details?, changes? }
                                                  a second save of the same CR

    The "Change Request CR-n - <project>" email is sent from
    routes/newOrder.js (cr-preview / send-cr), which already owns the mail
    transport, recipients and attachment lookup.
--------------------------------------------------------------------------- */

const express = require('express');
const router  = express.Router();

const db = require('../db');
const { newChangeRequestId } = require('../lib/uniqueId');

/*  The two files a Change Request must replace, by the label PATCH
    /api/projects/:id uses for them in its change rows.                    */
const REQUIRED_FILE_LABELS = ['Proposal', 'Cost Breakdown Sheet'];

/** The file columns snapshotted onto each CR row (with their _Name columns). */
const FILE_COLS = ['Proposal', 'Quote_Sheet', 'Files'];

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
      proposal   : { path: r.Proposal    || '', name: r.Proposal_Name    || '' },
      quote_sheet: { path: r.Quote_Sheet || '', name: r.Quote_Sheet_Name || '' },
      files      : { path: r.Files       || '', name: r.Files_Name       || '' },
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

function fileSnapshot(project) {
  const out = {};
  for (const col of FILE_COLS) {
    out[col]           = project[col] || '';
    out[`${col}_Name`] = project[`${col}_Name`] || '';
  }
  return out;
}

/* GET /api/change-requests?project_id=X */
router.get('/', async (req, res, next) => {
  try {
    const projectId = String(req.query.project_id || '').trim();
    if (!projectId) return res.status(400).json({ success: false, error: 'project_id is required' });

    const rows = await crsFor(projectId);
    const last = rows.length ? (Number(rows[0].CR_No) || 0) : 0;
    res.json({ success: true, data: rows.map(toApi), next_no: last + 1, next_label: crLabel(last + 1) });
  } catch (err) { next(err); }
});

/* POST /api/change-requests   { project_id, details, changes } */
router.post('/', async (req, res, next) => {
  try {
    const projectId = String(req.body?.project_id || '').trim();
    const details   = String(req.body?.details || '').trim();
    const changes   = cleanChanges(req.body?.changes);

    if (!projectId) return res.status(400).json({ success: false, error: 'project_id is required' });
    if (!details) {
      return res.status(400).json({ success: false,
        error: 'Describe what the client has asked to change.' });
    }

    /*  The rule that makes it a Change Request rather than an edit: the
        revised Proposal and Cost Breakdown Sheet were uploaded with it.  */
    const labels  = new Set(changes.map(c => c.label));
    const missing = REQUIRED_FILE_LABELS.filter(l => !labels.has(l));
    if (missing.length) {
      return res.status(400).json({ success: false,
        error: `A Change Request needs the updated ${missing.join(' and ')}. Upload ${missing.length > 1 ? 'them' : 'it'} and save again.` });
    }

    const project = await db.get('projects', projectId, { fresh: true });
    if (!project) return res.status(404).json({ success: false, error: 'Project not found' });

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
      ...fileSnapshot(project),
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
    if (Array.isArray(req.body?.changes)) {
      patch.Changes = JSON.stringify(mergeChanges(parseChanges(cr.Changes), cleanChanges(req.body.changes)));
    }

    /*  Re-snapshot the files: a second save may have swapped the proposal
        again, and the CR must point at the one that was finally sent.    */
    const project = await db.get('projects', cr.Project_ID, { fresh: true });
    if (project) Object.assign(patch, fileSnapshot(project));

    const row = await db.update('change_requests', req.params.crId, patch);
    res.json({ success: true, data: toApi({ ...cr, ...row }) });
  } catch (err) { next(err); }
});

module.exports = router;
module.exports.toApi = toApi;
module.exports.crLabel = crLabel;
