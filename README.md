# PartyHub — Game Service

Node.js + TypeScript real-time game engine for **PartyHub**, handling live Socket.IO gameplay, multi-replica state synchronization via Redis, and publishing completed game events to RabbitMQ.

## Tech Stack

- **Runtime:** Node.js 22 + TypeScript
- **Real-Time Transport:** Socket.IO WebSockets (`/ws`) + REST (`/api/games`)
- **State & Scaling:** Redis (`redis:6379` — game state, Socket.IO Redis adapter, distributed timer locks)
- **Messaging:** RabbitMQ via `@partyhub/events#v1.0.0` (`game.finished` publisher)
- **Auth:** Keycloak JWKS JWT validation (RS256)

## Service Responsibilities

- Run real-time party game loops (Trivia, Most Likely To) over WebSockets (`/ws`).
- Support reconnection with state-snapshot recovery and horizontal scaling across multiple K3s replicas using Redis pub/sub and distributed locks.
- Fetch user-created question packs from `content-service` (with local fallback).
- Publish `game.finished` events to the `partyhub.events` RabbitMQ exchange when a match ends.
- Expose `GET /health` for Kubernetes liveness and readiness probes.

## Published Events

| Exchange | Routing Key | Description |
| :--- | :--- | :--- |
| `partyhub.events` | `game.finished` | Emitted when a game completes (`gameId`, `roomCode`, `gameType`, `players`, `startedAt`, `finishedAt`) |

## Environment Variables

| Variable | Description | Local Default |
| :--- | :--- | :--- |
| `PORT` | HTTP / WebSocket server port | `3003` |
| `REDIS_URL` | Redis connection string | `redis://localhost:6379` |
| `RABBITMQ_URL` | RabbitMQ AMQP URL (injected via K8s Secret in K3s) | `amqp://partyhub:password@localhost:5672` |
| `CONTENT_SERVICE_URL` | Internal URL for `content-service` | `http://localhost:3004` |
| `KEYCLOAK_ISSUER` | Keycloak realm issuer URL | `http://localhost:8080/realms/partyhub` |
| `KEYCLOAK_JWKS_URL` | Keycloak JWKS endpoint | `http://localhost:8080/realms/partyhub/protocol/openid-connect/certs` |

## Local Development

Requires local Redis, RabbitMQ, and Keycloak running via [`Infrastructure/deploy/local`](https://github.com/M7011E-PartyHub/Infrastructure/tree/main/deploy/local) (`docker compose up -d`).

```bash
cp .env.example .env
npm ci
npm run dev
npm test
```

## CI/CD & Deployment

Merging to `main` triggers `.github/workflows/ci.yml`, which calls `M7011E-PartyHub/Infrastructure/.github/workflows/service-ci.yml@main`:
1. Runs `npm ci` and `npm test`.
2. Builds and pushes `ghcr.io/m7011e-partyhub/game-service:<sha>`.
3. Bumps `image.tag` in `Infrastructure/values/game-service.yaml`.
4. **Argo CD** automatically syncs the release to the `partyhub` namespace on K3s.
