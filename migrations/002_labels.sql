CREATE TABLE labels (
    shipment_id uuid PRIMARY KEY REFERENCES shipments (id) ON DELETE CASCADE,
    format      text        NOT NULL DEFAULT 'zpl',
    content     text        NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE shipments
    ADD COLUMN carrier_label_id text,
    ADD COLUMN tracking_url     text;
