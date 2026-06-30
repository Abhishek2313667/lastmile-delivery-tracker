require('dotenv').config();
const bcrypt = require('bcryptjs');
const db = require('./db');

function upsertUser(name, email, password, role) {
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) return existing.id;
  const hash = bcrypt.hashSync(password, 10);
  const info = db.prepare('INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)').run(name, email, hash, role);
  return info.lastInsertRowid;
}

function upsertZone(name) {
  const existing = db.prepare('SELECT id FROM zones WHERE name = ?').get(name);
  if (existing) return existing.id;
  return db.prepare('INSERT INTO zones (name) VALUES (?)').run(name).lastInsertRowid;
}

console.log('Seeding database...');

upsertUser('System Admin', 'admin@lastmile.test', 'Admin@123', 'admin');

const zoneGurugram = upsertZone('Gurugram Central');
const zoneDelhiSouth = upsertZone('Delhi South');
const zoneNoida = upsertZone('Noida');

const areas = [
  [zoneGurugram, '122001', 'Gurugram'],
  [zoneGurugram, '122002', 'Gurugram'],
  [zoneDelhiSouth, '110017', 'Saket'],
  [zoneDelhiSouth, '110019', 'Greater Kailash'],
  [zoneNoida, '201301', 'Noida'],
];
for (const [zoneId, pincode, areaName] of areas) {
  const exists = db.prepare('SELECT id FROM zone_areas WHERE pincode = ?').get(pincode);
  if (!exists) db.prepare('INSERT INTO zone_areas (zone_id, pincode, area_name) VALUES (?, ?, ?)').run(zoneId, pincode, areaName);
}

function upsertRateCard(orderType, scope, zoneFrom, zoneTo, base, perKg, isDefault) {
  const exists = db.prepare(
    `SELECT id FROM rate_cards WHERE order_type=? AND scope=? AND IFNULL(zone_from_id,-1)=IFNULL(?,-1) AND IFNULL(zone_to_id,-1)=IFNULL(?,-1)`
  ).get(orderType, scope, zoneFrom, zoneTo);
  if (exists) return;
  db.prepare(
    `INSERT INTO rate_cards (order_type, scope, zone_from_id, zone_to_id, base_charge, per_kg_rate, is_default) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(orderType, scope, zoneFrom, zoneTo, base, perKg, isDefault ? 1 : 0);
}

// Intra-zone rates (cheaper)
upsertRateCard('B2C', 'intra', zoneGurugram, zoneGurugram, 30, 10);
upsertRateCard('B2C', 'intra', zoneDelhiSouth, zoneDelhiSouth, 30, 10);
upsertRateCard('B2C', 'intra', zoneNoida, zoneNoida, 30, 10);
upsertRateCard('B2B', 'intra', zoneGurugram, zoneGurugram, 50, 15);
upsertRateCard('B2B', 'intra', zoneDelhiSouth, zoneDelhiSouth, 50, 15);
upsertRateCard('B2B', 'intra', zoneNoida, zoneNoida, 50, 15);

// Inter-zone: one specific pair + a default fallback for any other combination
upsertRateCard('B2C', 'inter', zoneGurugram, zoneDelhiSouth, 60, 14);
upsertRateCard('B2C', 'inter', null, null, 80, 18, true);
upsertRateCard('B2B', 'inter', zoneGurugram, zoneDelhiSouth, 90, 20);
upsertRateCard('B2B', 'inter', null, null, 110, 25, true);

db.prepare(
  `INSERT INTO cod_surcharges (order_type, surcharge_amount) VALUES ('B2C', 25)
   ON CONFLICT(order_type) DO UPDATE SET surcharge_amount = excluded.surcharge_amount`
).run();
db.prepare(
  `INSERT INTO cod_surcharges (order_type, surcharge_amount) VALUES ('B2B', 15)
   ON CONFLICT(order_type) DO UPDATE SET surcharge_amount = excluded.surcharge_amount`
).run();

const agent1User = upsertUser('Ravi Kumar', 'ravi.agent@lastmile.test', 'Agent@123', 'agent');
const agent2User = upsertUser('Sunita Verma', 'sunita.agent@lastmile.test', 'Agent@123', 'agent');

function upsertAgent(userId, zoneId, lat, lng) {
  const existing = db.prepare('SELECT id FROM agents WHERE user_id = ?').get(userId);
  if (existing) return;
  db.prepare('INSERT INTO agents (user_id, zone_id, status, current_lat, current_lng) VALUES (?, ?, \'available\', ?, ?)')
    .run(userId, zoneId, lat, lng);
}
upsertAgent(agent1User, zoneGurugram, 28.4595, 77.0266);
upsertAgent(agent2User, zoneDelhiSouth, 28.5245, 77.2066);

const customerId = upsertUser('Test Customer', 'customer@lastmile.test', 'Customer@123', 'customer');

console.log('Seed complete.');
console.log('Login credentials:');
console.log('  Admin:    admin@lastmile.test / Admin@123');
console.log('  Agent 1:  ravi.agent@lastmile.test / Agent@123 (Gurugram Central)');
console.log('  Agent 2:  sunita.agent@lastmile.test / Agent@123 (Delhi South)');
console.log('  Customer: customer@lastmile.test / Customer@123');
