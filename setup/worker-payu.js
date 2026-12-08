import {bridgeReady, callOperations, json, readBytes, readJson} from './worker-enquiries.js';

const secretReady = env => env.PAYU_ENABLED === 'true' && bridgeReady(env)
  && Boolean(env.PAYU_KEY && env.PAYU_SALT) && ['test', 'live'].includes(env.PAYU_MODE);
const encoder = new TextEncoder();
const transactionPattern = /^MLH[A-F0-9]{20}$/;

async function digest(value) {
  const hash = await crypto.subtle.digest('SHA-512', encoder.encode(value));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

function matches(left, right) {
  if (!/^[a-f0-9]{128}$/i.test(right || '')) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left.charCodeAt(i) ^ right.toLowerCase().charCodeAt(i);
  return difference === 0;
}

function paise(value) {
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(String(value))) return NaN;
  const [rupees, cents = ''] = String(value).split('.');
  return Number(rupees) * 100 + Number(cents.padEnd(2, '0'));
}

export async function startPayment(request, env) {
  if (!secretReady(env)) return json(503, {error: 'Invoice checkout is temporarily unavailable.'});
  const body = await readJson(request, 1000);
  if (!/^[a-f0-9]{64}$/.test(body?.invoice || '')) return json(400, {error: 'Open a valid invoice payment link.'});
  const {order} = await callOperations(env, {operation: 'payment-order', mode: env.PAYU_MODE, token: body.invoice});
  if (!order || !transactionPattern.test(order.transaction) || !Number.isSafeInteger(order.amount)
      || order.amount <= 0 || order.amount >= 1e12
      || ![order.product, order.name, order.email, order.phone].every(value =>
        typeof value === 'string' && value.length > 0 && value.length <= 254 && !/[|\r\n]/.test(value))) {
    return json(404, {error: 'This invoice link is unavailable or has already been paid.'});
  }
  const url = new URL(request.url);
  const origin = url.origin;
  const fields = {key: env.PAYU_KEY, txnid: order.transaction, amount: (order.amount / 100).toFixed(2),
    productinfo: order.product, firstname: order.name, email: order.email, phone: order.phone,
    surl: origin + '/api/payu/return', furl: origin + '/api/payu/return'};
  fields.hash = await digest([fields.key, fields.txnid, fields.amount, fields.productinfo,
    fields.firstname, fields.email, ...Array(10).fill(''), env.PAYU_SALT].join('|'));
  return json(200, {checkout: env.PAYU_MODE === 'test'
    ? 'https://test.payu.in/_payment' : 'https://secure.payu.in/_payment',
  test: env.PAYU_MODE === 'test', fields});
}

export async function receivePayment(request, env, webhook) {
  if (!secretReady(env)) return json(503, {error: 'Payment verification is temporarily unavailable.'});
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get('Content-Type') || '')) {
    return json(415, {error: 'Invalid callback format'});
  }
  const params = new URLSearchParams(new TextDecoder().decode(await readBytes(request, 24_000)));
  const data = Object.fromEntries(params);
  if ([...params].length !== Object.keys(data).length || data.key !== env.PAYU_KEY
      || !transactionPattern.test(data.txnid || '') || !data.status) {
    return json(400, {error: 'Invalid callback'});
  }
  const additional = data.additionalCharges ?? data.additional_charges;
  if (data.splitInfo || (data.additionalCharges && data.additional_charges)) {
    return json(400, {error: 'Unsupported callback'});
  }
  const source = [env.PAYU_SALT, data.status, ...Array(5).fill(''),
    data.udf5, data.udf4, data.udf3, data.udf2, data.udf1, data.email, data.firstname,
    data.productinfo, data.amount, data.txnid, data.key];
  if (additional) source.unshift(additional);
  if (!matches(await digest(source.join('|')), data.hash)) return json(400, {error: 'Invalid callback'});
  const returnPage = state => new Response(null, {status: 303, headers: {
    Location: '/pay-online.html?status=' + state, 'Cache-Control': 'no-store'
  }});
  if (data.status !== 'success') return webhook ? json(200, {verified: false}) : returnPage('pending');

  const lookup = await callOperations(env, {operation: 'payment-expected', mode: env.PAYU_MODE, transaction: data.txnid});
  if (!lookup.ok || !Number.isSafeInteger(lookup.amount) || lookup.amount !== paise(data.amount)) {
    return json(400, {error: 'Payment details did not match'});
  }
  const command = 'verify_payment';
  const hash = await digest([env.PAYU_KEY, command, data.txnid, env.PAYU_SALT].join('|'));
  const hostname = env.PAYU_MODE === 'test' ? 'test.payu.in' : 'info.payu.in';
  let response;
  try {
    response = await fetch('https://' + hostname + '/merchant/postservice.php?form=2', {
      method: 'POST', body: new URLSearchParams({key: env.PAYU_KEY, command, var1: data.txnid, hash}),
      redirect: 'error', signal: AbortSignal.timeout(12_000)
    });
  } catch (_) {
    return webhook ? json(503, {error: 'Retry verification'}) : returnPage('pending');
  }
  if (!response.ok) return webhook ? json(503, {error: 'Retry verification'}) : returnPage('pending');
  const verified = await response.json();
  const details = verified.transaction_details?.[data.txnid];
  if (Number(verified.status) !== 1 || details?.status !== 'success'
      || details.unmappedstatus !== 'captured') {
    return webhook ? json(503, {error: 'Verification pending'}) : returnPage('pending');
  }
  if (paise(details.amt) !== lookup.amount || paise(details.transaction_amount) !== lookup.amount
      || details.txnid !== data.txnid
      || !/^\d{1,40}$/.test(String(details.mihpayid)) || String(details.mihpayid) !== data.mihpayid) {
    return json(400, {error: 'Payment details did not match'});
  }
  const result = await callOperations(env, {operation: 'payment-verified', mode: env.PAYU_MODE, transaction: data.txnid,
    amount: lookup.amount, providerReference: String(details.mihpayid)});
  if (!result.ok) return webhook ? json(503, {error: 'Retry verification'}) : returnPage('pending');
  return webhook ? json(200, {verified: true}) : returnPage('verified');
}
