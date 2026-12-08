import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {exportJWK, generateKeyPair, SignJWT} from 'jose';
import worker from '../worker.js';

test('only the approved Access identity can read or update private enquiries', async t => {
  const origin = 'https://staging.example.com';
  const issuer = 'https://fixture-team.cloudflareaccess.com';
  const audience = 'a'.repeat(64);
  const owner = 'owner@example.com';
  const {publicKey, privateKey} = await generateKeyPair('RS256');
  const jwk = {...await exportJWK(publicKey), kid: 'fixture', alg: 'RS256', use: 'sig'};
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(String(url), issuer + '/cdn-cgi/access/certs');
    return Response.json({keys: [jwk]});
  });
  const token = (email = owner, aud = audience, expires = '2m', team = issuer, key = privateKey, notBefore) => {
    const jwt = new SignJWT({email}).setProtectedHeader({alg: 'RS256', kid: 'fixture'})
      .setIssuer(team).setAudience(aud).setSubject('fixture-identity').setExpirationTime(expires);
    if (notBefore) jwt.setNotBefore(notBefore);
    return jwt.sign(key);
  };
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec(readFileSync(new URL('../crm-schema.sql', import.meta.url), 'utf8'));
  sql.prepare('INSERT INTO customers (id, name, email, phone) VALUES (?, ?, ?, ?)')
    .run('customer', '<script>fixture()</script>', 'customer@example.com', '5550100');
  sql.prepare('INSERT INTO enquiries (id, customer_id, service, details) VALUES (?, ?, ?, ?)')
    .run('sample-reference', 'customer', 'contact', 'private unselected details');
  let reads = 0;
  const env = {
    CRM_ADMIN_ENABLED: 'true', CRM_ADMIN_ORIGIN: origin, CRM_ACCESS_ISSUER: issuer,
    CRM_ACCESS_AUD: audience, CRM_ADMIN_EMAIL: owner,
    ENQUIRY_DB: {prepare(query) {
      reads++;
      return {bind(...params) {
        return {
          all: () => ({results: sql.prepare(query).all(...params)}),
          first: () => sql.prepare(query).get(...params)
        };
      }};
    }}
  };
  const request = (path, jwt, overrides = {}, host = origin, method = 'GET', {headers = {}, body} = {}) => worker.fetch(
    new Request(host + path, {method, body, headers: {
      'Cf-Access-Authenticated-User-Email': owner,
      ...(jwt && {'Cf-Access-Jwt-Assertion': jwt}),
      ...headers
    }}), {...env, ...overrides}
  );

  const valid = await token();
  const otherSigner = await generateKeyPair('RS256');
  const denied = [null, await token('other@example.com'), await token(owner, 'b'.repeat(64)),
    await token(owner, audience, Math.floor(Date.now() / 1000) - 5),
    await token(owner, audience, '2m', 'https://other-team.cloudflareaccess.com'),
    await token(owner, audience, '2m', issuer, otherSigner.privateKey),
    await token(owner, audience, '2m', issuer, privateKey, '30s')];
  for (const path of ['/admin', '/api/admin/enquiries']) {
    for (const jwt of denied) {
      const response = await request(path, jwt);
      assert.equal(response.status, 403);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
    }
    assert.equal((await request(path, valid, {CRM_ADMIN_ENABLED: undefined})).status, 404);
    assert.equal((await request(path, valid, {CRM_ACCESS_AUD: undefined})).status, 404);
    assert.equal((await request(path, valid, {}, 'https://another.example.com')).status, 404);
    assert.equal((await request(path, valid, {}, origin, 'PUT')).status, 405);
  }
  assert.equal(reads, 0);

  const page = await request('/admin', valid);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cache-control'), 'private, no-store');
  const markup = await page.text();
  assert.match(markup, /sample-reference/);
  assert.match(markup, /&lt;script&gt;fixture\(\)&lt;\/script&gt;/);
  assert.doesNotMatch(markup, /<script>|private unselected details/);
  const api = await request('/api/admin/enquiries', valid);
  assert.equal(api.status, 200);
  const {enquiries} = await api.json();
  assert.equal(enquiries[0].id, 'sample-reference');
  assert.equal(enquiries[0].status, 'new');
  assert.equal('details' in enquiries[0], false);

  assert.match(markup, /action="\/admin" method="post"/);
  assert.equal(page.headers.get('referrer-policy'), 'same-origin');
  assert.equal(reads, 2);

  const apiPath = '/api/admin/enquiries';
  const original = {
    id: 'sample-reference', expectedStatus: 'new', expectedFollowUp: null,
    status: 'contacted', followUpDate: '2026-12-15'
  };
  const patch = (data, jwt = valid, requestOrigin = origin) => request(apiPath, jwt, {}, origin, 'PATCH', {
    headers: {'Content-Type': 'application/json', Origin: requestOrigin}, body: JSON.stringify(data)
  });
  assert.equal((await patch(original, await token('other@example.com'))).status, 403);
  assert.equal((await patch(original, valid, 'https://another.example.com')).status, 403);
  assert.equal((await patch({...original, status: 'deleted'})).status, 400);
  assert.equal((await patch({...original, followUpDate: '2026-02-30'})).status, 400);
  assert.equal((await patch({...original, id: 'x'.repeat(4100)})).status, 413);
  assert.equal(reads, 2);

  const update = await patch(original);
  assert.equal(update.status, 200);
  assert.equal(update.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual((await update.json()).enquiry, {
    id: 'sample-reference', status: 'contacted', follow_up_at: '2026-12-15'
  });
  assert.equal((await patch({...original, status: 'lost'})).status, 409);

  const following = {
    ...original, expectedStatus: 'contacted', expectedFollowUp: '2026-12-15',
    status: 'quoted', followUpDate: ''
  };
  const formSubmit = (data, jwt = valid) => request('/admin', jwt, {}, origin, 'POST', {
    headers: {Origin: origin}, body: new URLSearchParams({
      ...data, expectedFollowUp: JSON.stringify(data.expectedFollowUp)
    })
  });
  assert.equal((await formSubmit(following, await token('other@example.com'))).status, 403);
  const saved = await formSubmit(following);
  assert.equal(saved.status, 303);
  assert.equal(saved.headers.get('location'), '/admin?update=saved');
  assert.equal((await formSubmit(following)).headers.get('location'), '/admin?update=stale');
  assert.match(await (await request('/admin?update=saved', valid)).text(), /Enquiry updated/);
  assert.match(await (await request('/admin?update=stale', valid)).text(), /This enquiry changed/);

  const row = sql.prepare('SELECT status, follow_up_at, details FROM enquiries WHERE id = ?').get(original.id);
  assert.equal(row.status, 'quoted');
  assert.equal(row.follow_up_at, null);
  assert.equal(row.details, 'private unselected details');

  const legacy = '2026-12-16 12:15:00';
  sql.prepare('UPDATE enquiries SET follow_up_at = ? WHERE id = ?').run(legacy, original.id);
  const legacySaved = await formSubmit({
    ...following, expectedStatus: 'quoted', expectedFollowUp: legacy,
    status: 'won', followUpDate: '2026-12-16'
  });
  assert.equal(legacySaved.headers.get('location'), '/admin?update=saved');
  assert.equal(sql.prepare('SELECT follow_up_at FROM enquiries WHERE id = ?').get(original.id).follow_up_at, legacy);
});
