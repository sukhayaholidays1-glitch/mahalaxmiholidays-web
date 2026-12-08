import assert from 'node:assert/strict';
import test from 'node:test';
import {callOperations} from '../setup/worker-enquiries.js';

test('Apps Script redirects receive only an unsigned GET for the receipt', async () => {
  const env = {OPERATIONS_SCRIPT_URL: 'https://script.google.com/macros/s/test/exec',
    OPERATIONS_SHARED_SECRET: 'local-test-signing-key'};
  const originalFetch = globalThis.fetch;
  let requests;
  try {
    requests = [];
    globalThis.fetch = async (url, options) => {
      requests.push([url, options]);
      if (requests.length === 1) {
        return new Response(null, {status: 302, headers: {
          Location: 'https://script.googleusercontent.com/macros/echo?test=short-lived'
        }});
      }
      if (requests.length === 2) {
        return new Response(null, {status: 303, headers: {Location: '/macros/result'}});
      }
      return Response.json({ok: true});
    };
    const enquiry = {operation: 'enquiry', name: 'आकाश — traveller 🧳'};
    assert.deepEqual(await callOperations(env, enquiry), {ok: true});
    const signedPayload = JSON.parse(requests[0][1].body).payload;
    assert.match(signedPayload, /^[\x00-\x7f]+$/);
    assert.deepEqual(JSON.parse(signedPayload), enquiry);
    assert.equal(requests[0][1].method, 'POST');
    for (const [url, options] of requests.slice(1)) {
      assert.equal(new URL(url).origin, 'https://script.googleusercontent.com');
      assert.equal(options.method, 'GET');
      assert.equal(options.body, undefined);
    }

    globalThis.fetch = async () => new Response(null, {status: 302,
      headers: {Location: 'https://other.example/macros/echo'}});
    await assert.rejects(() => callOperations(env, {}), {stage: 'redirect-destination'});
  } finally {
    globalThis.fetch = originalFetch;
  }
});
