import { assertNever } from 'assert-never';
import { Socket, io } from 'socket.io-client';
import { ARENA_HEIGHT, ARENA_WIDTH, PADDLE_RADIUS, PUCK_RADIUS, TICKRATE_MS } from './constants.js';
import { startPreciseInterval } from './shared.js';
import { ClientToServerEvents, Player, ServerState, ServerToClientEvents, SoundEffects, Team, Vector2 } from './types.js';
import msgpackParser from 'socket.io-msgpack-parser';

// SHA-256 of the dev server's self-signed cert (DER), injected at build time.
// Browsers won't use a self-signed cert for WebTransport unless its hash is
// pinned via serverCertificateHashes; production uses a trusted cert instead.
// Only used for development.
const certHash = process.env.CERT_HASH;
const sio: Socket<ServerToClientEvents, ClientToServerEvents> = io(process.env.SOCKET_URL as string, {
  parser: msgpackParser,
  // Upgrade to WebTransport when the browser supports it (it's only exposed in
  // secure contexts); otherwise stick with WebSocket.
  transports: typeof WebTransport === 'function' ? ['polling', 'websocket', 'webtransport'] : ['polling', 'websocket'],
  transportOptions: {
    webtransport: {
      ...(certHash
        ? {
            serverCertificateHashes: [
              { algorithm: 'sha-256', value: Uint8Array.from(atob(certHash), (c) => c.charCodeAt(0)) },
            ],
          }
        : {}),
    },
  },
});

const transportLabel = document.getElementById('transport') as HTMLDivElement;
const showTransport = (name: string) => (transportLabel.textContent = name);
showTransport(`connecting to ${process.env.SOCKET_URL}…`);
sio.on('connect_error', (err) => showTransport(`error: ${err.message}`));
sio.on('connect', () => {
  // A new engine is created on each (re)connect, so re-subscribe to upgrades here.
  const engine = sio.io.engine;
  showTransport(engine.transport.name);
  engine.on('upgrade', (transport) => showTransport(transport.name));
});
sio.on('disconnect', () => showTransport('disconnected'));

const canvas = document.getElementById('gameCanvas') as HTMLCanvasElement;
const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;

function resizeCanvas() {
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width * devicePixelRatio));
  const height = Math.max(1, Math.round(rect.height * devicePixelRatio));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  ctx.setTransform(width / ARENA_WIDTH, 0, 0, height / ARENA_HEIGHT, 0, 0);
}
new ResizeObserver(resizeCanvas).observe(canvas);
resizeCanvas();
canvas.addEventListener('click', canvasClickHandler);
canvas.addEventListener('pointermove', canvasPointerHandler);

let serverState: ServerState = {
  puckPos: { x: ARENA_WIDTH / 2, y: ARENA_HEIGHT / 2 },
  players: {},
  redScore: 0,
  bluScore: 0,
};

const pointerPosition: Vector2 = { x: ARENA_WIDTH / 2, y: ARENA_HEIGHT / 2 };
const selectSoundEffect = (sound: SoundEffects): URL => {
  switch (sound) {
    case SoundEffects.PlayerHitsPlayer:
      return new URL('../assets/sounds/Boom.wav', import.meta.url);
    case SoundEffects.PlayerHitsPuck:
      return new URL('../assets/sounds/Blip.wav', import.meta.url);
    case SoundEffects.PlayerHitsWall:
      return new URL('../assets/sounds/Hit.wav', import.meta.url);
    case SoundEffects.PuckHitsWall:
      return new URL('../assets/sounds/Clang.wav', import.meta.url);
    case SoundEffects.ScoreGoal:
      return new URL('../assets/sounds/PowerUp.wav', import.meta.url);
    default:
      assertNever(sound);
  }
};

function main() {
  loadSounds();
  sio.on('updateGameState', (newState: ServerState, sounds: Array<SoundEffects>) => {
    for (const sound of sounds) {
      playSound(sound);
    }
    serverState = newState;
  });
  startPreciseInterval(tick, TICKRATE_MS);
}

// Sounds are played with WebAudio for low latency
const audioCtx = new AudioContext({ latencyHint: 'interactive' });
const soundBuffers = new Map<SoundEffects, AudioBuffer>();

// Browsers create the AudioContext suspended until the user interacts with the
// page (autoplay policy), so resume it on the first gesture.
function unlockAudio() {
  audioCtx.resume().then(() => {
    document.removeEventListener('pointerdown', unlockAudio);
    document.removeEventListener('keydown', unlockAudio);
  });
}
document.addEventListener('pointerdown', unlockAudio);
document.addEventListener('keydown', unlockAudio);

function loadSounds() {
  const sounds = Object.values(SoundEffects).filter((v): v is SoundEffects => typeof v === 'number');
  for (const sound of sounds) {
    fetch(selectSoundEffect(sound))
      .then((res) => res.arrayBuffer())
      .then((data) => audioCtx.decodeAudioData(data))
      .then((buffer) => soundBuffers.set(sound, buffer))
      .catch((err) => console.error('Failed to load sound', SoundEffects[sound], err));
  }
}


function playSound(sound: SoundEffects) {
  const buffer = soundBuffers.get(sound);
  if (buffer === undefined || audioCtx.state !== 'running') {
    return;
  }
  const source = audioCtx.createBufferSource();
  source.buffer = buffer;
  source.connect(audioCtx.destination);
  source.start();
}

function tick() {
  clearCanvas();
  drawBackground();
  const self = extractSelf();
  if (self === undefined) {
    return;
  }
  drawGameplay();
  drawScore();
  if (self.team === Team.SPECTATOR) {
    drawTeamSelect();
  } else {
    sio.volatile.emit('requestPosition', pointerPosition);
  }
}

function drawTeamSelect() {
  const boldFont = 'bold 96px sans-serif';
  const regularFont = '96px sans-serif';
  const redSelected = pointerPosition.x < ARENA_WIDTH / 2;

  ctx.font = redSelected ? boldFont : regularFont;
  ctx.fillStyle = 'red';
  ctx.textAlign = 'left';
  ctx.fillText('JOIN RED', 0, ARENA_HEIGHT / 2);

  ctx.font = redSelected ? regularFont : boldFont;
  ctx.fillStyle = 'blue';
  ctx.textAlign = 'right';
  ctx.fillText('JOIN BLUE', ARENA_WIDTH, ARENA_HEIGHT / 2);
}

function drawBackground() {
  ctx.fillStyle = 'pink';
  ctx.fillRect(0, 0, ARENA_WIDTH / 2, ARENA_HEIGHT);

  ctx.fillStyle = 'lightblue';
  ctx.fillRect(ARENA_WIDTH / 2, 0, ARENA_WIDTH / 2, ARENA_HEIGHT);
}

function drawGameplay() {
  for (const [, player] of Object.entries(serverState.players)) {
    let playerColor = '';
    if (player.team === Team.RED) {
      playerColor = 'red';
    } else if (player.team === Team.BLU) {
      playerColor = 'blue';
    } else {
      continue;
    }
    drawCircle(player.position.x, player.position.y, PADDLE_RADIUS, playerColor);
  }
  drawCircle(serverState.puckPos.x, serverState.puckPos.y, PUCK_RADIUS, 'black');
}

function drawCircle(x: number, y: number, radius: number, color: string) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 2 * Math.PI);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = 'black';
  ctx.stroke();
}

function drawScore() {
  ctx.font = '48px sans-serif';
  ctx.textAlign = 'center';

  ctx.fillStyle = 'red';
  ctx.fillText(`${serverState.redScore}`, ARENA_WIDTH * (1 / 4), ARENA_HEIGHT / 4);

  ctx.fillStyle = 'blue';
  ctx.fillText(`${serverState.bluScore}`, ARENA_WIDTH * (3 / 4), ARENA_HEIGHT / 4);
}

function clearCanvas() {
  ctx.clearRect(0, 0, ARENA_WIDTH, ARENA_HEIGHT);
}

function extractSelf(): Player | undefined {
  for (const [id, player] of Object.entries(serverState.players)) {
    if (id === sio.id) {
      return player;
    }
  }
}

function canvasClickHandler(event: PointerEvent) {
  const self = extractSelf();
  if (self === undefined || self.team !== Team.SPECTATOR) {
    return;
  }
  const { x } = canvasCoordinates(event);
  if (x < ARENA_WIDTH / 2) {
    sio.emit('joinTeam', Team.RED, pointerPosition);
  } else {
    sio.emit('joinTeam', Team.BLU, pointerPosition);
  }
}

function canvasPointerHandler(event: PointerEvent) {
  const { x, y } = canvasCoordinates(event);
  pointerPosition.x = x;
  pointerPosition.y = y;
}

function canvasCoordinates(event: PointerEvent): Vector2 {
  // Convert from CSS pixels on the scaled canvas to arena coordinates
  const rect = canvas.getBoundingClientRect();
  const x = ((event.clientX - rect.left) * ARENA_WIDTH) / rect.width;
  const y = ((event.clientY - rect.top) * ARENA_HEIGHT) / rect.height;
  return { x, y };
}

main();
