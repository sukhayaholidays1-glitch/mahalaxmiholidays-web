import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createHash, createHmac, randomUUID} from 'node:crypto';
import {runInNewContext} from 'node:vm';

const source = readFileSync(new URL('../setup/enquiry-backend.gs.txt', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../setup/appsscript.json', import.meta.url)));

test('Apps Script uses file-specific authorization plus outbound email', () => {
  assert.deepEqual(manifest.oauthScopes, [
    'https://www.googleapis.com/auth/drive.file',
    'https://www.googleapis.com/auth/script.send_mail'
  ]);
});

test('a signed enquiry writes once, with literal input, to an owner-only operations sheet', () => {
  const owner = 'owner@example.com';
  const props = new Map([['ENQUIRY_RECIPIENT', owner]]);
  const files = new Map();
  const rows = new Map();
  const messages = [];
  let shared = false;
  function parts(a1) {
    const [, name, range] = a1.match(/^'([^']+)'!(.+)$/);
    return [rows.get(name), range];
  }
  const values = {
    get(_, a1) {
      const [table, range] = parts(a1);
      if (range === 'B2:B') return {values: table.slice(1).map(row => [row[1]])};
      if (/^I\d+$/.test(range)) return {values: [[table[Number(range.slice(1)) - 1][8]]]};
      throw Error('Unexpected fixture read ' + range);
    },
    update({values: [row]}, _, a1, options) {
      assert.equal(options.valueInputOption, 'RAW');
      const [table, range] = parts(a1);
      if (range === 'A1') table[0] = row;
      else table[Number(range.slice(1)) - 1][8] = row[0];
    },
    append({values: [row]}, _, a1, options) {
      assert.equal(options.valueInputOption, 'RAW');
      const [table] = parts(a1);
      table.push(Array.from(row));
      return {updates: {updatedRange: 'Enquiries!A' + table.length + ':I' + table.length}};
    }
  };
  const context = {
    ContentService: {
      createTextOutput(text) { return {text, setMimeType() { return this; }}; },
      MimeType: {JSON: 'json'}
    },
    LockService: {getScriptLock: () => ({waitLock() {}, releaseLock() {}})},
    PropertiesService: {getScriptProperties: () => ({
      getProperty: key => props.get(key), setProperty: (key, value) => props.set(key, value)
    })},
    Utilities: {
      getUuid: randomUUID, DigestAlgorithm: {SHA_256: 'sha256'},
      computeDigest: (method, data) => [...createHash(method).update(data).digest()],
      computeHmacSha256Signature: (data, key) => [...createHmac('sha256', key).update(data).digest()]
    },
    Drive: {
      Files: {
        get: id => ({mimeType: files.get(id), ownedByMe: true, owners: [{emailAddress: owner}]}),
        create: file => { files.set('folder', file.mimeType); return {id: 'folder'}; }
      },
      Permissions: {list: () => ({permissions: [
        {type: 'user', role: 'owner', emailAddress: owner},
        ...(shared ? [{type: 'anyone', role: 'reader'}] : [])
      ]})}
    },
    Sheets: {Spreadsheets: {
      create(workbook) {
        files.set('workbook', 'application/vnd.google-apps.spreadsheet');
        for (const {properties: {title}} of workbook.sheets) rows.set(title, []);
        return {spreadsheetId: 'workbook'};
      },
      Values: values
    }},
    MailApp: {getRemainingDailyQuota: () => 10, sendEmail: message => messages.push(message)}
  };

  runInNewContext(source, context);
  context.provisionScopedStorage();
  assert.equal(props.get('OPERATIONS_SHEET_ID'), 'workbook');
  assert.match(props.get('OPERATIONS_SHARED_SECRET'), /^[a-f0-9]{64}$/);
  const payload = JSON.stringify({operation: 'enquiry', id: randomUUID(), service: 'contact',
    fields: {'Full name': '=1+2', Email: 'customer@example.com', Phone: '9999999999'}});
  const send = (valid = true, expired = false) => {
    const timestamp = Math.floor(Date.now() / 1000) - (expired ? 130 : 0);
    const signature = valid ? createHmac('sha256', props.get('OPERATIONS_SHARED_SECRET'))
      .update(timestamp + '.' + payload).digest('hex') : '0'.repeat(64);
    return JSON.parse(context.doPost({postData: {contents: JSON.stringify({timestamp, payload, signature})}}).text);
  };
  assert.equal(send(false).ok, false);
  assert.equal(send(true, true).ok, false);
  shared = true;
  assert.equal(send().ok, false);
  shared = false;
  const first = send();
  assert.equal(first.ok, true);
  assert.equal(first.emailSent, true);
  assert.deepEqual(send(), first);
  assert.equal(rows.get('Enquiries').length, 2);
  assert.equal(rows.get('Enquiries')[1][3], '=1+2');
  assert.equal(messages.length, 1);
  assert.equal(messages[0].to, owner);
});
