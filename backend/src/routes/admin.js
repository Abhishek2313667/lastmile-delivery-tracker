const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth, requireRole('admin'));

// ---- Zones ----
router.get('/zones', (req, res) => {
  res.json(db.prepare('SELECT * FROM zones ORDER BY name').all());
});

router.post('/zones', (req, res) => {
  const { name } = req.body;
  if (!name) return res.status(400).json({ error: 'name is required' });
  try {
    const info = db.prepare('INSERT INTO zones (name) VALUES (?)').run(name);
    res.status(201).json(db.prepare('SELECT * FROM zones WHERE id = ?').get(info.lastInsertRowid));
  } catch (e) {
    res.status(409).json({ error: 'Zone name must be unique' });
  }
});

// ---- Zone <-> Area mapping (pincode or area name -> zone) ----
router.get('/zone-areas', (req, res) => {
  res.json(db.prepare(
    `SELECT za.*, z.name as zone_name FROM zone_areas za JOIN zones z ON z.id = za.zone_id ORDER BY za.id`
  ).all());
});

router.post('/zone-areas', (req, res) => {
  const { zone_id, pincode, area_name } = req.body;
  if (!zone_id || (!pincode && !area_name)) {
    return res.status(400).json({ error: 'zone_id and at least one of pincode/area_name are required' });
  }
  try {
    const info = db.prepare(
      'INSERT INTO zone_areas (zone_id, pincode, area_name) VALUES (?, ?, ?)'
    ).run(zone_id, pincode || null, area_name || null);
    res.status(201).json(db.prepare('SELECT * FROM zone_areas WHERE id = ?').get(info.lastInsertRowid));
  } catch (e) {
    res.status(409).json({ error: 'Pincode already mapped to a zone' });
  }
});

// ---- Rate cards ----
router.get('/rate-cards', (req, res) => {
  res.json(db.prepare(
    `SELECT rc.*, zf.name as zone_from_name, zt.name as zone_to_name
     FROM rate_cards rc
     LEFT JOIN zones zf ON zf.id = rc.zone_from_id
     LEFT JOIN zones zt ON zt.id = rc.zone_to_id
     ORDER BY rc.order_type, rc.scope`
  ).all());
});

router.post('/rate-cards', (req, res) => {
  const { order_type, scope, zone_from_id, zone_to_id, base_charge, per_kg_rate, is_default } = req.body;
  if (!order_type || !scope) return res.status(400).json({ error: 'order_type and scope are required' });
  if (scope === 'intra' && !zone_from_id) return res.status(400).json({ error: 'zone_from_id required for intra scope' });
  if (scope === 'inter' && !is_default && (!zone_from_id || !zone_to_id)) {
    return res.status(400).json({ error: 'zone_from_id and zone_to_id required for a specific inter-zone rate (or set is_default)' });
  }

  const info = db.prepare(
    `INSERT INTO rate_cards (order_type, scope, zone_from_id, zone_to_id, base_charge, per_kg_rate, is_default)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    order_type,
    scope,
    scope === 'intra' ? zone_from_id : (zone_from_id || null),
    scope === 'intra' ? zone_from_id : (zone_to_id || null),
    base_charge || 0,
    per_kg_rate || 0,
    is_default ? 1 : 0
  );
  res.status(201).json(db.prepare('SELECT * FROM rate_cards WHERE id = ?').get(info.lastInsertRowid));
});

router.delete('/rate-cards/:id', (req, res) => {
  db.prepare('DELETE FROM rate_cards WHERE id = ?').run(req.params.id);
  res.status(204).send();
});

// ---- COD surcharge ----
router.get('/cod-surcharges', (req, res) => {
  res.json(db.prepare('SELECT * FROM cod_surcharges').all());
});

router.put('/cod-surcharges/:order_type', (req, res) => {
  const { order_type } = req.params;
  const { surcharge_amount } = req.body;
  db.prepare(
    `INSERT INTO cod_surcharges (order_type, surcharge_amount) VALUES (?, ?)
     ON CONFLICT(order_type) DO UPDATE SET surcharge_amount = excluded.surcharge_amount`
  ).run(order_type, surcharge_amount || 0);
  res.json(db.prepare('SELECT * FROM cod_surcharges WHERE order_type = ?').get(order_type));
});

// ---- Agent management ----
router.post('/agents', (req, res) => {
  const { name, email, password, phone, zone_id } = req.body;
  if (!name || !email || !password) return res.status(400).json({ error: 'name, email, password required' });
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) return res.status(409).json({ error: 'Email already registered' });

  const hash = bcrypt.hashSync(password, 10);
  const userInfo = db.prepare(
    `INSERT INTO users (name, email, password_hash, role, phone) VALUES (?, ?, ?, 'agent', ?)`
  ).run(name, email, hash, phone || null);

  const agentInfo = db.prepare(
    `INSERT INTO agents (user_id, zone_id, status) VALUES (?, ?, 'available')`
  ).run(userInfo.lastInsertRowid, zone_id || null);

  res.status(201).json(db.prepare(
    `SELECT a.*, u.name, u.email FROM agents a JOIN users u ON u.id = a.user_id WHERE a.id = ?`
  ).get(agentInfo.lastInsertRowid));
});

router.get('/agents', (req, res) => {
  res.json(db.prepare(
    `SELECT a.*, u.name, u.email, z.name as zone_name
     FROM agents a JOIN users u ON u.id = a.user_id LEFT JOIN zones z ON z.id = a.zone_id
     ORDER BY a.id`
  ).all());
});

// ---- Orders: list/filter + status override ----
router.get('/orders', (req, res) => {
  const { status, zone_id, agent_id } = req.query;
  let q = `SELECT o.*, u.name as customer_name, au.name as agent_name
            FROM orders o
            JOIN users u ON u.id = o.customer_id
            LEFT JOIN agents a ON a.id = o.agent_id
            LEFT JOIN users au ON au.id = a.user_id
            WHERE 1=1`;
  const params = [];
  if (status) { q += ' AND o.status = ?'; params.push(status); }
  if (zone_id) { q += ' AND (o.pickup_zone_id = ? OR o.drop_zone_id = ?)'; params.push(zone_id, zone_id); }
  if (agent_id) { q += ' AND o.agent_id = ?'; params.push(agent_id); }
  q += ' ORDER BY o.created_at DESC';
  res.json(db.prepare(q).all(...params));
});

module.exports = router;
