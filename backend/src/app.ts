import { randomInt, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import {
  createDeck,
  deal,
  gameConfig,
  PLAYER_COUNTS,
  RULES_VERSION,
  shuffle,
  teamAt,
} from '@tractor/rules';
import { previewRequestSchema, previewResponseSchema } from '@tractor/protocol';
import { registerPracticeRoutes } from './practice-routes.js';
import { registerRoundRoutes } from './round-routes.js';
import { registerBotRoutes } from './bot-routes.js';
import type { RoomRepository } from './room-repository.js';
import type { Room } from './room-routes.js';
import { registerRoomRoutes } from './room-routes.js';
import { roomPersistenceMode } from './room-storage.js';
import type { BotPolicy } from './bot-policy.js';
import type { LanguageModelClient } from './language-model.js';
import { startSoloBackupServer } from './solo-backup.js';

export function buildApp(
  options: {
    logger?: boolean;
    botPolicy?: BotPolicy;
    languageModel?: LanguageModelClient;
    pickIndex?: (maximum: number) => number;
    now?: () => number;
    saveDirectory?: string;
    databaseUrl?: string;
    sqlitePath?: string;
    roomRepository?: RoomRepository<Room>;
    soloBackup?: { socketPath: string; directory: string };
  } = {},
) {
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 4096 });
  const pickIndex = options.pickIndex ?? randomInt;
  const persistenceMode = roomPersistenceMode(options);

  app.addHook('onSend', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
  });

  app.get('/api/health', async () => ({
    status: 'ok',
    rulesVersion: RULES_VERSION,
    multiplayerPersistence: persistenceMode,
  }));
  app.get('/api/config', async () => ({
    rulesVersion: RULES_VERSION,
    modes: PLAYER_COUNTS.map(gameConfig),
    capabilities: {
      practicePreview: true,
      practiceTricks: true,
      multiplayer: true,
      multiplayerPersistence: persistenceMode,
    },
  }));

  registerPracticeRoutes(app);
  registerRoundRoutes(app, options);
  const captureSolo = registerBotRoutes(app, options);
  registerRoomRoutes(app, options);
  if (options.soloBackup) {
    const { socketPath, directory } = options.soloBackup;
    let backup: Awaited<ReturnType<typeof startSoloBackupServer>> | undefined;
    app.addHook('onReady', async () => {
      backup = await startSoloBackupServer(socketPath, directory, captureSolo);
    });
    app.addHook('onClose', async () => {
      await backup?.close();
    });
  }

  // Stateless practice deal, not a live match. No endpoint exposes the other hands.
  app.post('/api/practice-preview', async (request, reply) => {
    const parsed = previewRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        code: 'INVALID_SETTINGS',
        message: 'Choose a supported player count, level, and trump suit.',
      });
    }
    const settings = parsed.data;
    const { hands, kitty } = deal(
      shuffle(createDeck(settings.playerCount), pickIndex),
      settings.playerCount,
    );
    return previewResponseSchema.parse({
      kind: 'practice-preview',
      id: randomUUID(),
      rulesVersion: RULES_VERSION,
      settings,
      viewerSeat: 0,
      hand: hands[0],
      seats: hands.map((hand, seat) => ({
        seat,
        team: teamAt(seat),
        cardCount: hand.length,
      })),
      kittyCount: kitty.length,
    });
  });

  app.setErrorHandler((error, request, reply) => {
    const statusCode =
      error instanceof Error &&
      'statusCode' in error &&
      typeof error.statusCode === 'number'
        ? error.statusCode
        : 500;
    const status = statusCode >= 400 && statusCode < 500 ? statusCode : 500;
    if (status === 500) request.log.error({ err: error }, 'Request failed');
    void reply.code(status).send({
      code: status === 500 ? 'INTERNAL_ERROR' : 'INVALID_REQUEST',
      message:
        status === 500
          ? 'Something went wrong. Please try again.'
          : 'The request could not be accepted.',
    });
  });
  return app;
}
