# Changelog

## 1.19.1
- A shipment uses the reservation core-api has for the order, not the one in a late `order.confirmed`.
- An order confirmed again with a new reservation publishes `shipment.created` again while the shipment waits for `reservation.committed`. Such a shipment no longer stays in `label_created`.
- No shipment for an order that is `on_hold` in core-api.

## 1.19.0
- Rate shopping honours the customer's preferred carrier.
- `GET /v1/carriers`.
- The worker exits when a broker channel closes, not only when the connection drops.

## 1.18.0
- Shipment status is derived from the carrier status and the reservation commit, whichever arrives first. A parcel the carrier scanned before `reservation.committed` arrived no longer stays in `label_created`.

## 1.17.0
- carrier-sandbox rejects parcels over 30 kg.

## 1.16.0
- The worker serves `/healthz` and `/readyz` on `WORKER_HEALTH_PORT` (3001).

## 1.15.0
- The image runs as a numeric non-root user.

## 1.14.0
- `LABEL_RETRY_SECONDS` sets the backoff for failed label purchases.

## 1.13.0
- Dependency and CI action updates.

## 1.12.0
- Integration tests cover the whole shipment workflow.

## 1.11.0
- Tracking poll interval is back to 10 seconds by default.

## 1.10.0
- carrier-sandbox: `SANDBOX_LABEL_FAILURE_RATE` and a plain-text tracking page.
- Tracking is polled every 5 seconds by default.

## 1.9.0
- `CARRIER_SANDBOX_URL` replaces `CARRIER_API_URL`.

## 1.8.0
- carrier-sandbox lives in this repository and ships in the same image (`node dist/sandbox/server.js`).

## 1.7.0
- Hourly cleanup of published outbox rows and old processed event ids.

## 1.6.0
- Runs on Node 20.
- Dependency updates.

## 1.5.0
- Voiding a label the carrier no longer knows counts as voided.

## 1.4.0
- FastFreight adapter, behind `FASTFREIGHT_ENABLED`.

## 1.3.0
- Authorization and carrier key headers are redacted in logs.

## 1.2.0
- List page size is capped at 200.

## 1.1.0
- Malformed request bodies get the platform error shape.

## 1.0.0
- First production release.
