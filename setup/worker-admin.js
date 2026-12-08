import {createRemoteJWKSet, jwtVerify} from 'jose';

const listPath = '/api/admin/enquiries';
const pageSize = 50;
let keySet;
let keySetIssuer;

const privateHeaders = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"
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

function render(enquiries) {
  const rows = enquiries.map(record => {
    const fields = [record.id, record.created_at, record.service, record.name,
      record.email, record.phone, record.status, record.follow_up_at];
    return '<tr>' + fields.map(field => '<td>' + escapeHtml(field ?? '—') + '</td>').join('') + '</tr>';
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
</style>
<main>
  <h1>Website Enquiries</h1>
  <p>Latest ${pageSize} enquiries. Dates and times are in UTC.</p>
  ${rows ? `<div class="table-scroll" role="region" aria-label="Recent enquiries" tabindex="0"><table>
    <thead><tr><th scope="col">Reference</th><th scope="col">Received</th><th scope="col">Service</th>
    <th scope="col">Name</th><th scope="col">Email</th><th scope="col">Phone</th>
    <th scope="col">Status</th><th scope="col">Follow-up</th></tr></thead><tbody>${rows}</tbody>
  </table></div>` : '<p>No website enquiries found.</p>'}
</main></html>`, {headers: {...privateHeaders, 'Content-Type': 'text/html; charset=utf-8'}});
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
  if (request.method !== 'GET') {
    return respond({error: 'Use GET'}, 405);
  }
  if (!env.ENQUIRY_DB) return respond({error: 'Enquiries are temporarily unavailable'}, 503);

  try {
    const {results} = await env.ENQUIRY_DB.prepare(`SELECT e.id, e.service, e.status, e.follow_up_at,
      e.created_at, c.name, c.email, c.phone FROM enquiries e
      JOIN customers c ON c.id = e.customer_id
      ORDER BY e.created_at DESC, e.id DESC LIMIT ?`).bind(pageSize).all();
    return url.pathname === listPath ? respond({enquiries: results}) : render(results);
  } catch {
    return respond({error: 'Enquiries are temporarily unavailable'}, 503);
  }
}
