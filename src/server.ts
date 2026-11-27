import Matter from 'matter-js';
import { Server, Socket } from 'socket.io';
import { ARENA_HEIGHT, ARENA_WIDTH, MAX_PLAYER_MOVE_DISTANCE, PADDLE_RADIUS, PUCK_RADIUS, TICKRATE_MS, clamp, } from './constants.js';
import { startPreciseInterval } from './shared.js';
import { ClientToServerEvents, InterServerEvents, ServerState, ServerToClientEvents, SocketData, SoundEffects, Team, Vector2, } from './types.js';
import msgpackParser from 'socket.io-msgpack-parser';
import { readFileSync, watchFile } from 'node:fs';
import { createServer, type Server as HttpsServer } from 'node:https';
import { setTimeout as sleep } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';
import { Http3Server } from '@fails-components/webtransport';

const { Bodies, Body, Composite, Detector, Engine, Query } = Matter;
type Body = Matter.Body;

type Tls = { cert: string; key: string };

const port = Number(process.env.PORT ?? 3000);

const tlsPaths = process.env.TLS_CERT && process.env.TLS_KEY ? { cert: process.env.TLS_CERT, key: process.env.TLS_KEY } : undefined;
function readTls(paths: Tls): Tls {
  return { cert: readFileSync(paths.cert, 'utf8'), key: readFileSync(paths.key, 'utf8') };
}
let tls: Tls | undefined;
if (tlsPaths) {
  try {
    tls = readTls(tlsPaths);
  } catch (err) {
    console.error('Could not read TLS cert/key, WebTransport disabled:', err);
  }
}

const engine = Engine.create({ gravity: { y: 0 } });
const sounds = new Set<SoundEffects>();
const wall_thickness = 50;

const io = new Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>({
  cors: {
    origin: process.env.CORS_ORIGIN,
    methods: ['GET', 'POST'],
  },
  parser: msgpackParser,
  transports: tls ? ['polling', 'websocket', 'webtransport'] : ['polling', 'websocket'],
});

let puck = Bodies.circle(ARENA_WIDTH / 2, ARENA_HEIGHT / 2, PUCK_RADIUS, {
  friction: 0,
  frictionAir: 0.0075,
  restitution: 1.0,
  mass: 20.0,
  collisionFilter: {
    mask: 0b1,
  },
});

const ground = Bodies.rectangle(ARENA_WIDTH / 2, ARENA_HEIGHT + wall_thickness / 2, ARENA_WIDTH, wall_thickness, {
  isStatic: true,
});
const ceiling = Bodies.rectangle(ARENA_WIDTH / 2, -wall_thickness / 2, ARENA_WIDTH, wall_thickness, { isStatic: true });
const walls = [ground, ceiling];

Composite.add(engine.world, [puck, ...walls]);

let playerBodies: { [id: string]: Body } = {};

let state: ServerState = {
  puckPos: puck.position,
  players: {},
  redScore: 0,
  bluScore: 0,
};

io.on('connect', (socket: Socket<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>) => {
  state.players[socket.id] = {
    position: { x: ARENA_WIDTH / 2, y: ARENA_HEIGHT / 2 },
    team: Team.SPECTATOR,
  };
  console.log(socket.id + ' connected');

  const playerBody = Bodies.circle(ARENA_WIDTH / 2, ARENA_HEIGHT / 2, PADDLE_RADIUS, {
    isStatic: false,
    mass: 50.0,
    collisionFilter: {
      mask: 0b0,
    },
  });
  playerBodies[socket.id] = playerBody;
  Composite.add(engine.world, playerBody);

  socket.on('joinTeam', (team: Team, pos: Vector2) => {
    if (team == Team.SPECTATOR) {
      playerBody.collisionFilter.mask = 0b0;
    } else {
      playerBody.collisionFilter.mask = 0b1;
    }
    state.players[socket.id].team = team;
    Body.setPosition(playerBody, pos);
  });

  socket.on('requestPosition', (pos: Vector2) => {
    if (state.players[socket.id].team == Team.SPECTATOR) {
      return;
    }
    pos.x = clamp(pos.x, 0, ARENA_WIDTH);
    pos.y = clamp(pos.y, 0, ARENA_HEIGHT);
    const deltaX = pos.x - playerBody.position.x;
    const deltaY = pos.y - playerBody.position.y;
    const distance = Math.sqrt(deltaX ** 2 + deltaY ** 2);

    let delta = {
      x: deltaX,
      y: deltaY,
    };

    if (distance > MAX_PLAYER_MOVE_DISTANCE) {
      const directionX = deltaX / distance;
      const directionY = deltaY / distance;
      const newX = directionX * MAX_PLAYER_MOVE_DISTANCE;
      const newY = directionY * MAX_PLAYER_MOVE_DISTANCE;

      delta = {
        x: newX,
        y: newY,
      };
    }
    Body.setVelocity(playerBody, delta);
  });

  socket.on('disconnect', (_) => {
    delete state.players[socket.id];
    Composite.remove(engine.world, playerBodies[socket.id]);
    delete playerBodies[socket.id];
    console.log(socket.id + ' disconnected');
  });
});

function resetPuck() {
  Body.setPosition(puck, {
    x: ARENA_WIDTH / 2,
    y: Math.random() * ARENA_HEIGHT,
  });
  Body.setVelocity(puck, { x: 0, y: 0 });
  Body.setAngularSpeed(puck, 0);
}

function tick() {
  sounds.clear();
  // TODO: refactor this nonsense
  const oldPuckCollisions = Query.collides(puck, Object.values(playerBodies));
  const oldPuckWallCollisions = Query.collides(puck, walls);
  const oldPlayerCollisions = Detector.collisions(Detector.create({ bodies: Object.values(playerBodies) }));
  const oldPlayerCeilingCollisions = Query.collides(ceiling, Object.values(playerBodies));
  const oldPlayerGroundCollisions = Query.collides(ground, Object.values(playerBodies));
  Engine.update(engine, TICKRATE_MS);
  const newPuckCollisions = Query.collides(puck, Object.values(playerBodies));
  const newPuckWallCollisions = Query.collides(puck, walls);
  const newPlayerCollisions = Detector.collisions(Detector.create({ bodies: Object.values(playerBodies) }));
  const newPlayerCeilingCollisions = Query.collides(ceiling, Object.values(playerBodies));
  const newPlayerGroundCollisions = Query.collides(ground, Object.values(playerBodies));
  if (newPuckCollisions.length > oldPuckCollisions.length) {
    sounds.add(SoundEffects.PlayerHitsPuck);
  }
  if (newPuckWallCollisions.length > oldPuckWallCollisions.length) {
    sounds.add(SoundEffects.PuckHitsWall);
  }
  if (newPlayerCollisions.length > oldPlayerCollisions.length) {
    sounds.add(SoundEffects.PlayerHitsPlayer);
  }
  if (
    newPlayerCeilingCollisions.length > oldPlayerCeilingCollisions.length ||
    newPlayerGroundCollisions.length > oldPlayerGroundCollisions.length
  ) {
    sounds.add(SoundEffects.PlayerHitsWall);
  }
  if (puck.position.x < 0) {
    resetPuck();
    state.bluScore += 1;
    sounds.add(SoundEffects.ScoreGoal);
  }
  if (puck.position.x > ARENA_WIDTH) {
    resetPuck();
    state.redScore += 1;
    sounds.add(SoundEffects.ScoreGoal);
  }
  puck.position.y = clamp(puck.position.y, 0, ARENA_HEIGHT);
  state.puckPos = puck.position;
  for (const id in playerBodies) {
    const playerBody = playerBodies[id];
    state.players[id].position = playerBody.position;
  }
  io.volatile.emit('updateGameState', state, [...sounds.keys()]);
}

setInterval(tick, TICKRATE_MS);

process.on('SIGINT', () => {
  console.log('\nStopping...');
  process.exit(0);
});
// engine.io closes every WebTransport session if any middleware is registered,
// and the `cors` option registers one (HTTP polling still needs it, since the
// page and the socket server are on different origins). CORS doesn't apply to
// WebTransport, so hide the middlewares during engine.io's check, which runs
// synchronously at the start of onWebTransportSession.
// See https://github.com/fails-components/webtransport/issues/448
function acceptWebTransportSession(session: Parameters<typeof io.engine.onWebTransportSession>[0]) {
  const engine = io.engine as unknown as { middlewares: unknown[] };
  const middlewares = engine.middlewares;
  engine.middlewares = [];
  try {
    io.engine.onWebTransportSession(session);
  } finally {
    engine.middlewares = middlewares;
  }
}

function startWebTransport({ cert, key }: Tls): Http3Server {
  // HTTP/3 runs over UDP, so it can share the port number with the TCP server.
  const h3Server = new Http3Server({
    port,
    host: '0.0.0.0',
    secret: randomBytes(32).toString('hex'),
    cert,
    privKey: key,
  });
  // The native server only matches a session's :path exactly, query string
  // included, but socket.io connects to /socket.io/?EIO=4&transport=webtransport.
  // Match on the path prefix ourselves and route to the /socket.io/ stream.
  h3Server.setRequestCallback(async ({ header }: { header: Record<string, string> }) => {
    const path = header[':path'] ?? '';
    return path.startsWith('/socket.io/') ? { status: 200, path: '/socket.io/' } : { status: 404, path };
  });
  h3Server.startServer();
  acceptSessions(h3Server).catch((err) => console.error('WebTransport server failed:', err));
  return h3Server;
}

async function acceptSessions(h3Server: Http3Server) {
  const reader = h3Server.sessionStream('/socket.io/').getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    acceptWebTransportSession(value);
  }
}

// Reload certs when they change on disk (e.g. Caddy renewing them). The HTTP/3
// server can't swap certs while running, so it's restarted; open WebTransport
// sessions drop and the clients reconnect.
function watchCerts(paths: Tls, httpsServer: HttpsServer | undefined, h3Server: Http3Server) {
  let reloading = false;
  watchFile(paths.cert, { interval: 60_000 }, async (curr, prev) => {
    if (curr.mtimeMs === prev.mtimeMs || reloading) return;
    reloading = true;
    try {
      // Give the renewer time to finish writing both the cert and the key.
      await sleep(5_000);
      const next = readTls(paths);
      httpsServer?.setSecureContext(next);
      h3Server.stopServer();
      await h3Server.closed;
      h3Server = startWebTransport(next);
      console.log('TLS certificate reloaded');
    } catch (err) {
      console.error('Failed to reload TLS certificate:', err);
    } finally {
      reloading = false;
    }
  });
}

let httpsServer: HttpsServer | undefined;
if (tls) {
  httpsServer = createServer(tls);
  io.attach(httpsServer);
  httpsServer.listen(port);
} else {
  io.listen(port);
}
if (tls && tlsPaths) {
  watchCerts(tlsPaths, httpsServer, startWebTransport(tls));
}
console.log(
  `running on port ${port} (${httpsServer ? 'https' : 'http'})` +
    (tls ? `, webtransport on udp ${port}` : '') +
    '...',
);
