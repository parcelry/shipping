# shipping

Shipping service of the Parcelry fulfilment platform. It turns confirmed orders
into shipments: picks a carrier, buys the label, follows the parcel and tells
the rest of the platform what happened.

One image, four processes:

| process | command | port |
|---|---|---|
| API | `node dist/server.js` | 3000 |
| worker (event consumer + jobs) | `node dist/worker.js` | 3001 (probes only) |
| migrations | `node dist/migrate.js` | – |
| carrier-sandbox | `node dist/sandbox/server.js` | 3900 |

## How a shipment moves

```
order.confirmed ──> pending ──label bought──> label_created ──reservation.committed──> ready_for_pickup
                       │                                                                    │ carrier: picked_up
                       │ 5 failed label purchases                                           v
                       v                                              shipped ──> in_transit ──> delivered
                   exception
```

- `order.confirmed`: the worker fetches the order from core-api, asks inventory
  for SKU weights (500 g per unit if unknown), rate-shops, buys the label and
  publishes `shipment.created`. The reservation and warehouse come from
  core-api's order; an order that is `cancelled` or `on_hold` there gets no
  shipment. When the order is confirmed again with another reservation, a
  shipment still waiting for `reservation.committed` takes the new
  reservation and publishes `shipment.created` again.
- `reservation.committed`: the stock left the shelf, the shipment becomes
  `ready_for_pickup`.
- The tracking poller asks the carrier every `TRACKING_POLL_SECONDS` and
  publishes `shipment.shipped` and `shipment.delivered`.
- `order.cancelled` (or `POST /v1/shipments/{id}/void`) voids the label as long
  as the carrier has not picked the parcel up; publishes `shipment.voided`.

Outgoing events are written to an `outbox` table in the same transaction as
the state change and published by the worker.

## API

JSON bodies on `/v1` are camelCase.

| | |
|---|---|
| `GET /v1/shipments?status=&orderId=&limit=&offset=` | list, scoped to the caller's customer |
| `GET /v1/shipments/{id}` | one shipment |
| `GET /v1/shipments/{id}/label` | ZPL label, `text/plain` |
| `GET /v1/shipments/{id}/tracking` | stored tracking events |
| `POST /v1/shipments/{id}/void` | staff only; 409 once shipped |
| `GET /v1/carriers` | enabled carriers and their services |
| `GET /internal/shipments?order_id=` | service token; shipments of an order |
| `POST /internal/rates/quote` | service token; cheapest rate for an address |
| `GET /healthz`, `GET /readyz` | probes |

`/v1` needs a user JWT from core-api (`Authorization: Bearer …`), `/internal`
a service JWT with `aud: shipping`.

## Configuration

| variable | default | |
|---|---|---|
| `DATABASE_URL` | – | Postgres connection string |
| `AMQP_URL` | `amqp://guest:guest@localhost:5672/` | RabbitMQ |
| `JWT_SECRET` | – | verifies user tokens issued by core-api |
| `SERVICE_AUTH_SECRET` | – | signs/verifies service-to-service tokens |
| `CORE_API_URL` | `http://core-api:8000` | |
| `INVENTORY_URL` | `http://inventory:8080` | |
| `CARRIER_API_URL` | `http://carrier-sandbox:3900` | carrier API base URL |
| `CARRIER_SANDBOX_API_KEY` | – | sent as `X-Carrier-Key` |
| `PORT` | `3000` | API port |
| `TRACKING_POLL_SECONDS` | `10` | |
| `LABEL_RETRY_SECONDS` | `30` | backoff unit for failed label purchases |
| `LOG_LEVEL` | `info` | |

carrier-sandbox:

| variable | default | |
|---|---|---|
| `SANDBOX_PORT` | `3900` | |
| `SANDBOX_API_KEY` | – | expected `X-Carrier-Key` |
| `SANDBOX_PICKUP_SECONDS` | `15` | seconds after label purchase |
| `SANDBOX_TRANSIT_SECONDS` | `45` | |
| `SANDBOX_DELIVERY_SECONDS` | `120` | |

## Development

```sh
nvm use
npm ci
docker compose -f docker-compose.dev.yml up -d
cp .env.example .env        # then export it: set -a; . ./.env; set +a
npm run build
npm run migrate
npm start                   # API
npm run start:worker        # worker
npm run start:sandbox       # carrier-sandbox
```

### Tests

```sh
npm test                    # unit tests
TEST_DATABASE_URL=postgresql://shipping:shipping@localhost:5433/shipping_test npm test   # + integration
```

Integration tests are skipped when `TEST_DATABASE_URL` is not set.

## Carriers

Carriers sit behind the `CarrierAdapter` interface in `src/carriers`. The
`sandbox` adapter talks to carrier-sandbox, which simulates two carriers
(`northwind`, `velo`). Rate shopping takes the cheapest rate that meets the
order's service level; a customer's preferred carrier wins if it can serve the
shipment.

## Releasing

Tag `vX.Y.Z` on `main`. CI builds `ghcr.io/parcelry/shipping:X.Y.Z`; every push
to `main` also publishes `main` and `sha-<short sha>`.
