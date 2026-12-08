import assert from 'node:assert/strict';
import {createHash, createHmac, randomUUID} from 'node:crypto';
import test from 'node:test';
import worker from '../worker.js';

test('website integrations validate requests and fail closed', async () => {
  const origin = 'https://mahalaxmiholidays.com';
  const env = {
    OPERATIONS_SCRIPT_URL: 'https://script.google.com/macros/s/fixture/exec',
    OPERATIONS_SHARED_SECRET: 'synthetic secret used only for local tests',
    TURNSTILE_SITE_KEY: 'fixture-key', TURNSTILE_SECRET: 'fixture-secret',
    FOREX_UPLOAD_ENABLED: 'true', PAYU_ENABLED: 'true', PAYU_MODE: 'test',
    PAYU_KEY: 'fixture-merchant', PAYU_SALT: 'fixture-salt',
    ASSETS: {fetch: () => new Response('static')},
  };
  const post = (route, body, incomingOrigin = origin, extras = {}, settings = env) => worker.fetch(
    new Request(origin + route, {method: 'POST', headers: {
      'Content-Type': 'application/json', Origin: incomingOrigin, ...extras
    }, body: typeof body === 'string' ? body : JSON.stringify(body)}), settings);
  const enquiryId = randomUUID();
  const reference = 'MLH-' + enquiryId.replaceAll('-', '').toUpperCase();
  const transaction = 'MLH0123456789ABCDEF0123';
  const providerReference = '987654321098765';
  const sha512 = value => createHash('sha512').update(value).digest('hex');
  const operations = [];
  let verifyMode = 'captured';
  let wrongAmount = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (url.startsWith('https://challenges.cloudflare.com/')) {
      const data = JSON.parse(options.body);
      return Response.json({success: data.response !== 'rejected',
        hostname: 'mahalaxmiholidays.com', action: data.response});
    }
    if (url === env.OPERATIONS_SCRIPT_URL) {
      const {timestamp, payload, signature} = JSON.parse(options.body);
      assert.equal(signature, createHmac('sha256', env.OPERATIONS_SHARED_SECRET)
        .update(timestamp + '.' + payload).digest('hex'));
      const data = JSON.parse(payload);
      operations.push(data);
      if (data.operation === 'enquiry') return Response.json({ok: true, reference, emailSent: false});
      if (data.operation === 'upload') return Response.json({ok: true, reference: 'FX-0123456789ABCDEF'});
      if (data.operation === 'payment-order') return Response.json({order: {
        transaction, amount: 15999, product: 'Invoice QA', name: 'QA',
        email: 'qa@example.com', phone: '9999999999'
      }});
      if (data.operation === 'payment-expected') return Response.json({ok: true, amount: 15999});
      if (data.operation === 'payment-verified') return Response.json({ok: true});
    }
    if (url === 'https://test.payu.in/merchant/postservice.php?form=2') {
      assert.equal(options.body.get('hash'), sha512(env.PAYU_KEY + '|verify_payment|' + transaction + '|' + env.PAYU_SALT));
      return Response.json({status: 1, transaction_details: {[transaction]: {
        txnid: transaction, status: 'success', unmappedstatus: verifyMode,
        amt: wrongAmount ? '199.99' : '159.99', transaction_amount: '159.99', mihpayid: providerReference
      }}});
    }
    throw new Error('Unexpected test dependency ' + url);
  };
  try {
    const config = await worker.fetch(new Request(origin + '/api/forms/config'), {});
    assert.deepEqual(await config.json(), {siteKey: null, upload: false});
    assert.equal((await worker.fetch(new Request(origin + '/admin'), env)).status, 404);
    assert.equal((await worker.fetch(new Request(origin + '/'), env)).status, 200);
    const contact = {id: enquiryId, service: 'contact', consent: true, token: 'enquiry', fields: {
      'Full name': 'QA Traveller', Email: 'qa@example.com', Phone: '9999999999',
      Subject: 'Synthetic enquiry', Message: 'Local verification'
    }};
    assert.equal((await post('/api/enquiries', contact, origin, {}, {})).status, 503);
    assert.equal((await post('/api/enquiries', contact, 'https://another.example')).status, 403);
    assert.equal((await post('/api/enquiries', {...contact, consent: false})).status, 400);
    assert.equal((await post('/api/enquiries', {...contact, token: 'forex_upload'})).status, 400);
    assert.equal((await post('/api/enquiries', {...contact, fields: {...contact.fields, Extra: 'No'}})).status, 400);
    assert.equal((await post('/api/enquiries', {...contact, fields: {...contact.fields, Message: 'x'.repeat(22000)}})).status, 413);
    const submitted = await post('/api/enquiries', contact);
    assert.equal(submitted.status, 200);
    assert.deepEqual(await submitted.json(), {reference, emailSent: false});
    // A verified-destination binding can deliver without access to Google data.
    const sentMessages = [];
    const directEmailEnv = {
      TURNSTILE_SITE_KEY: env.TURNSTILE_SITE_KEY, TURNSTILE_SECRET: env.TURNSTILE_SECRET,
      FOREX_UPLOAD_ENABLED: 'true',
      ENQUIRY_EMAIL: {send: message => sentMessages.push(message)}
    };
    const directConfig = await worker.fetch(new Request(origin + '/api/forms/config'), directEmailEnv);
    assert.deepEqual(await directConfig.json(), {siteKey: env.TURNSTILE_SITE_KEY, upload: false});
    assert.equal((await post('/api/enquiries', contact, 'https://another.example', {}, directEmailEnv)).status, 403);
    assert.equal((await post('/api/enquiries', {...contact, token: 'rejected'}, origin, {}, directEmailEnv)).status, 400);
    const badEmailContact = {...contact, fields: {...contact.fields, Email: 'other@example.com,qa@example.com'}};
    assert.equal((await post('/api/enquiries', badEmailContact, origin, {}, directEmailEnv)).status, 400);
    assert.equal(sentMessages.length, 0);
    const direct = await post('/api/enquiries', contact, origin, {}, directEmailEnv);
    assert.equal(direct.status, 200);
    assert.deepEqual(await direct.json(), {reference, emailSent: true});
    assert.equal(sentMessages.length, 1);
    const [message] = sentMessages;
    assert.equal(message.to, 'mahalaxmiholidayssurat@gmail.com');
    assert.equal(message.from, 'website@enquiries.mahalaxmiholidays.com');
    assert.equal(message.replyTo, contact.fields.Email);
    assert.match(message.text, /Subject: Synthetic enquiry\nMessage: Local verification/);
    const unavailableEmailEnv = {...directEmailEnv, ENQUIRY_EMAIL: {send() { throw new Error('Unavailable'); }}};
    assert.equal((await post('/api/enquiries', contact, origin, {}, unavailableEmailEnv)).status, 503);

    const uploadHeaders = {'Content-Type': 'application/pdf',
      'X-Upload-Invitation': 'a'.repeat(64), 'X-Turnstile-Token': 'forex_upload'};
    assert.equal((await post('/api/forex/upload', 'ordinary text', origin, uploadHeaders)).status, 415);
    assert.equal((await post('/api/forex/upload', '%PDF-' + 'x'.repeat(3 * 1024 * 1024), origin, uploadHeaders)).status, 413);
    assert.equal((await post('/api/forex/upload', '%PDF-1.4 synthetic', origin, uploadHeaders)).status, 200);

    assert.equal((await post('/api/payu/start', {invoice: 'invalid'})).status, 400);
    const result = await (await post('/api/payu/start', {invoice: 'b'.repeat(64)})).json();
    assert.equal(result.checkout, 'https://test.payu.in/_payment');
    assert.equal(result.fields.amount, '159.99');
    assert.equal(result.fields.hash, sha512([env.PAYU_KEY, transaction, '159.99', 'Invoice QA',
      'QA', 'qa@example.com', ...Array(10).fill(''), env.PAYU_SALT].join('|')));
    assert.equal(JSON.stringify(result).includes(env.PAYU_SALT), false);
    const callback = new URLSearchParams({...result.fields, status: 'success', mihpayid: providerReference,
      hash: sha512([env.PAYU_SALT, 'success', ...Array(10).fill(''), 'qa@example.com', 'QA',
        'Invoice QA', '159.99', transaction, env.PAYU_KEY].join('|'))});
    const form = {'Content-Type': 'application/x-www-form-urlencoded'};
    assert.equal((await post('/api/payu/webhook', callback.toString().replace('159.99', '1.00'), origin, form)).status, 400);
    verifyMode = 'pending';
    assert.equal((await post('/api/payu/webhook', callback.toString(), origin, form)).status, 503);
    verifyMode = 'captured';
    wrongAmount = true;
    assert.equal((await post('/api/payu/webhook', callback.toString(), origin, form)).status, 400);
    wrongAmount = false;
    const verified = await post('/api/payu/return', callback.toString(), origin, form);
    assert.equal(verified.status, 303);
    assert.equal(verified.headers.get('Location'), '/pay-online.html?status=verified');
    assert.deepEqual(operations.filter(op => op.operation === 'payment-verified'), [
      {operation: 'payment-verified', mode: 'test', transaction, amount: 15999, providerReference}
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
