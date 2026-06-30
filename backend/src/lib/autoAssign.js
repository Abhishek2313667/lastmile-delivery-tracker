const db = require('../db');

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Finds the best available agent for an order's pickup zone.
 * Priority:
 *   1. Available agents whose home zone matches the pickup zone, ranked by
 *      haversine distance from pickup if lat/lng is known for both, else first found.
 *   2. If none in-zone, any available agent anywhere (citywide pool), nearest by distance.
 * Returns the agent row, or null if no agent is available at all.
 */
function findNearestAvailableAgent({ pickupZoneId, pickupLat = null, pickupLng = null }) {
  const inZone = db.prepare(
    `SELECT a.*, u.name as agent_name FROM agents a
     JOIN users u ON u.id = a.user_id
     WHERE a.status = 'available' AND a.zone_id = ?`
  ).all(pickupZoneId);

  const pool = inZone.length > 0 ? inZone : db.prepare(
    `SELECT a.*, u.name as agent_name FROM agents a
     JOIN users u ON u.id = a.user_id
     WHERE a.status = 'available'`
  ).all();

  if (pool.length === 0) return null;

  if (pickupLat != null && pickupLng != null) {
    const withDistance = pool
      .filter(a => a.current_lat != null && a.current_lng != null)
      .map(a => ({ ...a, distanceKm: haversineKm(pickupLat, pickupLng, a.current_lat, a.current_lng) }));
    if (withDistance.length > 0) {
      withDistance.sort((a, b) => a.distanceKm - b.distanceKm);
      return withDistance[0];
    }
  }

  return pool[0];
}

module.exports = { findNearestAvailableAgent, haversineKm };
