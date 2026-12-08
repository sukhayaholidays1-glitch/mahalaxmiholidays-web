const privateDeliveryFields = new Set(['Delivery address', 'Landmark', 'PIN']);
const notificationLeaseSeconds = 180;

export async function claimWebsiteEnquiry(db, reference, service, fields) {
  const customerKey = fields.Email.toLowerCase() + '\n' + fields.Phone.replace(/\D/g, '');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(customerKey));
  const customer = 'web-' + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const details = JSON.stringify(Object.fromEntries(Object.keys(fields).sort()
    .filter(field => !privateDeliveryFields.has(field))
    .map(field => [field, fields[field]])));
  const results = await db.batch([
    db.prepare(`INSERT INTO customers (id, name, email, phone)
      SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM enquiries WHERE id = ?)
      ON CONFLICT(id) DO NOTHING`).bind(customer, fields['Full name'], fields.Email, fields.Phone, reference),
    db.prepare('INSERT INTO enquiries (id, customer_id, service, details) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
      .bind(reference, customer, service, details),
    db.prepare(`INSERT INTO enquiry_notifications (enquiry_id)
      SELECT id FROM enquiries WHERE id = ? AND customer_id = ? AND service = ? AND details = ?
      ON CONFLICT(enquiry_id) DO NOTHING`).bind(reference, customer, service, details),
    db.prepare(`SELECT n.state FROM enquiry_notifications n JOIN enquiries e ON e.id = n.enquiry_id
      WHERE e.id = ? AND e.customer_id = ? AND e.service = ? AND e.details = ?`)
      .bind(reference, customer, service, details)
  ]);
  const row = results[3].results[0];
  if (!row) return {conflict: true};
  if (row.state === 'sent') return {sent: true};

  const attempt = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const claimed = await db.prepare(`UPDATE enquiry_notifications
    SET state = 'sending', attempt = ?, attempted_at = ?
    WHERE enquiry_id = ? AND (
      state IN ('pending', 'failed') OR (state = 'sending' AND attempted_at <= ?)
    ) RETURNING attempt`).bind(attempt, now, reference, now - notificationLeaseSeconds).first();
  return claimed ? {attempt} : {};
}

export async function finishWebsiteNotification(db, reference, attempt, sent) {
  await db.prepare(`UPDATE enquiry_notifications SET state = ?, attempt = NULL
    WHERE enquiry_id = ? AND attempt = ? AND state = 'sending'`)
    .bind(sent ? 'sent' : 'failed', reference, attempt).run();
}
