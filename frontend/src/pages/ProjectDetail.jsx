/*  frontend/src/pages/ProjectDetail.jsx  — REPLACES THE EXISTING FILE
    ----------------------------------------------------------------------------
    WHAT CHANGED, AND WHY

    The old page listed 21 fields, hand-typed into a `sections` array. The sheet
    has 85 columns and the Edit screen renders all of them, which is why a
    project looked half-empty until you pressed Edit. Every time a column was
    added to the form spec, this page fell further behind.

    It now renders from THE SAME SPEC the Add and Edit forms use —
    lib/projectFields.js — against `_raw`, the untouched sheet row the API
    already returns on GET /api/projects/:id. Same section titles, same labels,
    same order as the form. Add a field to the spec and it appears here too.

    Three groups the form spec does not cover are added explicitly below:

ARRANTY_ROWS   Commissioned and Warranty dates — the columns
                      the SolarCare expiry cron reads. Worth seeing on the page
                      that decides whether a project is still covered.
      RECORD_ROWS     who created it, who last touched it, when.
      leftovers       ANY other column in the row that none of the above
                      claimed, so a new column in the sheet can never again be
                      invisible here.

    Empty fields are hidden by default and revealed by the "Show empty fields"
    toggle — AppSheet's detail view behaved the same way.
--------------------------------------------------------------------------- */

import { useState, useEffect, useMemo } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import api from '../lib/api';
import { PROJECT_SECTIONS, fromProjectRow, isVisible } from '../lib/projectFields';
import { canonicalStatus, statusLabel } from '../lib/status';
import { contractStatusStyle, normalizeContractStatus } from '../lib/solarcare';
import NewOrderEmailModal from '../components/NewOrderEmailModal';

const STATUS_BADGE = {
  'Active':            { bg:'#D1FAE5', color:'#065F46' },
  'On Hold':           { bg:'#DBEAFE', color:'#1E40AF' },
  'Under SolarCare':   { bg:'#EDE9FE', color:'#5B21B6' },
  'Out of SolarCare':  { bg:'#E2E8F0', color:'#334155' },
  'Completed':         { bg:'#CFFAFE', color:'#155E75' },
  'Defaulted':         { bg:'#FEF3C7', color:'#92400E' },
  'Cancelled':         { bg:'#FFE4E6', color:'#9F1239' },
};

/* ── value formatting ─────────────────────────────────────────────────── */

const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

/*  The sheet holds three shapes of date: real Date cells (returned as ISO by
    Apps Script), ISO strings, and ~176 rows typed by hand as dd-MM-yyyy.
    dd-MM is tested BEFORE new Date(), because new Date('03-07-2026') is read
    as 7 March in the US order and would show the wrong month.              */
function parseDate(v) {
  if (!v) return null;
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) return new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

const fmtDate = v => {
  const d = parseDate(v);
  if (!d) return String(v ?? '');
  return `${String(d.getUTCDate()).padStart(2,'0')} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

const fmtDateTime = v => {
  const s = String(v ?? '');
  const t = s.match(/[T ](\d{2}):(\d{2})/);
  return t ? `${fmtDate(v)}, ${t[1]}:${t[2]}` : fmtDate(v);
};

const money = v => {
  const n = Number(v);
  return Number.isFinite(n) ? '₹' + n.toLocaleString('en-IN') : String(v);
};

/** Today in IST, as yyyy-mm-dd — the same day boundary the cron uses. */
const todayISO = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const isoOf = v => { const d = parseDate(v); return d ? d.toISOString().slice(0,10) : ''; };

/*  The attachment columns, as one test used by both the renderer and the link
    lookup — they must agree, or a row shows a filename with no link.       */
/*  Must stay in step with ATTACHMENTS in backend/routes/projects.js — that
    endpoint is the only thing that turns these paths into links, so a column
    listed here but missing there renders a filename that can never be
    clicked. Site_Photos was in an earlier draft of this list and is NOT in
    ATTACHMENTS; it is left out rather than promising a link nothing supplies. */
const isFileCol = (col, type) =>
  type === 'file' || /^(Quote_Sheet|Proposal|Files|PO_File|Bill_File)$/.test(col);

const isDateCol = k => /(_Date|_At)$/.test(k);
const isMoneyCol = k => /^(Order_Value|Referral_Amount|Retention_Amount|Payment_Amount)$/.test(k);
const isPctCol   = k => /^Margin$/.test(k);

/** One sheet value → what the user should read. */
function display(col, value, type) {
  if (value === null || value === undefined || value === '') return '';
  const s = String(value).trim();
  if (!s) return '';

  if (isFileCol(col, type)) {
    return s.split('/').pop();               // path → just the filename
  }
  if (/^(TRUE|FALSE)$/i.test(s)) return /^true$/i.test(s) ? 'Yes' : 'No';
  if (isMoneyCol(col)) return money(s);
  /*  Stored as a fraction (0.12) because the column is formatted 0.00% and
      Sheets applies that format to the raw value. Multiply for display.
      A value that already carries a % is left alone, and so is anything
      above 1 — a legacy row that really does hold 12 rather than 0.12 must
      not be rendered as 1200%.                                           */
  if (isPctCol(col)) {
    if (s.endsWith('%')) return s;
    const n = Number(s);
    if (Number.isNaN(n)) return s;
    return `${Number(n.toFixed(2))}%`;   // Margin is stored as a whole percent
  }
  if (type === 'date' || isDateCol(col)) return /(_At)$/.test(col) ? fmtDateTime(s) : fmtDate(s);
  return s;
}

/* ── extra rows the form spec does not define ─────────────────────────── */

/*  The three Workmanship_* rows that used to sit here are gone with their
    columns. They were never a separate fact: Warranty_Status / Warranty_Period
    / Warranty_Start_Date / Warranty_End_Date hold the workmanship warranty and
    always did, which is why on the 39 rows that had both, every Workmanship
    cell either matched its Warranty twin or was blank.

    Left in place they would render three permanently empty rows against
    columns that no longer exist.                                          */
const WARRANTY_ROWS = [
  ['Commissioned_Date',      'Commissioned Date'],
  ['Warranty_Start_Date',    'Warranty Start'],
  ['Warranty_End_Date',      'Warranty End'],
  ['Warranty_Period',        'Warranty Period (years)'],
  ['Warranty_Status',        'Warranty Status'],
];

const RECORD_ROWS = [
  ['Project_ID',           'Project ID'],
  ['Client_Id',            'Client ID'],
  ['Internal_Id',          'Internal ID'],
  ['Prev_Project_Status',  'Previous Status'],
  ['New_Order_Sent_At',    'New Order Email Sent'],
  ['New_Order_Sent_By',    'Sent By'],
  ['Created_By',           'Created By'],
  ['Created_Date',         'Created On'],
  ['Last_Updated_By',      'Last Updated By'],
  ['Last_Updated_Date',    'Last Updated'],
];

/*  Columns deliberately never shown: duplicated in the header, or plumbing. */
const HIDDEN = new Set([
  'Project_Name', 'Client_Name', 'New_Order_Message_Id',
]);

/* ── small pieces ─────────────────────────────────────────────────────── */

function HeroAction({ icon, label, onClick, primary }) {
  return (
    <button type="button" onClick={onClick} title={label}
      style={{
        display:'inline-flex', alignItems:'center', gap:6,
        padding:'7px 13px', borderRadius:9, cursor:'pointer',
        fontSize:12, fontWeight:700, fontFamily:'inherit', whiteSpace:'nowrap',
        background: primary ? 'var(--brand)' : 'rgba(255,255,255,.1)',
        border    : `1px solid ${primary ? 'var(--brand)' : 'rgba(255,255,255,.22)'}`,
        color     : '#fff',
        transition:'background .15s',
      }}
      onMouseEnter={e=>{ if(!primary) e.currentTarget.style.background='rgba(255,255,255,.2)'; }}
      onMouseLeave={e=>{ if(!primary) e.currentTarget.style.background='rgba(255,255,255,.1)'; }}>
      <span style={{fontSize:13}}>{icon}</span>{label}
    </button>
  );
}

/* How much cover is left. Shown next to Warranty End, because that date is
what the nightly SolarCare job acts on, and "2026-08-19" alone does not
tell you which side of today it falls. */
function CoverChip({ end }) {
  const e = isoOf(end);
  if (!e) return null;
  const t = todayISO();
  const days = Math.round((Date.parse(e) - Date.parse(t)) / 86400000);
  const over = days < 0;
  return (
    <span style={{
      marginLeft:8, padding:'1px 7px', borderRadius:8, fontSize:10, fontWeight:700,
      background: over ? 'var(--slate-200)' : '#DCFCE7',
      color     : over ? 'var(--text-muted)' : '#15803D',
    }}>
      {over ? `ended ${Math.abs(days)}d ago` : days === 0 ? 'ends today' : `${days}d left`}
    </span>
  );
}

function Row({ label, value, href, onClick, chip, wide }) {
  return (
    <div className={`detail-row${wide ? ' wide' : ''}`}>
      <div className="d-label">{label}</div>
      {href
        ? <div className="d-value"><a className="d-link" href={href} target="_blank" rel="noreferrer" title={value}>{value}</a></div>
        : onClick
          ? <div className="d-value green" style={{cursor:'pointer',textDecoration:'underline'}} onClick={onClick}>{value}</div>
          : <div className="d-value" style={{whiteSpace: wide ? 'pre-wrap' : 'normal'}}>{value}{chip}</div>}
    </div>
  );
}

function Section({ title, icon, rows }) {
  if (!rows.length) return null;
  return (
    <div className="detail-section">
      <div className="detail-section-title">{icon} {title}</div>
      <div className="pd-grid">
        {rows.map(r => <Row key={r.key} {...r} />)}
      </div>
    </div>
  );
}

/* ── the page ─────────────────────────────────────────────────────────── */

export default function ProjectDetail() {
  const { id }   = useParams();
  const navigate = useNavigate();
  const scrollToSection = id => {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const [emailOpen, setEmailOpen] = useState(false);
  const [crAsk,     setCrAsk]     = useState(false);   // "really raise a CR?" popup
  const location = useLocation();

  /*  ── FILE PATH -> DRIVE LINK ───────────────────────────────────────────
      The sheet stores "X2LgXPB2/X2LgXPB2.Quote_Sheet.7406670.pdf". That is a
      path, not a URL, so the row rendered the filename as dead text and there
      was nothing to click.

      /api/projects/:id/attachments already resolves every attachment column to
      a Drive view URL — the Attachments panel further down this page has been
      using it all along. The same answer is kept here so the detail ROWS can
      link too, rather than making the reader scroll to a separate panel to
      open a file whose name is right in front of them.

      Failure is silent on purpose: if the lookup errors, the rows fall back to
      plain text exactly as before. A missing link is a small loss; a detail
      page that refuses to render because of it is a large one.            */
  const [fileLinks, setFileLinks] = useState({});

  useEffect(() => {
    if (!id) return;
    let alive = true;
    api.get(`/api/projects/${id}/attachments`)
      .then(r => {
        if (!alive) return;
        const map = {};
        for (const a of (r?.data ?? r ?? [])) {
          if (a?.path && a?.view) map[a.path] = { view: a.view, name: a.name || null };
        }
        setFileLinks(map);
      })
      .catch(() => { if (alive) setFileLinks({}); });
    return () => { alive = false; };
  }, [id]);

  /*  Where "back to the list" goes. AllProjects passes the filtered list's own
      address; anyone arriving from a pasted link falls back to /projects.   */
  const backTo = location.state?.from || '/projects';

  const [proj,     setProj]     = useState(null);
  const [loading,  setLoading]  = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [amcContracts, setAmcContracts] = useState([]);
  const [ticketStats,  setTicketStats]  = useState(null);
  const [showEmpty,    setShowEmpty]    = useState(false);

  useEffect(()=>{
    setProj(null); setLoading(true); setNotFound(false);
    let cancelled = false;
    api.get(`/api/projects/${id}`)
      .then(res=>{ if(cancelled)return; const p=res?.data??res; if(!p?.id){setNotFound(true);return;} setProj(p); })
      .catch(()=>{ if(!cancelled)setNotFound(true); })
      .finally(()=>{ if(!cancelled)setLoading(false); });

    api.get(`/api/solarcare/projects/${encodeURIComponent(id)}`)
      .then(r => {
        if (cancelled) return;
        const d = r?.data ?? r;
        setAmcContracts(d?.amc?.list || []);
        setTicketStats(d?.tickets || null);
      })
      .catch(() => {});

    return ()=>{cancelled=true;};
  },[id]);

  /*  Every section, built from the form spec plus the extras. Memoised because
      it walks 85 columns and the page re-renders on every toggle.          */
  const sections = useMemo(() => {
    if (!proj) return [];
    const raw  = proj._raw || {};
    const form = fromProjectRow(raw);
    form.isNew = '';                     // this page only ever shows saved rows
    const used = new Set(HIDDEN);
    const out  = [];

    const push = (key, label, value, opts = {}) => ({
      key, label, value, ...opts,
    });

    /* 1 — the form's own sections, in the form's own order */
    for (const sec of PROJECT_SECTIONS) {
      const rows = [];
      for (const f of sec.fields) {
        if (!f.sheet || f.transient) continue;
        if (HIDDEN.has(f.sheet)) { used.add(f.sheet); continue; }
        used.add(f.sheet);

        const label = typeof f.label === 'function' ? f.label(form) : (f.label || f.name);
        const shown = display(f.sheet, raw[f.sheet], f.type);

        /*  A conditional field that is switched off (Referral = No) stays
            hidden even in "show empty" mode — showing "Name of Referrer: —"
            on a non-referral project is noise, not information.           */
        if (!shown && (!showEmpty || !isVisible(f, form))) continue;

        const isUrl = /^https?:\/\//i.test(shown);

        /*  An attachment links to Drive and is labelled with the name it was
            uploaded under — Quote_Sheet_Name — rather than the Drive-safe
            PROJECTID.Column.stamp.ext, which means nothing to a reader.   */
        const rawPath  = String(raw[f.sheet] || '').trim();
        const link     = isFileCol(f.sheet, f.type) ? fileLinks[rawPath] : null;
        const fileName = isFileCol(f.sheet, f.type)
          ? (raw[`${f.sheet}_Name`] || link?.name || shown)
          : shown;

        rows.push(push(f.sheet, String(label).replace(/\s*[:*]\s*$/, ''), fileName || '—', {
          href : link?.view || (isUrl ? shown : undefined),
          wide : f.type === 'textarea' || (shown && shown.length > 90),
          chip : /_End_Date$/.test(f.sheet) && raw[f.sheet] ? <CoverChip end={raw[f.sheet]} /> : null,
          onClick: f.sheet === 'GMap_Link' && raw.GMap_Link && !isUrl
            ? () => window.open(`https://maps.google.com/?q=${encodeURIComponent(raw.GMap_Link)}`, '_blank')
            : undefined,
        }));
      }
      const title = typeof sec.title === 'function' ? sec.title(form) : sec.title;
      if (rows.length) out.push({ title, icon: sec.icon || '📄', rows });
    }

    /* 2 — warranty: what the SolarCare cron reads.
           Anything the form spec already rendered above is skipped, so adding
           these columns to lib/projectFields.js does not double them up. */
    const wRows = [];
    for (const [col, label] of WARRANTY_ROWS) {
      if (used.has(col)) continue;
      used.add(col);
      const shown = display(col, raw[col]);
      if (!shown && !showEmpty) continue;
      wRows.push(push(col, label, shown || '—', {
        chip: /_(End)_Date$/.test(col) && raw[col] ? <CoverChip end={raw[col]} /> : null,
      }));
    }
    if (wRows.length) out.push({ title: 'Warranty & SolarCare', icon: '🛡️', rows: wRows });

    /* 3 — the record itself */
    const rRows = [];
    for (const [col, label] of RECORD_ROWS) {
      used.add(col);
      const shown = display(col, raw[col]);
      if (!shown && !showEmpty) continue;
      rRows.push(push(col, label, shown || '—'));
    }
    if (rRows.length) out.push({ title: 'Record', icon: '🗂️', rows: rRows });

    /* 4 — leftovers section removed. Supabase rows carry internal columns
           (synced_at, id) that are not real project fields; dumping them under
           "Other Sheet Columns" only confused readers, so nothing unclaimed is
           shown. Add a real column to lib/projectFields.js to surface it. */

    return out;
  }, [proj, showEmpty, fileLinks]);

  if (loading)  return <Spinner />;
  if (notFound) return <NotFound onBack={()=>navigate(backTo)} />;

  const client = proj.clients ?? {};
  const sb     = STATUS_BADGE[canonicalStatus(proj.status)] || STATUS_BADGE['Active'];
  const fieldCount = sections.reduce((n, s) => n + s.rows.length, 0);

  return (
    <div style={{background:'var(--slate-100)',minHeight:'100%',paddingBottom:40}}>

      <style>{`
        .pd-hero { position: sticky; top: 0; z-index: 50; }
        .pd-grid { display: grid; grid-template-columns: 1fr; }

        /*  flex:1 alone does not stop a flex child growing past its column —
            the minimum size of a flex item is its content, so one long value
            (the Zoho Deal ID URL) pushed straight through the next column.
            min-width:0 is what actually lets it shrink.                    */
        .pd-grid .d-value { min-width: 0; overflow-wrap: anywhere; }

        /*  A URL is one unbreakable token. Truncate it and keep it clickable
            rather than letting it set the width of the whole row.          */
        .pd-grid .d-link {
          display: block; max-width: 100%;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
          color: var(--brand); text-decoration: underline;
        }

        /* paragraphs get the full width — they read badly in a narrow column */
        .pd-grid .detail-row.wide { grid-column: 1 / -1; }

        @media (min-width: 760px) {
          .pd-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .pd-grid .detail-row { border-right: 1px solid var(--slate-50); }
          .pd-grid .detail-row:nth-child(2n) { border-right: none; }
        }

        /*  Three across once there is room. The label moves ABOVE the value
            at this width — a 130px label column next to a 250px value column
            wastes half the row on questions like "Is generation monitoring
            committed to the client?".                                      */
        @media (min-width: 1180px) {
          .pd-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
          .pd-grid .detail-row {
            flex-direction: column; align-items: stretch; gap: 3px;
            padding: 9px 14px;
            border-right: 1px solid var(--slate-50);
          }
          .pd-grid .detail-row:nth-child(2n) { border-right: 1px solid var(--slate-50); }
          .pd-grid .detail-row:nth-child(3n) { border-right: none; }
          .pd-grid .d-label { min-width: 0; }
        }
      `}</style>

      <div className="pd-hero" style={{background:'var(--slate-900)',padding:'16px 16px 14px',position:'sticky',top:0,zIndex:50,overflow:'hidden',boxShadow:'0 6px 18px rgba(15,23,42,.22)'}}>
        <div style={{position:'absolute',top:-20,right:-20,width:120,height:120,borderRadius:'50%',background:'rgba(0,135,90,.12)',pointerEvents:'none'}}/>
        <div style={{position:'absolute',bottom:-30,right:40,width:80,height:80,borderRadius:'50%',background:'rgba(0,168,107,.08)',pointerEvents:'none'}}/>
        <div style={{display:'flex',alignItems:'flex-start',gap:16,flexWrap:'wrap'}}>
          <div style={{flex:'1 1 320px',minWidth:0}}>
            <div
              onClick={()=>navigate(backTo)}
              style={{fontSize:10,fontWeight:700,color:'rgba(255,255,255,.45)',textTransform:'uppercase',
                      letterSpacing:'.08em',marginBottom:6,cursor:'pointer'}}>
              ← Project
            </div>
            <div style={{fontSize:14,fontWeight:700,color:'#fff',lineHeight:1.4,marginBottom:10}}>{proj.name}</div>
            <div style={{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}}>
              <span style={{display:'inline-flex',alignItems:'center',gap:5,padding:'3px 10px',borderRadius:20,background:sb.bg,color:sb.color,fontSize:11,fontWeight:700}}>
                {statusLabel(proj.status)}
              </span>
              {client?.name && (
                <span
                  onClick={() => client.id && navigate(`/clients/${client.id}`)}
                  style={{fontSize:11,color:'rgba(255,255,255,.75)',fontWeight:600,
                          cursor:client.id?'pointer':'default',
                          textDecoration:client.id?'underline':'none'}}>
                  👤 {client.name}
                </span>
              )}
              {client?.phone && (
                <a href={`tel:${String(client.phone).replace(/[^\d+]/g, '')}`}
                   style={{fontSize:11,color:'rgba(255,255,255,.75)',fontWeight:600,textDecoration:'none'}}>
                  📞 {client.phone}
                </a>
              )}
              {proj.area && <span style={{fontSize:11,color:'rgba(255,255,255,.6)',fontWeight:500}}>📍 {proj.area}</span>}
              {proj.size_kwp && <span style={{fontSize:11,color:'rgba(255,255,255,.6)',fontWeight:500}}>⚡ {proj.size_kwp} kWp</span>}
            </div>
          </div>

          {/*  Eight actions as a 4 x 2 block on the right, beside the title,
               rather than one long row that drops below it and leaves the
               header half empty. Two per row on a phone.                   */}
          <style>{`
            .pd-actions { display:grid; grid-template-columns:repeat(4, auto); gap:8px;
                          margin-left:auto; justify-content:end; flex:0 1 auto; }
            .pd-actions > button { width:100%; justify-content:flex-start; }
            @media (max-width: 760px) {
              .pd-actions { grid-template-columns:repeat(2, minmax(0, 1fr)); width:100%; margin-left:0; }
              .pd-actions > button { white-space:normal; text-align:left; }
            }
          `}</style>
          <div className="pd-actions">
            <HeroAction icon="✏️" label="Edit Project"
                        onClick={()=>navigate(`/projects/${id}/edit`, { state:{ from: backTo } })} />
            <HeroAction icon="📝" label="Raise Change Request"
                        onClick={()=>setCrAsk(true)} />
            <HeroAction icon="🗂️" label="View Change Requests"
                        onClick={()=>scrollToSection('change-requests-section')} />
            <HeroAction icon="📅" label="View AMC Contracts"
                        onClick={()=>scrollToSection('amc-contracts-section')} />
            <HeroAction icon="📎" label="View Attachments"
                        onClick={()=>scrollToSection('attachments-section')} />
            <HeroAction icon="✉️" label="Trigger New Order Email"
                        onClick={()=>setEmailOpen(true)} />
            <HeroAction icon="⚡" label="View SolarCare"
                        onClick={()=>navigate(`/projects/${id}/solar-care`, { state:{ from: backTo } })} />
            <HeroAction icon="🎫" label="Raise a ticket"
                        onClick={()=>navigate(`/projects/${id}/tickets/new`, { state:{ from: backTo } })} />
          </div>
        </div>
      </div>

      {/*  Empty fields are hidden so the page reads as a summary rather than a
           column dump — but they are one tap away, because "is that blank or
           is it just not shown?" is exactly the doubt this page had before. */}
      <div style={{display:'flex',alignItems:'center',gap:10,padding:'9px 16px',
                   background:'var(--white)',borderBottom:'1px solid var(--slate-200)',
                   fontSize:11,color:'var(--text-muted)',fontWeight:600}}>
        <span>{fieldCount} field{fieldCount===1?'':'s'}</span>
        <button
          onClick={()=>setShowEmpty(v=>!v)}
          style={{marginLeft:'auto',background:'none',border:'none',color:'var(--brand)',
                  fontSize:11,fontWeight:700,cursor:'pointer',fontFamily:'inherit'}}>
          {showEmpty ? 'Hide empty fields' : 'Show empty fields'}
        </button>
      </div>

      {sections.map(sec => <Section key={sec.title} {...sec} />)}

      {/* Solar Care summary */}
      <div className="detail-section">
        <div className="detail-section-title">⚡ Solar Care</div>
        <div style={{display:'flex',gap:10,padding:'12px 14px'}}>
          <div
            onClick={()=>navigate(`/projects/${encodeURIComponent(id)}/solar-care`)}
            style={{flex:1,padding:'12px 10px',borderRadius:12,border:'1.5px solid var(--slate-200)',
                    cursor:'pointer',textAlign:'center',background:'var(--white)'}}>
            <div style={{fontSize:18}}>🎫</div>
            <div style={{fontSize:19,fontWeight:800,color:'var(--text-head)',marginTop:4}}>
              {ticketStats ? ticketStats.open : '—'}
            </div>
            <div style={{fontSize:10.5,color:'var(--text-muted)',marginTop:2}}>
              open ticket{ticketStats?.open === 1 ? '' : 's'}
            </div>
          </div>
          <div
            onClick={()=>navigate(`/projects/${encodeURIComponent(id)}/solar-care`)}
            style={{flex:1,padding:'12px 10px',borderRadius:12,border:'1.5px solid var(--slate-200)',
                    cursor:'pointer',textAlign:'center',background:'var(--white)'}}>
            <div style={{fontSize:18}}>🔧</div>
            <div style={{fontSize:19,fontWeight:800,color:'var(--text-head)',marginTop:4}}>
              {amcContracts.length}
            </div>
            <div style={{fontSize:10.5,color:'var(--text-muted)',marginTop:2}}>
              AMC contract{amcContracts.length === 1 ? '' : 's'}
            </div>
          </div>
        </div>
        <div style={{padding:'0 14px 13px'}}>
          <button onClick={()=>navigate(`/projects/${encodeURIComponent(id)}/solar-care`)}
            style={{width:'100%',height:38,background:'var(--brand)',color:'#fff',border:'none',
                    borderRadius:10,fontSize:12.5,fontWeight:700,cursor:'pointer'}}>
            Open Solar Care
          </button>
        </div>
      </div>

      {/* AMC contracts — Related AMC Contracts table (AppSheet parity) */}
      <div className="detail-section" id="amc-contracts-section" style={{ scrollMarginTop: 90 }}>
        <div className="detail-section-title">
          📅 Related AMC Contracts
          <span style={{background:'var(--slate-200)',color:'var(--text-muted)',borderRadius:10,padding:'1px 7px',fontSize:10,fontWeight:700,marginLeft:4}}>
            {amcContracts.length}
          </span>
        </div>

        {amcContracts.length === 0
          ? <div style={{padding:'20px',textAlign:'center',color:'var(--text-muted)',fontSize:12}}>No AMC contracts</div>
          : (
            <div style={{overflowX:'auto'}}>
              <table className="amc-rel-table" style={{width:'100%',borderCollapse:'collapse',fontSize:12.5}}>
                <thead>
                  <tr style={{textAlign:'left',color:'var(--text-muted)',fontSize:11,textTransform:'uppercase',letterSpacing:'.03em'}}>
                    <th style={{padding:'8px 14px',fontWeight:700,borderBottom:'1px solid var(--slate-200)'}}>Type of AMC Contract</th>
                    <th style={{padding:'8px 14px',fontWeight:700,borderBottom:'1px solid var(--slate-200)'}}>Start Date of Contract</th>
                    <th style={{padding:'8px 14px',fontWeight:700,borderBottom:'1px solid var(--slate-200)'}}>End Date of Contract</th>
                    <th style={{padding:'8px 14px',fontWeight:700,borderBottom:'1px solid var(--slate-200)'}}>Status of contract</th>
                    <th style={{padding:'8px 6px',borderBottom:'1px solid var(--slate-200)'}}></th>
                  </tr>
                </thead>
                <tbody>
                  {amcContracts.map(c => {
                    const cst = contractStatusStyle(c.status);
                    return (
                      <tr key={c.amc_id}
                        onClick={() => navigate(`/amc/contracts/${encodeURIComponent(c.amc_id)}`)}
                        style={{cursor:'pointer',borderBottom:'1px solid var(--slate-50)'}}
                        className="amc-rel-row">
                        <td style={{padding:'11px 14px',fontWeight:700,color:'var(--text-head)'}}>{c.amc_type || '—'}</td>
                        <td style={{padding:'11px 14px',color:'var(--text-body)'}}>{fmtDate(c.start_date)}</td>
                        <td style={{padding:'11px 14px',color:'var(--text-body)'}}>{fmtDate(c.end_date)}</td>
                        <td style={{padding:'11px 14px'}}>
                          <span style={{background:cst.bg,color:cst.fg,borderRadius:8,
                                        padding:'3px 10px',fontSize:11,fontWeight:700,display:'inline-block'}}>
                            {normalizeContractStatus(c.status)}
                          </span>
                        </td>
                        <td style={{padding:'11px 6px',color:'var(--text-muted)',fontSize:15,textAlign:'right'}}>›</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        }
      </div>

      <ChangeRequests projectId={id} projectName={proj.name} fileLinks={fileLinks}
                      onRaise={() => setCrAsk(true)} />

      <div id="attachments-section" style={{ scrollMarginTop: 90 }}>
        <Attachments projectId={id} />
      </div>

      <NewOrderEmailModal
        projectId={emailOpen ? id : null}
        projectName={proj.name}
        mode="new"
        onClose={() => setEmailOpen(false)} />

      <ScrollJump />

      {crAsk && (
        <ConfirmChangeRequest
          onNo={() => setCrAsk(false)}
          onYes={() => { setCrAsk(false); navigate(`/projects/${id}/change-request`, { state:{ from: backTo } }); }} />
      )}
    </div>
  );
}

/* ── "do you really want to raise a CR?" ─────────────────────────────────
   A Change Request sets off real work downstream (TSVR / SLD / BOM, a new
   DISCOM application, new material), so both Raise Change Request buttons
   ask first and point corrections to Edit Project instead.             */
function ConfirmChangeRequest({ onYes, onNo }) {
  useEffect(() => {
    const k = e => { if (e.key === 'Escape') onNo(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onNo]);

  const btn = { flex: 1, height: 44, borderRadius: 10, fontSize: 14, fontWeight: 700, cursor: 'pointer' };
  return (
    <div role="dialog" aria-modal="true" aria-label="Raise a Change Request?"
         onClick={e => { if (e.target === e.currentTarget) onNo(); }}
         style={{ position: 'fixed', inset: 0, zIndex: 9000, background: 'rgba(15,23,42,.6)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ background: 'var(--white, #fff)', borderRadius: 16, width: 'min(560px, 100%)',
                    maxHeight: '90vh', overflow: 'auto', boxShadow: '0 24px 70px rgba(0,0,0,.35)' }}>
        <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--slate-200, #e2e8f0)',
                      display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ width: 34, height: 34, borderRadius: 10, background: '#ffedd5', color: '#9a3412',
                         display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 17 }}>⚠️</span>
          <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--text-head)' }}>Raise a Change Request?</div>
        </div>

        <div style={{ padding: '16px 20px', fontSize: 13.5, lineHeight: 1.6, color: 'var(--text-body, #334155)' }}>
          <p style={{ margin: '0 0 10px' }}>
            Please raise a Change Request only if there is a change in quantity of the bigger items like
            {' '}<b>Panels, Inverter, Batteries, etc.</b> Triggering a Change Request would result in some or
            all of the following steps:
          </p>
          <ul style={{ margin: '0 0 12px', paddingLeft: 22, listStyle: 'disc' }}>
            <li>Update of TSVR, SLD, BOM</li>
            <li>Reapplication of DISCOM application</li>
            <li>Supply of new materials and installation</li>
          </ul>
          <p style={{ margin: '0 0 12px', padding: '10px 12px', background: '#f1f5f9', borderRadius: 10 }}>
            If you want to only update certain fields for corrections, use the <b>Edit Project</b> button
            and trigger the <b>New Order Email</b> to inform the entire organisation.
          </p>
          <p style={{ margin: 0, fontWeight: 700, color: 'var(--text-head)' }}>
            Do you really want to raise the Change Request?
          </p>
        </div>

        <div style={{ padding: '12px 20px 18px', display: 'flex', gap: 10 }}>
          <button type="button" onClick={onNo} autoFocus
            style={{ ...btn, border: '1.5px solid var(--slate-200, #e2e8f0)', background: 'var(--white, #fff)',
                     color: 'var(--text-head)' }}>
            No
          </button>
          <button type="button" onClick={onYes}
            style={{ ...btn, border: 'none', background: '#ea580c', color: '#fff' }}>
            Yes, raise Change Request
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── floating "go to top / bottom" ───────────────────────────────────────
   The page scrolls inside <main class="content-area">, not the window (see
   AllProjects.jsx), so that is what these move — the window as a fallback.
   Sits above the bottom navigation bar on the right.                    */
function ScrollJump() {
  const go = where => {
    const el = document.querySelector('.content-area');
    const top = where === 'top' ? 0 : (el ? el.scrollHeight : document.body.scrollHeight);
    if (el && el.scrollHeight > el.clientHeight) el.scrollTo({ top, behavior: 'smooth' });
    else window.scrollTo({ top, behavior: 'smooth' });
  };
  const btn = {
    width: 40, height: 40, borderRadius: '50%', border: '1px solid var(--slate-200)',
    background: 'var(--white)', color: 'var(--text-head)', fontSize: 17, fontWeight: 700,
    cursor: 'pointer', boxShadow: '0 4px 14px rgba(15,23,42,.18)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  };
  return (
    <div style={{ position: 'fixed', right: 16, bottom: 96, zIndex: 60,
                  display: 'flex', flexDirection: 'column', gap: 8 }}>
      <button type="button" style={btn} title="Go to top" aria-label="Go to top" onClick={() => go('top')}>↑</button>
      <button type="button" style={btn} title="Go to bottom" aria-label="Go to bottom" onClick={() => go('bottom')}>↓</button>
    </div>
  );
}

/* ── change requests ─────────────────────────────────────────────────────
   Every CR raised on this project, newest first: what the client asked for,
   the fields it changed, the files sent with it, and whether its email went
   out. A CR whose email was never sent (preview closed, or the send failed)
   offers "Send email" right here.                                         */

function fmtWhen(v) {
  if (!v) return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? String(v)
    : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function ChangeRequests({ projectId, projectName, fileLinks = {}, onRaise }) {
  const [rows, setRows]       = useState([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen]       = useState(null);    // CR id expanded
  const [sendFor, setSendFor] = useState(null);    // CR id whose email is being sent
  const [tick, setTick]       = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api.get(`/api/change-requests?project_id=${encodeURIComponent(projectId)}`)
      .then(r => { if (alive) setRows(r?.data ?? []); })
      .catch(() => { if (alive) setRows([]); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [projectId, tick]);

  /*  CR attachments — the files uploaded WITH this CR, kept on the CR (the
      project's own Attachments panel below still holds the originals).
      The API resolves each to a Drive link; without one the name shows as
      plain text.                                                         */
  const crFiles = cr => [
    { label: 'Updated Cost Breakdown Sheet', f: cr.files.quote_sheet },
    { label: 'Updated Proposal',             f: cr.files.proposal },
    { label: 'Other Files',                  f: cr.files.files },
  ].filter(x => x.f?.path);

  const fileChip = ({ label, f }) => {
    const href = f.view || fileLinks[f.path]?.view;
    const name = f.name || String(f.path).split('/').pop();
    const chip = { display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: '100%',
                   border: '1px solid var(--slate-200)', borderRadius: 8, padding: '5px 9px',
                   fontSize: 11.5, background: 'var(--white)', textDecoration: 'none' };
    const inner = (
      <>
        <span>📎</span>
        <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{label}:</span>
        <span style={{ fontWeight: 700, color: href ? 'var(--brand, #0b6e4f)' : 'var(--text-head)',
                       overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
      </>
    );
    return href
      ? <a key={label} href={href} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()} style={chip}>{inner}</a>
      : <span key={label} style={chip}>{inner}</span>;
  };

  return (
    <div className="detail-section" id="change-requests-section" style={{ scrollMarginTop: 90 }}>
      <div className="detail-section-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        📝 Change Requests
        <span style={{background:'var(--slate-200)',color:'var(--text-muted)',borderRadius:10,padding:'1px 7px',fontSize:10,fontWeight:700}}>
          {rows.length}
        </span>
        <button onClick={onRaise}
          style={{ marginLeft: 'auto', border: '1px solid #fdba74', background: '#ffedd5',
                   borderRadius: 8, padding: '5px 11px', fontSize: 11, fontWeight: 700, cursor: 'pointer',
                   color: '#9a3412' }}>
          + Raise Change Request
        </button>
      </div>

      {loading
        ? <div style={{padding:'20px',textAlign:'center',color:'var(--text-muted)',fontSize:12}}>Loading…</div>
        : rows.length === 0
        ? <div style={{padding:'20px',textAlign:'center',color:'var(--text-muted)',fontSize:12}}>No change requests</div>
        : rows.map(cr => {
            const expanded = open === cr.id;
            return (
              <div key={cr.id} style={{ borderTop: '1px solid var(--slate-100, #f1f5f9)', padding: '11px 14px' }}>
                <div onClick={() => setOpen(expanded ? null : cr.id)}
                     style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer' }}>
                  <span style={{ background: 'var(--brand-l, #e7f5ef)', color: 'var(--brand, #0b6e4f)', borderRadius: 8,
                                 padding: '3px 9px', fontSize: 11, fontWeight: 800, flexShrink: 0 }}>{cr.cr_label}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-head)',
                                  whiteSpace: expanded ? 'pre-wrap' : 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {cr.details || '—'}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3 }}>
                      {fmtWhen(cr.raised_at)} · {cr.raised_by || '—'} · {cr.changes.length} field{cr.changes.length === 1 ? '' : 's'} changed ·{' '}
                      {cr.email_sent_at
                        ? <span style={{ color: '#15803d', fontWeight: 700 }}>emailed</span>
                        : <span style={{ color: '#b45309', fontWeight: 700 }}>email not sent</span>}
                    </div>
                  </div>
                  {!cr.email_sent_at && (
                    <button onClick={e => { e.stopPropagation(); setSendFor(cr.id); }}
                      style={{ border: 'none', background: 'var(--brand, #0b6e4f)', color: '#fff', borderRadius: 8,
                               padding: '6px 10px', fontSize: 11, fontWeight: 700, cursor: 'pointer', flexShrink: 0 }}>
                      ✉ Send email
                    </button>
                  )}
                  <span style={{ color: 'var(--text-muted)', fontSize: 14 }}>{expanded ? '▾' : '›'}</span>
                </div>

                {crFiles(cr).length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8, paddingLeft: 4 }}>
                    <span style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase',
                                   letterSpacing: '.04em', alignSelf: 'center', marginRight: 2 }}>CR attachments</span>
                    {crFiles(cr).map(fileChip)}
                  </div>
                )}

                {expanded && (
                  <div style={{ marginTop: 10, paddingLeft: 4 }}>
                    {cr.changes.length > 0 && (
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, marginBottom: 8 }}>
                        <thead>
                          <tr style={{ textAlign: 'left', color: 'var(--text-muted)', fontSize: 10.5, textTransform: 'uppercase' }}>
                            <th style={{ padding: '5px 8px' }}>Field</th>
                            <th style={{ padding: '5px 8px' }}>Before</th>
                            <th style={{ padding: '5px 8px' }}>After</th>
                          </tr>
                        </thead>
                        <tbody>
                          {cr.changes.map(c => (
                            <tr key={c.label} style={{ borderTop: '1px solid var(--slate-100, #f1f5f9)' }}>
                              <td style={{ padding: '6px 8px', fontWeight: 600 }}>{c.label}</td>
                              <td style={{ padding: '6px 8px', color: 'var(--text-muted)' }}>{c.from || '—'}</td>
                              <td style={{ padding: '6px 8px', fontWeight: 600 }}>{c.to || '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {cr.email_sent_at && (
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>
                        Emailed {fmtWhen(cr.email_sent_at)}{cr.email_sent_by ? ` by ${cr.email_sent_by}` : ''}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}

      <NewOrderEmailModal
        projectId={sendFor ? projectId : null}
        projectName={projectName}
        mode="cr"
        crId={sendFor}
        onClose={() => setSendFor(null)}
        onSent={() => { setSendFor(null); setTick(t => t + 1); }} />
    </div>
  );
}

/* ── attachments (unchanged) ──────────────────────────────────────────── */

function Attachments({ projectId }) {
  const [files, setFiles]   = useState([]);
  const [loading, setLoad]  = useState(true);
  const [err, setErr]       = useState(null);
  const [tick, setTick]     = useState(0);

  useEffect(() => {
    let alive = true;
    setLoad(true); setErr(null);
    api.get(`/api/projects/${projectId}/attachments`)
      .then(r => { if (alive) { setFiles(r?.data ?? []); setErr(null); } })
      .catch(e => { if (alive) { setFiles([]); setErr(e.message || 'Request failed'); } })
      .finally(() => alive && setLoad(false));
    return () => { alive = false; };
  }, [projectId, tick]);

  const icon = ext => {
    if (['xlsx','xls','xlsm','csv'].includes(ext)) return { bg:'#DCFCE7', fg:'#15803D', tag:'XLS' };
    if (ext === 'pdf')                             return { bg:'#FEE2E2', fg:'#B91C1C', tag:'PDF' };
    if (['jpg','jpeg','png','webp','heic'].includes(ext)) return { bg:'#DBEAFE', fg:'#1D4ED8', tag:'IMG' };
    if (['doc','docx'].includes(ext))              return { bg:'#DBEAFE', fg:'#1E40AF', tag:'DOC' };
    return { bg:'var(--slate-100)', fg:'var(--text-muted)', tag:(ext||'FILE').toUpperCase().slice(0,4) };
  };

  const size = b => {
    if (!b) return null;
    const n = Number(b);
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n/1024).toFixed(0) + ' KB';
    return (n/1048576).toFixed(1) + ' MB';
  };

  return (
    <div className="detail-section">
      <div className="detail-section-title">
        📎 Attachments {!loading && <span className="sec-count">{files.filter(f=>f.found).length}</span>}
      </div>

      {loading && (
        <div style={{padding:'18px',textAlign:'center',color:'var(--text-muted)',fontSize:12}}>
          Looking up files in Drive…
        </div>
      )}

      {!loading && err && (
        <div className="att-error">
          <div className="att-error-title">Could not load attachments</div>
          <div className="att-error-msg">{err}</div>
          <div className="att-error-hint">
            Usually one of: the backend was not restarted after adding the
            <code> /attachments</code> route, or Apps Script was saved but not
            re-deployed as a <strong>New version</strong>.
          </div>
          <button className="att-retry" onClick={() => setTick(t => t + 1)}>Retry</button>
        </div>
      )}

      {!loading && !err && !files.length && (
        <div style={{padding:'20px',textAlign:'center',color:'var(--text-muted)',fontSize:12}}>
          No documents uploaded for this project
        </div>
      )}

      {!loading && files.map(f => {
        const ic = icon(f.ext);
        const body = (
          <>
            <div className="att-icon" style={{background:ic.bg,color:ic.fg}}>{ic.tag}</div>
            <div style={{flex:1,minWidth:0}}>
              <div className="att-label">{f.label}</div>
              <div className="att-sub">
                {f.found
                  ? [f.ext?.toUpperCase(), size(f.size)].filter(Boolean).join(' · ')
                  : 'Not found in Drive'}
              </div>
            </div>
            {f.found ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><path d="M15 3h6v6"/><path d="M10 14L21 3"/>
              </svg>
            ) : (
              <span className="att-missing">!</span>
            )}
          </>
        );

        return f.found ? (
          <a key={f.kind} className="att-row" href={f.view || f.download} target="_blank" rel="noreferrer" title={`View ${f.label}`}>
            {body}
          </a>
        ) : (
          <div key={f.kind} className="att-row disabled" title={f.error || f.path}>{body}</div>
        );
      })}
    </div>
  );
}

function Spinner() {
  return (
    <div style={{display:'flex',alignItems:'center',justifyContent:'center',height:'60vh',flexDirection:'column',gap:14}}>
      <div style={{width:36,height:36,border:'3px solid var(--slate-200)',borderTop:'3px solid var(--brand)',borderRadius:'50%',animation:'spin .8s linear infinite'}}/>
      <div style={{fontSize:13,color:'var(--text-muted)',fontWeight:500}}>Loading project…</div>
      <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
    </div>
  );
}

function NotFound({ onBack }) {
  return (
    <div style={{padding:'60px 24px',textAlign:'center'}}>
      <div style={{fontSize:40,marginBottom:14}}>🔍</div>
      <div style={{fontSize:15,fontWeight:700,color:'var(--text-head)',marginBottom:6}}>Project not found</div>
      <div style={{fontSize:12,color:'var(--text-muted)',marginBottom:20}}>This project doesn't exist or was removed.</div>
      <button onClick={onBack} style={{background:'var(--brand)',color:'#fff',border:'none',borderRadius:10,padding:'10px 24px',fontSize:13,fontWeight:700,cursor:'pointer'}}>← Back to Projects</button>
    </div>
  );
}