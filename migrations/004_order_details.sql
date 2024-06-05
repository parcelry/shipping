ALTER TABLE shipments
    ADD COLUMN order_number   text,
    ADD COLUMN reservation_id uuid,
    ADD COLUMN warehouse_code text,
    ADD COLUMN service_level  text NOT NULL DEFAULT 'standard',
    ADD COLUMN lines          jsonb NOT NULL DEFAULT '[]'::jsonb;
