const db = require('../db');

/**
 * Volumetric weight (kg) = (L x B x H in cm) / 5000
 */
function volumetricWeight(lengthCm, breadthCm, heightCm) {
  return (lengthCm * breadthCm * heightCm) / 5000;
}

/**
 * Picks the correct rate card row for the given order type / zone pair.
 * - Same zone -> intra-zone rate for that zone + order type.
 * - Different zones -> inter-zone rate for that specific zone pair if configured,
 *   else the order type's default inter-zone rate (is_default = 1).
 * Throws a descriptive error if admin has not configured a usable rate card,
 * since charges must never be silently hardcoded.
 */
function findRateCard({ orderType, pickupZoneId, dropZoneId }) {
  if (pickupZoneId === dropZoneId) {
    const row = db.prepare(
      `SELECT * FROM rate_cards WHERE order_type = ? AND scope = 'intra' AND zone_from_id = ?`
    ).get(orderType, pickupZoneId);
    if (row) return row;
    throw new Error(`No intra-zone rate card configured for ${orderType} in this zone`);
  }

  const specific = db.prepare(
    `SELECT * FROM rate_cards WHERE order_type = ? AND scope = 'inter' AND zone_from_id = ? AND zone_to_id = ?`
  ).get(orderType, pickupZoneId, dropZoneId);
  if (specific) return specific;

  const reverse = db.prepare(
    `SELECT * FROM rate_cards WHERE order_type = ? AND scope = 'inter' AND zone_from_id = ? AND zone_to_id = ?`
  ).get(orderType, dropZoneId, pickupZoneId);
  if (reverse) return reverse;

  const fallback = db.prepare(
    `SELECT * FROM rate_cards WHERE order_type = ? AND scope = 'inter' AND is_default = 1`
  ).get(orderType);
  if (fallback) return fallback;

  throw new Error(`No inter-zone rate card configured for ${orderType} (specific or default)`);
}

/**
 * Full charge calculation. All rates/surcharges come from admin-configured
 * tables - nothing here is hardcoded business logic beyond the formulas
 * specified by the product (volumetric divisor 5000, bill-on-higher-weight).
 */
function calculateCharge({ orderType, paymentType, pickupZoneId, dropZoneId, lengthCm, breadthCm, heightCm, actualWeightKg }) {
  if (pickupZoneId == null || dropZoneId == null) {
    throw new Error('Pickup or drop zone could not be detected. Admin must map this pincode/area to a zone.');
  }

  const volWeight = volumetricWeight(lengthCm, breadthCm, heightCm);
  const billedWeight = Math.max(volWeight, actualWeightKg);

  const rateCard = findRateCard({ orderType, pickupZoneId, dropZoneId });

  const baseCharge = rateCard.base_charge;
  const weightCharge = rateCard.per_kg_rate * billedWeight;

  let codSurcharge = 0;
  if (paymentType === 'COD') {
    const codRow = db.prepare('SELECT surcharge_amount FROM cod_surcharges WHERE order_type = ?').get(orderType);
    codSurcharge = codRow ? codRow.surcharge_amount : 0;
  }

  const totalCharge = Math.round((baseCharge + weightCharge + codSurcharge) * 100) / 100;

  return {
    volumetricWeightKg: Math.round(volWeight * 1000) / 1000,
    billedWeightKg: Math.round(billedWeight * 1000) / 1000,
    rateCardId: rateCard.id,
    scope: rateCard.scope,
    baseCharge,
    weightCharge: Math.round(weightCharge * 100) / 100,
    codSurcharge,
    totalCharge,
  };
}

module.exports = { volumetricWeight, findRateCard, calculateCharge };
