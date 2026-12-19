CREATE TABLE IF NOT EXISTS user_profiles (
  user_id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS packages (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  destination TEXT NOT NULL,
  duration TEXT NOT NULL DEFAULT '5 Days / 4 Nights',
  image TEXT NOT NULL,
  total_price INTEGER NOT NULL CHECK (total_price >= 0),
  discount_per_person INTEGER NOT NULL DEFAULT 0 CHECK (discount_per_person >= 0),
  advance_amount INTEGER NOT NULL DEFAULT 0 CHECK (advance_amount >= 0),
  advance_type TEXT NOT NULL DEFAULT 'full' CHECK (advance_type IN ('zero_booking', 'fixed', 'percentage', 'full')),
  booking_policy TEXT NOT NULL DEFAULT 'full_payment_required' CHECK (booking_policy IN ('full_payment_required', 'advance_or_full', 'zero_advance_permitted')),
  availability_status TEXT NOT NULL DEFAULT 'available' CHECK (availability_status IN ('available', 'sold_out', 'inactive')),
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS promo_codes (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('fixed', 'percentage')),
  discount_value INTEGER NOT NULL CHECK (discount_value > 0),
  max_discount INTEGER DEFAULT NULL,
  minimum_amount INTEGER NOT NULL DEFAULT 0,
  package_id TEXT DEFAULT NULL,
  first_booking_only INTEGER NOT NULL DEFAULT 0,
  expiry_date INTEGER NOT NULL,
  usage_limit INTEGER NOT NULL DEFAULT 1000,
  used_count INTEGER NOT NULL DEFAULT 0,
  per_user_limit INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  package_id TEXT NOT NULL,
  departure_date TEXT NOT NULL DEFAULT '',
  selected_option TEXT NOT NULL DEFAULT 'Standard Package',
  traveller_count INTEGER NOT NULL CHECK (traveller_count >= 1),
  customer_details TEXT NOT NULL,
  package_amount INTEGER NOT NULL,
  discount_amount INTEGER NOT NULL DEFAULT 0,
  promo_code TEXT DEFAULT NULL,
  promo_discount INTEGER NOT NULL DEFAULT 0,
  net_amount INTEGER NOT NULL,
  advance_amount INTEGER NOT NULL DEFAULT 0,
  payable_amount INTEGER NOT NULL,
  paid_amount INTEGER NOT NULL DEFAULT 0,
  remaining_amount INTEGER NOT NULL DEFAULT 0,
  booking_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (booking_status IN ('PENDING', 'CONFIRMED', 'CANCELLED', 'REFUNDED', 'DISPUTED')),
  payment_status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN ('UNPAID', 'PENDING', 'PARTIAL_PAID', 'PAID', 'FAILED', 'REFUNDED')),
  invoice_number TEXT UNIQUE DEFAULT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (package_id) REFERENCES packages(id)
);

CREATE TABLE IF NOT EXISTS promo_redemptions (
  id TEXT PRIMARY KEY,
  promo_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  booking_id TEXT NOT NULL UNIQUE,
  redeemed_at INTEGER NOT NULL,
  FOREIGN KEY (promo_id) REFERENCES promo_codes(id),
  FOREIGN KEY (booking_id) REFERENCES bookings(id)
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL,
  razorpay_order_id TEXT NOT NULL UNIQUE,
  razorpay_payment_id TEXT UNIQUE DEFAULT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  method TEXT DEFAULT NULL,
  status TEXT NOT NULL DEFAULT 'CREATED' CHECK (status IN ('CREATED', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'REFUNDED', 'DISPUTED')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (booking_id) REFERENCES bookings(id)
);

CREATE TABLE IF NOT EXISTS webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  processed_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bookings_user ON bookings(user_id);
CREATE INDEX IF NOT EXISTS idx_payments_booking ON payments(booking_id);
CREATE INDEX IF NOT EXISTS idx_promo_code ON promo_codes(code);
