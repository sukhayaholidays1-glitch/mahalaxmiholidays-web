import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {claimWebsiteEnquiry, finishWebsiteNotification} from '../setup/worker-enquiry-crm.js';

test('website CRM stores each enquiry once and safely retries failed email delivery', async () => {
  const sql = new DatabaseSync(':memory:');
  sql.exec(readFileSync(new URL('../crm-schema.sql', import.meta.url), 'utf8'));
  const db = {
    prepare(query) {
      return {bind(...params) {
        const statement = sql.prepare(query);
        return {
          all: () => ({results: statement.all(...params)}),
          first: () => statement.get(...params),
          run: () => statement.run(...params)
        };
      }};
    },
    batch(statements) {
      sql.exec('BEGIN');
      try {
        const results = statements.map(statement => statement.all());
        sql.exec('COMMIT');
        return results;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    }
  };
  const reference = 'MLH-3143E133B4AF4349BD3AA27162CD45F2';
  const fields = {
    'Full name': 'Example Traveller', Email: 'qa@example.com', Phone: '+1 202-555-0100',
    'Travel destination': 'Canada', 'Delivery address': 'Synthetic private street', PIN: '395001'
  };

  const initial = await claimWebsiteEnquiry(db, reference, 'forex', fields);
  assert.match(initial.attempt, /^[0-9a-f-]{36}$/);
  assert.deepEqual(await claimWebsiteEnquiry(db, reference, 'forex', fields), {});
  assert.deepEqual(await claimWebsiteEnquiry(db, reference, 'forex',
    {...fields, Email: 'other@example.com'}), {conflict: true});
  assert.equal(sql.prepare('SELECT count(*) AS n FROM customers').get().n, 1);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM enquiries').get().n, 1);
  const stored = JSON.parse(sql.prepare('SELECT details FROM enquiries WHERE id = ?').get(reference).details);
  assert.equal(stored['Travel destination'], 'Canada');
  assert.equal('Delivery address' in stored, false);
  assert.equal('PIN' in stored, false);

  await finishWebsiteNotification(db, reference, initial.attempt, false);
  const retry = await claimWebsiteEnquiry(db, reference, 'forex', fields);
  assert.ok(retry.attempt);
  assert.notEqual(initial.attempt, retry.attempt);
  await finishWebsiteNotification(db, reference, initial.attempt, true);
  assert.deepEqual(await claimWebsiteEnquiry(db, reference, 'forex', fields), {});
  await finishWebsiteNotification(db, reference, retry.attempt, true);
  assert.deepEqual(await claimWebsiteEnquiry(db, reference, 'forex', fields), {sent: true});
  sql.close();
});
