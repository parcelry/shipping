-- Keep what the carrier last told us and whether inventory committed the
-- reservation as separate facts; shipment status is derived from both.
ALTER TABLE shipments
    ADD COLUMN reservation_committed_at timestamptz,
    ADD COLUMN carrier_status           text;

UPDATE shipments
   SET reservation_committed_at = updated_at
 WHERE status IN ('ready_for_pickup', 'shipped', 'in_transit', 'delivered')
   AND reservation_committed_at IS NULL;

-- one row per carrier status per shipment, the poller upserts
DELETE FROM tracking_events a
 USING tracking_events b
 WHERE a.shipment_id = b.shipment_id
   AND a.status = b.status
   AND a.id > b.id;

CREATE UNIQUE INDEX tracking_events_shipment_status_key ON tracking_events (shipment_id, status);
