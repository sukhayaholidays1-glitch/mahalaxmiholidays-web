-- Schema only. Deploy exclusively to a private authenticated database.
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS customers(id TEXT PRIMARY KEY,name TEXT NOT NULL,email TEXT,phone TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS enquiries(id TEXT PRIMARY KEY,customer_id TEXT NOT NULL REFERENCES customers(id),service TEXT NOT NULL,details TEXT,status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','contacted','quoted','won','lost')),follow_up_at TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS bookings(id TEXT PRIMARY KEY,enquiry_id TEXT NOT NULL REFERENCES enquiries(id),supplier_reference TEXT,status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','cancelled','completed')),sale_paise INTEGER NOT NULL CHECK(sale_paise>=0),cost_paise INTEGER CHECK(cost_paise>=0),currency TEXT NOT NULL DEFAULT 'INR');
CREATE TABLE IF NOT EXISTS payments(id TEXT PRIMARY KEY,booking_id TEXT NOT NULL REFERENCES bookings(id),amount_paise INTEGER NOT NULL CHECK(amount_paise>0),status TEXT NOT NULL CHECK(status IN ('pending','verified','refunded')),provider_reference TEXT UNIQUE,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS enquiries_follow_up ON enquiries(status,follow_up_at);
CREATE INDEX IF NOT EXISTS bookings_enquiry ON bookings(enquiry_id);
CREATE INDEX IF NOT EXISTS payments_booking ON payments(booking_id);
-- Never store payment card data, passwords, passports or API secrets here.
-- No public endpoints until authentication, authorization and audit controls are verified.
CREATE TABLE IF NOT EXISTS enquiry_notifications (
  enquiry_id TEXT PRIMARY KEY REFERENCES enquiries(id),
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sending','sent','failed')),
  attempt TEXT,
  attempted_at INTEGER
);
