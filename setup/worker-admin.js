import {createRemoteJWKSet, jwtVerify} from 'jose';
import {readBytes, readJson, sameSite} from './worker-enquiries.js';

const listPath = '/api/admin/enquiries';
const pageSize = 50;
const enquiryStatuses = {
  new: 'New',
  contacted: 'Contacted',
  quoted: 'Quoted',
  won: 'Won',
  lost: 'Lost'
};
let keySet;
let keySetIssuer;

const privateHeaders = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
};

function respond(data, status = 200) {
  return Response.json(data, {status, headers: privateHeaders});
}

async function verifyOwner(assertion, issuer, audience, email) {
  if (!assertion || assertion.length > 16_384) return false;
  if (keySetIssuer !== issuer) {
    keySet = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer), {
      timeoutDuration: 4000
    });
    keySetIssuer = issuer;
  }

  try {
    const {payload} = await jwtVerify(assertion, keySet, {
      issuer, audience, algorithms: ['RS256'], requiredClaims: ['exp', 'sub', 'email']
    });
    return typeof payload.sub === 'string' && payload.sub.length > 0
      && typeof payload.email === 'string' && payload.email.toLowerCase() === email;
  } catch {
    return false;
  }
}

function escapeHtml(value) {
  const entities = {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'};
  return String(value ?? '').replace(/[&<>"']/g, char => entities[char]);
}

function render(enquiries, searchParams) {
  const notice = searchParams.get('update') === 'saved' ? '<p role="status">Enquiry updated.</p>'
    : searchParams.get('update') === 'stale' ? '<p role="alert">This enquiry changed or is unavailable. Check the current values before trying again.</p>'
    : '';
  const rows = enquiries.map(record => {
    const fields = [record.id, record.created_at, record.service, record.name, record.email, record.phone];
    const cells = fields.map(field => '<td>' + escapeHtml(field ?? '—') + '</td>').join('');
    const statusOptions = Object.entries(enquiryStatuses).map(([key, label]) =>
      `<option value="${key}"${key === record.status ? ' selected' : ''}>${label}</option>`).join('');
    return `<tr>${cells}<td><form action="/admin" method="post" aria-label="Update enquiry ${escapeHtml(record.id)}">
      <input type="hidden" name="id" value="${escapeHtml(record.id)}">
      <input type="hidden" name="expectedStatus" value="${escapeHtml(record.status)}">
      <input type="hidden" name="expectedFollowUp" value="${escapeHtml(JSON.stringify(record.follow_up_at))}">
      <label>Status <select name="status">${statusOptions}</select></label>
      <label>Follow-up date <input type="date" name="followUpDate" value="${escapeHtml(datePart(record.follow_up_at) ?? '')}"></label>
      <button type="submit">Save</button>
    </form></td></tr>`;
  }).join('');

  return new Response(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Website Enquiries | Maha Laxmi Holidays</title>
<style>
  body { margin: 2rem auto; padding: 0 1rem; max-width: 76rem; font: 1rem/1.5 system-ui, sans-serif; color: #12344f; }
  .table-scroll { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; }
  th, td { padding: .6rem; text-align: left; vertical-align: top; border-bottom: 1px solid #d5dde3; }
  th { background: #eef4f6; }
  form { display: grid; gap: .45rem; min-width: 10rem; }
  label { display: grid; gap: .2rem; }
  select, input, button { font: inherit; }
  button { justify-self: start; cursor: pointer; }
</style>
<main>
  <h1>Website Enquiries</h1>
  <p>Latest ${pageSize} enquiries. Received times are in UTC. Follow-up dates use the India calendar.</p>
  ${notice}
  ${rows ? `<div class="table-scroll" role="region" aria-label="Recent enquiries" tabindex="0"><table>
    <thead><tr><th scope="col">Reference</th><th scope="col">Received</th><th scope="col">Service</th>
    <th scope="col">Name</th><th scope="col">Email</th><th scope="col">Phone</th><th scope="col">Status and follow-up</th></tr></thead><tbody>${rows}</tbody>
  </table></div>` : '<p>No website enquiries found.</p>'}
</main></html>`, {headers: {...privateHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'same-origin'}});
}

function datePart(value) {
  const date = typeof value === 'string' ? value.slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(date + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

async function readUpdate(request, isApi) {
  if (isApi) return readJson(request, 4096);
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get('Content-Type') || '')) {
    return null;
  }
  const form = new URLSearchParams(new TextDecoder('utf-8', {fatal: true}).decode(await readBytes(request, 4096)));
  return {
    id: form.get('id'),
    status: form.get('status'),
    expectedStatus: form.get('expectedStatus'),
    expectedFollowUp: JSON.parse(form.get('expectedFollowUp') ?? 'null'),
    followUpDate: form.get('followUpDate') || null
  };
}

function validUpdate(update) {
  return update && typeof update.id === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(update.id)
    && typeof update.status === 'string' && Object.hasOwn(enquiryStatuses, update.status)
    && typeof update.expectedStatus === 'string' && Object.hasOwn(enquiryStatuses, update.expectedStatus)
    && (update.expectedFollowUp === null
      || (typeof update.expectedFollowUp === 'string' && update.expectedFollowUp.length <= 64))
    && (update.followUpDate === null
      || (typeof update.followUpDate === 'string' && datePart(update.followUpDate) === update.followUpDate));
}

async function updateEnquiry(request, db, isApi) {
  if (!sameSite(request)) return respond({error: 'Invalid origin'}, 403);
  let update;
  try {
    update = await readUpdate(request, isApi);
  } catch (error) {
    if (error instanceof RangeError) return respond({error: 'Update is too large'}, 413);
    return respond({error: 'Invalid update'}, 400);
  }
  if (!validUpdate(update)) return respond({error: 'Invalid enquiry, status or follow-up date'}, 400);

  const {id, status, expectedStatus, expectedFollowUp, followUpDate} = update;
  const followUp = followUpDate !== null && followUpDate === datePart(expectedFollowUp)
    ? expectedFollowUp : followUpDate;
  const record = await db.prepare(`UPDATE enquiries SET status = ?, follow_up_at = ?
    WHERE id = ? AND status = ? AND follow_up_at IS ?
    RETURNING id, status, follow_up_at`).bind(status, followUp, id, expectedStatus, expectedFollowUp).first();

  if (!isApi) {
    return new Response(null, {status: 303, headers: {
      ...privateHeaders, Location: record ? '/admin?update=saved' : '/admin?update=stale'
    }});
  }
  return record ? respond({enquiry: record}) : respond({error: 'Enquiry changed or is unavailable. Reload and try again.'}, 409);
}

export async function handleAdmin(request, env) {
  const url = new URL(request.url);
  const issuer = env.CRM_ACCESS_ISSUER || '';
  const audience = env.CRM_ACCESS_AUD || '';
  const ownerEmail = (env.CRM_ADMIN_EMAIL || '').trim().toLowerCase();
  if (env.CRM_ADMIN_ENABLED !== 'true' || url.origin !== env.CRM_ADMIN_ORIGIN
      || !/^https:\/\/[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/.test(issuer)
      || !/^[a-f0-9]{64}$/i.test(audience) || !ownerEmail) {
    return respond({error: 'Not available'}, 404);
  }
  if (url.pathname !== '/admin' && url.pathname !== '/admin/' && url.pathname !== listPath) {
    return respond({error: 'Not available'}, 404);
  }

  const assertion = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!await verifyOwner(assertion, issuer, audience, ownerEmail)) {
    return respond({error: 'Access denied'}, 403);
  }
  const isApi = url.pathname === listPath;
  const updateMethod = isApi ? 'PATCH' : 'POST';
  if (request.method !== 'GET' && request.method !== updateMethod) {
    return respond({error: `Use GET or ${updateMethod}`}, 405);
  }
  if (!env.ENQUIRY_DB) return respond({error: 'Enquiries are temporarily unavailable'}, 503);

  try {
    if (request.method === updateMethod) return await updateEnquiry(request, env.ENQUIRY_DB, isApi);
    const {results} = await env.ENQUIRY_DB.prepare(`SELECT e.id, e.service, e.status, e.follow_up_at,
      e.created_at, c.name, c.email, c.phone FROM enquiries e
      JOIN customers c ON c.id = e.customer_id
      ORDER BY e.created_at DESC, e.id DESC LIMIT ?`).bind(pageSize).all();
    return isApi ? respond({enquiries: results}) : render(results, url.searchParams);
  } catch {
    return respond({error: 'Enquiries are temporarily unavailable'}, 503);
  }
}
