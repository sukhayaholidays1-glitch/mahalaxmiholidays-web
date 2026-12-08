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

test('private enquiry and payment writes remain idempotent', () => {
  const owner = 'owner@example.com';
  const props = new Map([['ENQUIRY_RECIPIENT', owner]]);
  const files = new Map();
  const rows = new Map();
  const messages = [];
  let shared = false;
  let paymentWrites = 0;
  let mailQuota = 10;
  function parts(a1) {
    const [, name, firstColumn, firstRow, lastColumn, lastRow] =
      a1.match(/^'([^']+)'!([A-Z])(\d+)?(?::([A-Z])(\d+)?)?$/);
    const index = column => column.charCodeAt(0) - 65;
    return {
      name, table: rows.get(name), column: index(firstColumn),
      lastColumn: index(lastColumn || firstColumn), row: Number(firstRow || 1),
      lastRow: lastColumn ? Number(lastRow || Infinity) : Number(firstRow || 1)
    };
  }
  const values = {
    get(_, a1) {
      const {table, column, lastColumn, row, lastRow} = parts(a1);
      return {values: table.slice(row - 1, lastRow).map(entry => entry.slice(column, lastColumn + 1))};
    },
    update({values: [entries]}, _, a1, options) {
      assert.equal(options.valueInputOption, 'RAW');
      const {name, table, column, row} = parts(a1);
      const existing = table[row - 1] ||= [];
      for (const [index, value] of entries.entries()) existing[column + index] = value;
      if (name === 'PayU Invoices' && column === 8) paymentWrites++;
    },
    append({values: [entries]}, _, a1, options) {
      assert.equal(options.valueInputOption, 'RAW');
      const {name, table, lastColumn} = parts(a1);
      table.push(Array.from(entries));
      return {updates: {updatedRange: name + '!A' + table.length + ':' + String.fromCharCode(65 + lastColumn) + table.length}};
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
    MailApp: {getRemainingDailyQuota: () => mailQuota, sendEmail: message => messages.push(message)}
  };

  runInNewContext(source, context);
  context.provisionScopedStorage();
  assert.equal(props.get('OPERATIONS_SHEET_ID'), 'workbook');
  assert.match(props.get('OPERATIONS_SHARED_SECRET'), /^[a-f0-9]{64}$/);
  let payload = JSON.stringify({operation: 'enquiry', id: randomUUID(), service: 'contact',
    fields: {'Full name': '=1+2', Email: 'customer@example.com', Phone: '9999999999',
      Subject: 'Website question', Message: 'Can I change my dates?'}});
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
  assert.equal(messages[0].replyTo, 'customer@example.com');
  assert.match(messages[0].body, /Subject: Website question\n\nCan I change my dates\?/);

  mailQuota = 0;
  const next = JSON.parse(payload);
  next.id = randomUUID();
  next.fields.Message = 'Lagged email keeps its message.';
  payload = JSON.stringify(next);
  assert.equal(send().emailSent, false);
  assert.equal(messages.length, 1);
  mailQuota = 10;
  context.retryPendingEnquiryEmails();
  assert.equal(messages.length, 2);
  assert.match(messages[1].body, /Lagged email keeps its message\./);
  assert.equal(rows.get('Enquiries')[2][8], 'Sent');

  props.set('PAYU_ENABLED', 'true');
  props.set('PAYU_MODE', 'test');
  const makeInvoice = invoice => {
    const url = context.createPayuInvoice(invoice, 'QA', 'customer@example.com', '9999999999', 15999, 1);
    const token = new URL(url).hash.slice(1);
    return context.paymentRecord_({operation: 'payment-order', token, mode: 'test'}).order;
  };
  const order = makeInvoice('QA-FIRST');
  const secondOrder = makeInvoice('QA-SECOND');
  assert.equal(order.amount, 15999);
  const payment = {operation: 'payment-verified', mode: 'test', transaction: order.transaction,
    amount: order.amount, providerReference: '1234567890123'};
  assert.equal(context.paymentRecord_({...payment, mode: 'live'}).ok, false);
  assert.equal(context.paymentRecord_({...payment, amount: 1}).ok, false);
  assert.equal(context.paymentRecord_(payment).ok, true);
  assert.equal(context.paymentRecord_(payment).ok, true);
  assert.equal(context.paymentRecord_({...payment, transaction: secondOrder.transaction}).ok, false);
  assert.equal(paymentWrites, 1);
  assert.equal(rows.get('PayU Invoices')[1][8], 'Verified');
  assert.equal(rows.get('PayU Invoices')[2][8], 'Pending');
});
