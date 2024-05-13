CREATE TABLE shipments (
    id              uuid PRIMARY KEY,
    order_id        uuid        NOT NULL,
    customer_id     uuid        NOT NULL,
    status          text        NOT NULL DEFAULT 'pending',
    carrier         text,
    service         text,
    tracking_number text,
    cost_cents      integer,
    currency        text,
    weight_grams    integer     NOT NULL DEFAULT 0,
    ship_to         jsonb       NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    shipped_at      timestamptz,
    delivered_at    timestamptz
);

CREATE UNIQUE INDEX shipments_order_id_key ON shipments (order_id);
CREATE INDEX shipments_customer_id_idx ON shipments (customer_id, created_at DESC);
CREATE INDEX shipments_status_idx ON shipments (status);

CREATE TABLE tracking_events (
    id          bigserial PRIMARY KEY,
    shipment_id uuid        NOT NULL REFERENCES shipments (id) ON DELETE CASCADE,
    status      text        NOT NULL,
    description text        NOT NULL DEFAULT '',
    location    text,
    occurred_at timestamptz NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX tracking_events_shipment_idx ON tracking_events (shipment_id, occurred_at);
