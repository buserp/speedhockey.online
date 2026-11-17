import { Bodies, Body, Composite, Detector, Engine, Query } from 'matter-js';
import { Server, Socket } from 'socket.io';
import { ARENA_HEIGHT, ARENA_WIDTH, MAX_PLAYER_MOVE_DISTANCE, PADDLE_RADIUS, PUCK_RADIUS, TICKRATE_MS, clamp, } from './constants';
import { startPreciseInterval } from './shared';
import { ClientToServerEvents, InterServerEvents, ServerState, ServerToClientEvents, SocketData, SoundEffects, Team, Vector2, } from './types';
import msgpackParser from 'socket.io-msgpack-parser';

const engine = Engine.create({ gravity: { y: 0 } });
const sounds = new Set<SoundEffects>();
const wall_thickness = 50;

const io = new Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>({
  cors: {
    origin: process.env.CORS_ORIGIN,
    methods: ['GET', 'POST'],
  },
  parser: msgpackParser,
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
console.log('running on port 3000...');
io.listen(3000);
