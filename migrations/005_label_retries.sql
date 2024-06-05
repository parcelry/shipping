ALTER TABLE shipments
    ADD COLUMN label_attempts  integer NOT NULL DEFAULT 0,
    ADD COLUMN last_error      text,
    ADD COLUMN next_attempt_at timestamptz;

CREATE INDEX shipments_label_retry_idx ON shipments (next_attempt_at) WHERE status = 'pending';
