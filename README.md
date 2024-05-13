# shipping

Shipping service of the Parcelry fulfilment platform: shipments, carrier labels
and tracking.

## Development

```sh
nvm use
npm ci
docker compose -f docker-compose.dev.yml up -d
npm run build
npm run migrate
npm start
```

Configuration is read from the environment, see `.env.example`.
