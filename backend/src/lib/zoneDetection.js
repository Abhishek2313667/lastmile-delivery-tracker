const db = require('../db');

/**
 * Detect the zone for a given address by pincode (primary key) with a
 * fallback to fuzzy area-name matching against the address string.
 * Returns the zone_id, or null if no mapping exists (admin must configure one).
 */
function detectZone(pincode, addressText) {
  if (pincode) {
    const row = db.prepare('SELECT zone_id FROM zone_areas WHERE pincode = ?').get(pincode);
    if (row) return row.zone_id;
  }

  if (addressText) {
    const areas = db.prepare('SELECT zone_id, area_name FROM zone_areas WHERE area_name IS NOT NULL').all();
    const lower = addressText.toLowerCase();
    const match = areas.find(a => a.area_name && lower.includes(a.area_name.toLowerCase()));
    if (match) return match.zone_id;
  }

  return null;
}

module.exports = { detectZone };
