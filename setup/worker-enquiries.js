import {claimWebsiteEnquiry, finishWebsiteNotification} from './worker-enquiry-crm.js';

const services = new Set([
  'contact', 'visa', 'airport', 'insurance', 'activities', 'hotel', 'flight', 'bus',
  'train', 'esim', 'holiday', 'rental', 'training', 'corporate', 'b2b', 'group',
  'group-tour', 'honeymoon', 'referral', 'forex', 'quotation'
]);
const encoder = new TextEncoder();

export function json(status, data) {
  return Response.json(data, {status, headers: {
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow'
  }});
}

export function sameSite(request) {
  return request.headers.get('Origin') === new URL(request.url).origin;
}

export async function readBytes(request, max) {
  if (Number(request.headers.get('Content-Length')) > max) throw new RangeError();
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const result = new Uint8Array(max);
  let length = 0;
  while (true) {
    const {done, value} = await reader.read();
    if (done) return result.subarray(0, length);
    if (length + value.length > max) {
      await reader.cancel();
      throw new RangeError();
    }
    result.set(value, length);
    length += value.length;
  }
}

export async function readJson(request, max = 20_000) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || '')) {
    return null;
  }
  return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(await readBytes(request, max)));
}

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret),
    {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message))),
    byte => byte.toString(16).padStart(2, '0')).join('');
}

export function bridgeReady(env) {
  return /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(env.OPERATIONS_SCRIPT_URL || '')
    && (env.OPERATIONS_SHARED_SECRET || '').length >= 32;
}

function useCloudflareEmail(env) {
  return env.ENQUIRY_DELIVERY === 'cloudflare' || !bridgeReady(env);
}

export function enquiryDeliveryReady(env) {
  return useCloudflareEmail(env)
    ? typeof env.ENQUIRY_EMAIL?.send === 'function'
    : bridgeReady(env);
}

export class OperationsUnavailable extends Error {
  constructor(stage) {
    super('Operations service is temporarily unavailable');
    this.stage = stage;
  }
}

export async function callOperations(env, data) {
  // Keep the signed text ASCII in transit. JSON still restores Unicode names
  // and addresses when Apps Script parses the inner payload.
  const payload = JSON.stringify(data).replace(/[^\u0000-\u007f]/g,
    character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await hmac(env.OPERATIONS_SHARED_SECRET, timestamp + '.' + payload);
  let response;
  try {
    response = await fetch(env.OPERATIONS_SCRIPT_URL, {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({timestamp, payload, signature}), redirect: 'manual',
      signal: AbortSignal.timeout(22_000)
    });
  } catch (_) {
    throw new OperationsUnavailable('request');
  }
  let current = env.OPERATIONS_SCRIPT_URL;
  for (let hop = 0; hop < 3 && [301, 302, 303, 307, 308].includes(response.status); hop++) {
    // Apps Script ContentService returns its response at a short-lived Google URL.
    // Fetch it separately without forwarding the signed request or customer data.
    const location = response.headers.get('Location');
    if (!location) throw new OperationsUnavailable('missing-location');
    const redirect = new URL(location, current);
    if (redirect.origin !== 'https://script.googleusercontent.com'
        || redirect.username || redirect.password || !redirect.pathname.startsWith('/macros/')) {
      throw new OperationsUnavailable('redirect-destination');
    }
    current = redirect.href;
    try {
      response = await fetch(current, {method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(14_000)});
    } catch (_) {
      throw new OperationsUnavailable('receipt-request');
    }
  }
  if (!response.ok) throw new OperationsUnavailable('receipt-http-' + response.status);
  try {
    return await response.json();
  } catch (_) {
    throw new OperationsUnavailable('receipt-format');
  }
}

export async function checkCaptcha(request, env, token, action) {
  if (typeof token !== 'string' || token.length < 1 || token.length > 2048) return false;
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({secret: env.TURNSTILE_SECRET, response: token}),
    signal: AbortSignal.timeout(7000)
  });
  if (!response.ok) throw new Error('Verification unavailable');
  const result = await response.json();
  return result.success === true && result.action === action
    && result.hostname === new URL(request.url).hostname;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export async function submitEnquiry(request, env) {
  if (!enquiryDeliveryReady(env) || !env.TURNSTILE_SECRET || !env.TURNSTILE_SITE_KEY) {
    return json(503, {error: 'Online enquiries are temporarily unavailable.'});
  }
  const data = await readJson(request);
  if (!data || !services.has(data.service) || data.consent !== true || !uuid.test(data.id || '')
      || !data.fields || Object.getPrototypeOf(data.fields) !== Object.prototype) {
    return json(400, {error: 'Check your enquiry and consent before sending.'});
  }
  const entries = Object.entries(data.fields);
  if (entries.length > 70 || entries.some(([key, value]) =>
    !key.trim() || key.length > 80 || typeof value !== 'string' || value.length > 1500)) {
    return json(400, {error: 'One or more enquiry fields are too long.'});
  }
  const fields = Object.fromEntries(entries.map(([key, value]) => [key, value.trim()]));
  const name = fields['Full name'];
  const email = fields.Email;
  const phone = fields.Phone;
  if (!name || name.length > 100 || !email || email.length > 254
      || !/^[\w.!#$%&'*+/=?^`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email) || !phone
      || !/^\+?[0-9 ().-]{7,24}$/.test(phone) || phone.replace(/\D/g, '').length < 7) {
    return json(400, {error: 'Enter a valid name, email and phone number.'});
  }
  if (fields.Program === 'Earn With Us') {
    if (!['Washim', 'Yavatmal', 'Amravati', 'Other'].includes(fields.District || '')) {
      return json(400, {error: 'Choose a district.'});
    }
    if (data.service === 'b2b' && (fields['Application type'] !== 'Partner registration' || !fields['Business name'] || !fields['Partner category'] || !fields['Promotion channel'] || fields['Terms acknowledged'] !== 'Yes')) {
      return json(400, {error: 'Complete partner registration and acknowledge the terms.'});
    }
    if (data.service === 'referral' && (!/^MLH-[0-9A-F]{32}$/.test(fields['Referral code'] || '') || !/^(?:[1-9]|[1-4]\d|50)$/.test(fields.Travellers || '') || !fields.Tour)) {
      return json(400, {error: 'Check referral code, tour and traveller count.'});
    }
    if (!['b2b', 'referral'].includes(data.service)) return json(400, {error: 'Invalid referral program service.'});
  }
  if (data.service === 'contact' && (!fields.Subject || !fields.Message ||
      entries.some(([key]) => !['Full name', 'Email', 'Phone', 'Subject', 'Message'].includes(key)))) {
    return json(400, {error: 'Enter a subject and message.'});
  }
  if (data.service === 'group-tour' && (!fields.Tour ||
      !/^(\d{4}-\d{2}-\d{2}|Request available dates)$/.test(fields.Departure || '') ||
      !/^(?:[1-9]|[12]\d|30)$/.test(fields.Adults || '') ||
      !/^(?:\d|1\d|20)$/.test(fields.Children || ''))) {
    return json(400, {error: 'Check your group tour, departure and traveller counts.'});
  }
  if (!await checkCaptcha(request, env, data.token, 'enquiry')) {
    return json(400, {error: 'Complete the security check again.'});
  }
  if (fields.Program === 'Earn With Us' && data.service === 'referral' && useCloudflareEmail(env) && env.ENQUIRY_DB) {
    const partner = await env.ENQUIRY_DB.prepare('SELECT details FROM enquiries WHERE id = ? AND service = ?')
      .bind(fields['Referral code'], 'b2b').first();
    let registration;
    try { registration = partner && JSON.parse(partner.details); } catch (_) { registration = null; }
    if (!registration || registration.Program !== 'Earn With Us' || registration['Application type'] !== 'Partner registration') {
      return json(400, {error: 'Referral code was not found. Check it with your partner.'});
    }
  }
  if (useCloudflareEmail(env)) {
    const reference = 'MLH-' + data.id.replaceAll('-', '').toUpperCase();
    const db = env.ENQUIRY_DB;
    let attempt;
    if (db) {
      const stored = await claimWebsiteEnquiry(db, reference, data.service, fields);
      if (stored.conflict) return json(409, {error: 'This reference is already in use. Reload the page and try again.'});
      if (stored.sent) return json(200, {reference, emailSent: true});
      if (!stored.attempt) return json(503, {error: 'Your enquiry is being processed. Please try again shortly.'});
      attempt = stored.attempt;
    }
    let emailSent = false;
    try {
      await env.ENQUIRY_EMAIL.send({
        from: 'website@enquiries.mahalaxmiholidays.com',
        to: 'mahalaxmiholidayssurat@gmail.com',
        replyTo: email,
        subject: 'Website enquiry (' + data.service + ') ' + reference,
        text: [
          'Reference: ' + reference,
          'Service: ' + data.service,
          '',
          ...Object.entries(fields).filter(([, value]) => value).map(([label, value]) =>
            label.replace(/[\r\n]/g, ' ') + ': ' + value)
        ].join('\n')
      });
      emailSent = true;
    } finally {
      if (db) {
        try {
          await finishWebsiteNotification(db, reference, attempt, emailSent);
        } catch (_) {
          // The enquiry is durable and the notification lease permits a later retry.
        }
      }
      if (!emailSent) throw new OperationsUnavailable('email-send');
    }
    return json(200, {reference, emailSent: true});
  }
  const result = await callOperations(env, {operation: 'enquiry', id: data.id,
    service: data.service, fields});
  if (!result.ok || !/^MLH-[0-9A-F]{32}$/.test(result.reference || '')) {
    return json(503, {error: 'Your enquiry could not be confirmed. Please retry.'});
  }
  return json(200, {reference: result.reference, emailSent: result.emailSent === true});
}

export async function uploadDocument(request, env) {
  if (env.FOREX_UPLOAD_ENABLED !== 'true' || !bridgeReady(env) || !env.TURNSTILE_SECRET) {
    return json(503, {error: 'Secure upload is temporarily unavailable.'});
  }
  const invite = request.headers.get('X-Upload-Invitation') || '';
  const token = request.headers.get('X-Turnstile-Token');
  if (!/^[0-9a-f]{64}$/.test(invite)) return json(400, {error: 'Open a valid upload invitation.'});
  const mime = request.headers.get('Content-Type');
  if (!['application/pdf', 'image/jpeg', 'image/png'].includes(mime)) {
    return json(415, {error: 'Use a PDF, JPEG or PNG file.'});
  }
  const bytes = await readBytes(request, 3 * 1024 * 1024);
  const signatures = {'application/pdf': [37, 80, 68, 70, 45],
    'image/jpeg': [255, 216, 255], 'image/png': [137, 80, 78, 71, 13, 10, 26, 10]};
  if (!signatures[mime].every((byte, index) => bytes[index] === byte)) {
    return json(415, {error: 'The file does not match its selected format.'});
  }
  if (!await checkCaptcha(request, env, token, 'forex_upload')) {
    return json(400, {error: 'Complete the security check again.'});
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  const result = await callOperations(env, {operation: 'upload', invite, mime, data: btoa(binary)});
  if (result.invalid) return json(403, {error: 'This invitation is expired, invalid or already used.'});
  if (!result.ok || !/^FX-[0-9A-F]{16}$/.test(result.reference || '')) {
    return json(503, {error: 'Upload could not be confirmed. Retry the same file or contact us.'});
  }
  return json(200, {reference: result.reference});
}
