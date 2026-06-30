const db = require('../db');
let nodemailer;
try { nodemailer = require('nodemailer'); } catch (e) { /* optional at runtime */ }

let transporter = null;
function getTransporter() {
  if (transporter) return transporter;
  if (!process.env.SMTP_HOST) return null; // no SMTP configured -> log-only mode
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
  return transporter;
}

const TEMPLATES = {
  'Created': (o) => `Your order ${o.order_number} has been created. Estimated charge: Rs.${o.total_charge}.`,
  'Assigned': (o) => `A delivery agent has been assigned to your order ${o.order_number}.`,
  'Picked Up': (o) => `Your package for order ${o.order_number} has been picked up.`,
  'In Transit': (o) => `Your order ${o.order_number} is in transit.`,
  'Out for Delivery': (o) => `Your order ${o.order_number} is out for delivery today.`,
  'Delivered': (o) => `Your order ${o.order_number} has been delivered. Thank you!`,
  'Failed': (o) => `Delivery attempt failed for order ${o.order_number}. Please reschedule from your dashboard.`,
  'Rescheduled': (o) => `Your order ${o.order_number} has been rescheduled to ${o.scheduled_date}.`,
  'Cancelled': (o) => `Your order ${o.order_number} has been cancelled.`,
};

/**
 * Sends (or logs, if SMTP is not configured) an email notification for a
 * status change and persists a record in the notifications table.
 */
async function notifyStatusChange(order, customerEmail) {
  const subject = `Order ${order.order_number}: ${order.status}`;
  const bodyFn = TEMPLATES[order.status];
  const body = bodyFn ? bodyFn(order) : `Order ${order.order_number} status updated to ${order.status}.`;

  let status = 'skipped';
  const t = getTransporter();
  if (t && customerEmail) {
    try {
      await t.sendMail({
        from: process.env.SMTP_FROM || 'no-reply@lastmile.example',
        to: customerEmail,
        subject,
        text: body,
      });
      status = 'sent';
    } catch (err) {
      status = 'failed';
    }
  }

  db.prepare(
    `INSERT INTO notifications (order_id, customer_id, channel, subject, body, status)
     VALUES (?, ?, 'email', ?, ?, ?)`
  ).run(order.id, order.customer_id, subject, body, status);
}

module.exports = { notifyStatusChange };
