import http from 'http';
import express from 'express';
import cors from 'cors';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yamljs';
import path from 'path';
import { config } from './config';
import { redis } from './lib/redis';
import { requireAuth } from './middleware/auth';
import { setupSocketServer } from './ws/socket';
import { registerEngine } from './engine/registry';
import { TriviaEngine } from './engine/trivia/triviaEngine';

const app = express();
app.use(cors());
app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'game-service' });
});

app.get('/ready', async (_req, res) => {
  try {
    await redis.ping();
    res.json({ status: 'ok', service: 'game-service' });
  } catch (err) {
    console.error('Readiness check failed:', err);
    res.status(503).json({ status: 'error', redis: 'unreachable' });
  }
});

const swaggerDoc = YAML.load(path.join(__dirname, '../openapi.yaml'));
app.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerDoc));

// Temporary test route to verify Stage 1 auth
app.get('/api/games/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

registerEngine(new TriviaEngine());

const httpServer = http.createServer(app);
setupSocketServer(httpServer);

httpServer.listen(config.port, () => {
  console.log(`game-service listening on port ${config.port}`);
});