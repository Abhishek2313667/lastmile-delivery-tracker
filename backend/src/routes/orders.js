const express = require('express');
const db = require('../db');
const { requireAuth, requireRole } = require('../middleware/auth');
const { detectZone } = require('../lib/zoneDetection');
const { calculateCharge } = require('../lib/rateEngine');
const { findNearestAvailableAgent } = require('../lib/autoAssign');
const { notifyStatusChange } = require('../lib/notifications');

const router = express.Router();
router.use(requireAuth);

function genOrderNumber() {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `LM-${ts}-${rand}`;
}

function recordHistory(orderId, status, actor, note) {
  db.prepare(
    `INSERT INTO order_status_history (order_id, status, actor_id, actor_role, note) VALUES (?, ?, ?, ?, ?)`
  ).run(orderId, status, actor ? actor.id : null, actor ? actor.role : 'system', note || null);
}

async function applyStatus(order, newStatus, actor, note) {
  db.prepare('UPDATE orders SET status = ?, updated_at = datetime(\'now\') WHERE id = ?').run(newStatus, order.id);
  recordHistory(order.id, newStatus, actor, note);
  const updated = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
  const customer = db.prepare('SELECT email FROM users WHERE id = ?').get(updated.customer_id);
  await notifyStatusChange(updated, customer ? customer.email : null);
  return updated;
}

const VALID_TRANSITIONS = {
  'Created': ['Assigned', 'Cancelled'],
  'Assigned': ['Picked Up', 'Cancelled'],
  'Picked Up': ['In Transit', 'Failed'],
  'In Transit': ['Out for Delivery', 'Failed'],
  'Out for Delivery': ['Delivered', 'Failed'],
  'Failed': ['Rescheduled', 'Cancelled'],
  'Rescheduled': ['Assigned'],
  'Delivered': [],
  'Cancelled': [],
};

// ---- Quote: calculate charge before order is confirmed ----
router.post('/quote', (req, res) => {
  try {
    const { pickup_pincode, pickup_address, drop_pincode, drop_address, length_cm, breadth_cm, height_cm, actual_weight_kg, order_type, payment_type } = req.body;

    const pickupZoneId = detectZone(pickup_pincode, pickup_address);
    const dropZoneId = detectZone(drop_pincode, drop_address);

    const quote = calculateCharge({
      orderType: order_type,
      paymentType: payment_type,
      pickupZoneId,
      dropZoneId,
      lengthCm: Number(length_cm),
      breadthCm: Number(breadth_cm),
      heightCm: Number(height_cm),
      actualWeightKg: Number(actual_weight_kg),
    });

    res.json({ pickupZoneId, dropZoneId, ...quote });
  } catch (err) {
    res.status(422).json({ error: err.message });
  }
});

// ---- Create order (customer for self, or admin on behalf of a customer) ----
router.post('/', requireRole('customer', 'admin'), (req, res) => {
  try {
    const body = req.body;
    let customerId = req.user.id;
    if (req.user.role === 'admin') {
      if (!body.customer_id) return res.status(400).json({ error: 'admin must supply customer_id' });
      const customer = db.prepare(`SELECT id FROM users WHERE id = ? AND role = 'customer'`).get(body.customer_id);
      if (!customer) return res.status(404).json({ error: 'customer not found' });
      customerId = body.customer_id;
    }

    const pickupZoneId = detectZone(body.pickup_pincode, body.pickup_address);
    const dropZoneId = detectZone(body.drop_pincode, body.drop_address);

    const charge = calculateCharge({
      orderType: body.order_type,
      paymentType: body.payment_type,
      pickupZoneId,
      dropZoneId,
      lengthCm: Number(body.length_cm),
      breadthCm: Number(body.breadth_cm),
      heightCm: Number(body.height_cm),
      actualWeightKg: Number(body.actual_weight_kg),
    });

    const orderNumber = genOrderNumber();
    const info = db.prepare(`
      INSERT INTO orders (
        order_number, customer_id, created_by, pickup_address, pickup_pincode, pickup_zone_id,
        drop_address, drop_pincode, drop_zone_id, length_cm, breadth_cm, height_cm,
        actual_weight_kg, volumetric_weight_kg, billed_weight_kg, order_type, payment_type,
        base_charge, weight_charge, cod_surcharge, total_charge, status, scheduled_date
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Created', ?)
    `).run(
      orderNumber, customerId, req.user.role === 'admin' ? req.user.id : null,
      body.pickup_address, body.pickup_pincode || null, pickupZoneId,
      body.drop_address, body.drop_pincode || null, dropZoneId,
      Number(body.length_cm), Number(body.breadth_cm), Number(body.height_cm),
      Number(body.actual_weight_kg), charge.volumetricWeightKg, charge.billedWeightKg,
      body.order_type, body.payment_type,
      charge.baseCharge, charge.weightCharge, charge.codSurcharge, charge.totalCharge,
      body.scheduled_date || null
    );

    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(info.lastInsertRowid);
    recordHistory(order.id, 'Created', req.user, 'Order created');
    const customer = db.prepare('SELECT email FROM users WHERE id = ?').get(customerId);
    notifyStatusChange(order, customer ? customer.email : null);

    res.status(201).json(order);
  } catch (err) {
    res.status(422).json({ error: err.message });
  }
});

// ---- Customer: list own orders ----
router.get('/mine', requireRole('customer'), (req, res) => {
  res.json(db.prepare('SELECT * FROM orders WHERE customer_id = ? ORDER BY created_at DESC').all(req.user.id));
});

// ---- Agent: list assigned orders ----
router.get('/assigned-to-me', requireRole('agent'), (req, res) => {
  const agent = db.prepare('SELECT id FROM agents WHERE user_id = ?').get(req.user.id);
  if (!agent) return res.json([]);
  res.json(db.prepare('SELECT * FROM orders WHERE agent_id = ? ORDER BY created_at DESC').all(agent.id));
});

// ---- View single order + full tracking timeline ----
router.get('/:id', (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });

  if (req.user.role === 'customer' && order.customer_id !== req.user.id) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  if (req.user.role === 'agent') {
    const agent = db.prepare('SELECT id FROM agents WHERE user_id = ?').get(req.user.id);
    if (!agent || order.agent_id !== agent.id) return res.status(403).json({ error: 'Forbidden' });
  }

  const history = db.prepare('SELECT * FROM order_status_history WHERE order_id = ? ORDER BY created_at ASC').all(order.id);
  res.json({ ...order, history });
});

// ---- Assign agent: manual (agent_id given) or auto (nearest available) ----
router.post('/:id/assign', requireRole('admin'), async (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (!['Created', 'Rescheduled'].includes(order.status)) {
    return res.status(409).json({ error: `Cannot assign an order in status '${order.status}'` });
  }

  let agent;
  if (req.body.agent_id) {
    agent = db.prepare(`SELECT * FROM agents WHERE id = ? AND status = 'available'`).get(req.body.agent_id);
    if (!agent) return res.status(409).json({ error: 'Selected agent is not available' });
  } else {
    agent = findNearestAvailableAgent({ pickupZoneId: order.pickup_zone_id });
    if (!agent) return res.status(409).json({ error: 'No available agents found' });
  }

  db.prepare(`UPDATE agents SET status = 'busy', updated_at = datetime('now') WHERE id = ?`).run(agent.id);
  db.prepare('UPDATE orders SET agent_id = ? WHERE id = ?').run(agent.id, order.id);
  const updated = await applyStatus(order, 'Assigned', req.user, `Assigned to agent #${agent.id}`);
  res.json(updated);
});

// ---- Agent updates status; admin can override to any valid/explicit status ----
router.post('/:id/status', requireRole('agent', 'admin'), async (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  const { status, note } = req.body;
  if (!status) return res.status(400).json({ error: 'status is required' });

  if (req.user.role === 'agent') {
    const agent = db.prepare('SELECT * FROM agents WHERE user_id = ?').get(req.user.id);
    if (!agent || order.agent_id !== agent.id) return res.status(403).json({ error: 'Not your order' });
    const allowed = VALID_TRANSITIONS[order.status] || [];
    if (!allowed.includes(status)) {
      return res.status(409).json({ error: `Invalid transition from '${order.status}' to '${status}'` });
    }
    if (['Delivered', 'Failed'].includes(status)) {
      db.prepare(`UPDATE agents SET status = 'available', updated_at = datetime('now') WHERE id = ?`).run(agent.id);
    }
  }
  // admin: free override, any status, bypasses transition table, always logged.

  const updated = await applyStatus(order, status, req.user, note || (req.user.role === 'admin' ? 'Admin override' : null));
  res.json(updated);
});

// ---- Reschedule after a failed delivery ----
router.post('/:id/reschedule', requireRole('customer', 'admin'), async (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (req.user.role === 'customer' && order.customer_id !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
  if (order.status !== 'Failed') return res.status(409).json({ error: 'Only a Failed order can be rescheduled' });

  const { new_scheduled_date } = req.body;
  if (!new_scheduled_date) return res.status(400).json({ error: 'new_scheduled_date is required' });

  db.prepare(
    `INSERT INTO reschedules (order_id, old_scheduled_date, new_scheduled_date, requested_by) VALUES (?, ?, ?, ?)`
  ).run(order.id, order.scheduled_date, new_scheduled_date, req.user.id);

  // free up the old agent (if any) so they can be reassigned or pick up other work
  if (order.agent_id) {
    db.prepare(`UPDATE agents SET status = 'available', updated_at = datetime('now') WHERE id = ?`).run(order.agent_id);
  }
  db.prepare('UPDATE orders SET scheduled_date = ?, agent_id = NULL WHERE id = ?').run(new_scheduled_date, order.id);

  const updated = await applyStatus(order, 'Rescheduled', req.user, `Rescheduled to ${new_scheduled_date}`);
  res.json(updated);
});

module.exports = router;
