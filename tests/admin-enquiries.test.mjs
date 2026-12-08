import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {exportJWK, generateKeyPair, SignJWT} from 'jose';
import worker from '../worker.js';

test('only the approved Access identity can read the private CRM UI and API', async t => {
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
      return {bind(limit) {
        return {all: () => ({results: sql.prepare(query).all(limit)})};
      }};
    }}
  };
  const request = (path, jwt, overrides = {}, host = origin, method = 'GET') => worker.fetch(
    new Request(host + path, {method, headers: {
      'Cf-Access-Authenticated-User-Email': owner,
      ...(jwt && {'Cf-Access-Jwt-Assertion': jwt})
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
    assert.equal((await request(path, valid, {}, origin, 'POST')).status, 405);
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
  assert.equal(reads, 2);
});
