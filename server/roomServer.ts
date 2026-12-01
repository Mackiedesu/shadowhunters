import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import {
  autoActOnTimeout,
  createInitialGameState,
} from '../src/engine/gameEngine.ts';
import {
  applyClientAction,
  getExpectedHumanActorId,
  isBotTurnOrPending,
  stepAI,
} from '../src/engine/actionHandler.ts';
import type { ClientAction } from '../src/engine/actionHandler.ts';
import type { CharacterDef, GameState } from '../src/types/game.ts';

interface Seat {
  clientId: string;
  sessionId?: string;
  playerName: string;
  disconnectTimer?: ReturnType<typeof setTimeout> | null;
}

interface Room {
  code: string;
  name: string;
  maxPlayers: number;
  hostClientId: string;
  status: 'waiting' | 'playing' | 'finished';
  seats: Seat[];
  spectators: Set<string>;
  gameState: GameState | null;
  timerSeconds: number | null;
  lastTimerKey: string;
  aiTimer: ReturnType<typeof setTimeout> | null;
  countdownInterval: ReturnType<typeof setInterval> | null;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '../dist');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
};

const PORT = Number(process.env.PORT || process.env.ROOM_PORT || 5174);

const httpServer = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }

  if (!fs.existsSync(DIST_DIR)) {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('Shadow Hunters WebSocket Server (run npm run build to serve frontend)');
    return;
  }

  let filePath = path.join(DIST_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!filePath.startsWith(DIST_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  const cacheControl =
    urlPath.startsWith('/assets/') && ext !== '.html'
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': cacheControl,
  });
  fs.createReadStream(filePath).pipe(res);
});

const wss = new WebSocketServer({ server: httpServer });

const clients = new Map<
  string,
  { ws: WebSocket; roomCode: string | null; sessionId?: string; savedPlayerName?: string }
>();
const rooms = new Map<string, Room>();

function pickSeatPlayerName(room: Room | null, preferredName?: string): string {
  const base = String(preferredName || '').trim().slice(0, 16);
  const isTaken = (candidate: string) =>
    Boolean(room?.seats.some((s) => s.playerName.toLowerCase() === candidate.toLowerCase()));

  if (base) {
    if (!isTaken(base)) return base;
    for (let suffix = 2; suffix <= 9; suffix++) {
      const tag = ` (${suffix})`;
      const candidate = `${base.slice(0, 16 - tag.length).trimEnd()}${tag}`;
      if (!isTaken(candidate)) return candidate;
    }
  }

  let num = 1;
  while (isTaken(`Player ${num}`)) {
    num++;
  }
  return `Player ${num}`;
}

let idSeq = 1;
function makeClientId(): string {
  return `c_${Date.now().toString(36)}_${idSeq++}`;
}

function makeRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? makeRoomCode() : code;
}

const HIDDEN_CHARACTER: CharacterDef = {
  id: 'hidden',
  name: 'Hidden',
  faction: 'Neutral',
  maxHp: 12,
  isExpansion: false,
  winCondition: '',
  abilityName: '',
  abilityDescription: '',
};

function maskPrivatePending(
  state: GameState,
  myId: string | null
): GameState['pending'] {
  const p = state.pending;
  if (!p) return null;
  if (p.type === 'hermit_response') {
    const canSee = myId !== null && (p.fromPlayerId === myId || p.targetPlayerId === myId);
    if (!canSee) {
      return {
        ...p,
        card: {
          ...p.card,
          id: 'hidden',
          name: 'Hermit Card',
          description: '',
        },
      };
    }
  }
  if (p.type === 'resolve_card_target' && p.card.deck === 'hermit') {
    const canSee = myId !== null && p.playerId === myId;
    if (!canSee) {
      return {
        ...p,
        card: {
          ...p.card,
          id: 'hidden',
          name: 'Hermit Card',
          description: '',
        },
      };
    }
  }
  return p;
}

function sanitizeGameStateForPlayer(state: GameState, myPlayerIndex: number | null): GameState {
  const myId = myPlayerIndex !== null ? `p_${myPlayerIndex}` : null;
  const current = state.players[state.currentPlayerIndex];
  const isHermitDrawer =
    myId !== null &&
    (state.lastDrawnByPlayerId ? state.lastDrawnByPlayerId === myId : current?.id === myId);
  const isHermitReceiver =
    myId !== null &&
    state.pending?.type === 'hermit_response' &&
    state.pending.targetPlayerId === myId;
  const hideHermitBanner =
    state.lastDrawnCard?.deck === 'hermit' && !isHermitDrawer && !isHermitReceiver;

  return {
    ...state,
    pending: maskPrivatePending(state, myId),
    lastDrawnCard: hideHermitBanner ? null : state.lastDrawnCard,
    lastDrawnByPlayerId: hideHermitBanner ? null : state.lastDrawnByPlayerId,
    logs: state.logs.map((entry) => {
      const canSeeFull = !entry.visibleTo || (myId !== null && entry.visibleTo.includes(myId));
      return {
        id: entry.id,
        turn: entry.turn,
        tone: entry.tone,
        text: canSeeFull ? entry.text : entry.publicText || entry.text,
      };
    }),
    players: state.players.map((p, idx) => {
      const canSee = (myPlayerIndex !== null && idx === myPlayerIndex) || p.revealed || !p.alive;
      return {
        ...p,
        character: canSee ? p.character : HIDDEN_CHARACTER,
        knownIdentities: myPlayerIndex !== null && idx === myPlayerIndex ? p.knownIdentities : {},
      };
    }),
  };
}

function send(ws: WebSocket, payload: unknown) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastRoomsList() {
  const list = Array.from(rooms.values()).map((r) => ({
    code: r.code,
    name: r.name,
    maxPlayers: r.maxPlayers,
    humanCount: r.seats.length,
    spectatorCount: r.spectators.size,
    status: r.status,
  }));
  for (const c of clients.values()) {
    send(c.ws, { type: 'rooms_list', rooms: list });
  }
}

function broadcastRoomState(room: Room) {
  const safeSeats = room.seats.map((s) => ({
    clientId: s.clientId,
    playerName: s.playerName,
  }));
  const roomPayload = {
    code: room.code,
    name: room.name,
    maxPlayers: room.maxPlayers,
    hostClientId: room.hostClientId,
    status: room.status,
    seats: safeSeats,
    spectatorCount: room.spectators.size,
  };
  room.seats.forEach((seat, idx) => {
    const client = clients.get(seat.clientId);
    if (!client) return;
    send(client.ws, {
      type: 'room_state',
      room: roomPayload,
      yourPlayerIndex: idx,
      yourClientId: seat.clientId,
      isSpectator: false,
      gameState: room.gameState ? sanitizeGameStateForPlayer(room.gameState, idx) : null,
      timerSeconds: room.timerSeconds,
    });
  });

  const spectatorGameState = room.gameState
    ? sanitizeGameStateForPlayer(room.gameState, null)
    : null;
  for (const specClientId of room.spectators) {
    const client = clients.get(specClientId);
    if (!client) continue;
    send(client.ws, {
      type: 'room_state',
      room: roomPayload,
      yourPlayerIndex: null,
      yourClientId: specClientId,
      isSpectator: true,
      gameState: spectatorGameState,
      timerSeconds: room.timerSeconds,
    });
  }
}

function clearRoomTimers(room: Room) {
  if (room.aiTimer) {
    clearTimeout(room.aiTimer);
    room.aiTimer = null;
  }
  if (room.countdownInterval) {
    clearInterval(room.countdownInterval);
    room.countdownInterval = null;
  }
}

function syncRoomLoop(room: Room) {
  if (!room.gameState) return;
  if (room.gameState.phase === 'game_over') {
    room.status = 'finished';
    room.timerSeconds = null;
    clearRoomTimers(room);
    broadcastRoomState(room);
    broadcastRoomsList();
    return;
  }

  // Schedule AI step if needed (2s delay)
  if (isBotTurnOrPending(room.gameState)) {
    room.timerSeconds = null;
    if (room.countdownInterval) {
      clearInterval(room.countdownInterval);
      room.countdownInterval = null;
    }
    if (!room.aiTimer) {
      room.aiTimer = setTimeout(() => {
        room.aiTimer = null;
        if (!room.gameState) return;
        room.gameState = stepAI(room.gameState);
        broadcastRoomState(room);
        syncRoomLoop(room);
      }, 2000);
    }
    return;
  }

  // Human action: 90s countdown
  const s = room.gameState;
  const key = `${s.turnNumber}:${s.currentPlayerIndex}:${s.phase}:${s.hasMoved}:${s.hasUsedArea}:${s.hasAttacked}:${s.pending?.type || 'none'}`;
  if (room.lastTimerKey !== key) {
    room.lastTimerKey = key;
    room.timerSeconds = 90;
    if (room.countdownInterval) clearInterval(room.countdownInterval);
    room.countdownInterval = setInterval(() => {
      if (!room.gameState || room.timerSeconds === null) return;
      if (room.timerSeconds <= 1) {
        clearInterval(room.countdownInterval!);
        room.countdownInterval = null;
        room.lastTimerKey = '';
        room.gameState = autoActOnTimeout(room.gameState);
        syncRoomLoop(room);
        broadcastRoomState(room);
      } else {
        room.timerSeconds -= 1;
        // Broadcast lightweight timer tick
        for (const seat of room.seats) {
          const c = clients.get(seat.clientId);
          if (c) send(c.ws, { type: 'timer_tick', timerSeconds: room.timerSeconds });
        }
        for (const specClientId of room.spectators) {
          const c = clients.get(specClientId);
          if (c) send(c.ws, { type: 'timer_tick', timerSeconds: room.timerSeconds });
        }
      }
    }, 1000);
  }
}

function leaveCurrentRoom(clientId: string) {
  const client = clients.get(clientId);
  const roomCode = client?.roomCode;
  if (client) client.roomCode = null;
  if (!roomCode) return;
  const room = rooms.get(roomCode);
  if (!room) return;

  if (room.spectators.delete(clientId)) {
    broadcastRoomState(room);
    broadcastRoomsList();
    return;
  }

  const seatIdx = room.seats.findIndex((s) => s.clientId === clientId);
  if (seatIdx !== -1) {
    if (room.seats[seatIdx].disconnectTimer) {
      clearTimeout(room.seats[seatIdx].disconnectTimer!);
      room.seats[seatIdx].disconnectTimer = null;
    }
    if (room.status === 'playing' && room.gameState) {
      // Convert disconnected player into an AI bot so the room continues smoothly
      const playerId = `p_${seatIdx}`;
      room.gameState = {
        ...room.gameState,
        players: room.gameState.players.map((p) =>
          p.id === playerId ? { ...p, isHuman: false, name: `${p.name} (Bot)` } : p
        ),
      };
      room.seats[seatIdx].clientId = `bot_${Date.now()}`;
      room.seats[seatIdx].sessionId = undefined;
      syncRoomLoop(room);
    } else {
      room.seats.splice(seatIdx, 1);
    }
  }

  const activeHumans = room.seats.filter(
    (s) => clients.has(s.clientId) || Boolean(s.disconnectTimer)
  );
  if (activeHumans.length === 0) {
    clearRoomTimers(room);
    for (const specClientId of room.spectators) {
      const sc = clients.get(specClientId);
      if (sc) {
        sc.roomCode = null;
        send(sc.ws, { type: 'left_room' });
      }
    }
    room.spectators.clear();
    rooms.delete(room.code);
  } else {
    if (room.hostClientId === clientId) {
      room.hostClientId = activeHumans[0].clientId;
    }
    broadcastRoomState(room);
  }
  broadcastRoomsList();
}

function handleSocketDisconnect(clientId: string) {
  const client = clients.get(clientId);
  if (!client || !client.roomCode) return;
  const room = rooms.get(client.roomCode);
  if (!room) return;

  if (room.spectators.has(clientId)) {
    leaveCurrentRoom(clientId);
    clients.delete(clientId);
    return;
  }

  const seat = room.seats.find((s) => s.clientId === clientId);
  if (!seat) return;

  if (seat.disconnectTimer) clearTimeout(seat.disconnectTimer);
  // Give 90s grace period for temporary network/tab/proxy reconnects
  seat.disconnectTimer = setTimeout(() => {
    seat.disconnectTimer = null;
    leaveCurrentRoom(seat.clientId);
    clients.delete(seat.clientId);
  }, 90000);
}

wss.on('connection', (ws) => {
  const clientId = makeClientId();
  clients.set(clientId, { ws, roomCode: null });

  send(ws, {
    type: 'rooms_list',
    rooms: Array.from(rooms.values()).map((r) => ({
      code: r.code,
      name: r.name,
      maxPlayers: r.maxPlayers,
      humanCount: r.seats.length,
      spectatorCount: r.spectators.size,
      status: r.status,
    })),
  });

  ws.on('message', (raw) => {
    let msg: any;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    const client = clients.get(clientId);
    if (!client) return;

    if (msg.type === 'ping') {
      send(ws, { type: 'pong' });
      return;
    }

    if (msg.type === 'identify') {
      const sessionId = String(msg.sessionId || '').trim();
      if (!sessionId) return;
      client.sessionId = sessionId;
      const incomingName = String(msg.playerName || '').trim().slice(0, 16);
      if (incomingName) {
        client.savedPlayerName = incomingName;
      }

      // Check if this sessionId has an active or grace-period seat in any room
      for (const room of rooms.values()) {
        const seat = room.seats.find((s) => s.sessionId === sessionId);
        if (seat) {
          if (seat.disconnectTimer) {
            clearTimeout(seat.disconnectTimer);
            seat.disconnectTimer = null;
          }
          const oldClientId = seat.clientId;
          seat.clientId = clientId;
          if (room.hostClientId === oldClientId) {
            room.hostClientId = clientId;
          }
          if (oldClientId !== clientId) {
            clients.delete(oldClientId);
          }
          client.roomCode = room.code;
          broadcastRoomState(room);
          return;
        }
      }
      return;
    }

    if (msg.type === 'list_rooms') {
      broadcastRoomsList();
      return;
    }

    if (msg.type === 'create_room') {
      leaveCurrentRoom(clientId);
      const code = makeRoomCode();
      const maxPlayers = Math.min(8, Math.max(4, Number(msg.maxPlayers) || 6));
      const preferred = String(msg.playerName || client.savedPlayerName || '').trim().slice(0, 16);
      if (preferred) client.savedPlayerName = preferred;
      const playerName = pickSeatPlayerName(null, preferred);
      const roomName = String(msg.roomName || `Room ${code}`).trim().slice(0, 24) || `Room ${code}`;

      const room: Room = {
        code,
        name: roomName,
        maxPlayers,
        hostClientId: clientId,
        status: 'waiting',
        seats: [{ clientId, sessionId: client.sessionId, playerName }],
        spectators: new Set<string>(),
        gameState: null,
        timerSeconds: null,
        lastTimerKey: '',
        aiTimer: null,
        countdownInterval: null,
      };
      rooms.set(code, room);
      client.roomCode = code;
      broadcastRoomState(room);
      broadcastRoomsList();
      return;
    }

    if (msg.type === 'join_room') {
      const code = String(msg.code || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        send(ws, { type: 'error', message: `Room ${code} not found.` });
        return;
      }
      if (room.status !== 'waiting') {
        send(ws, { type: 'error', message: `Room ${code} has already started.` });
        return;
      }
      if (room.seats.length >= room.maxPlayers) {
        send(ws, { type: 'error', message: `Room ${code} is full.` });
        return;
      }
      leaveCurrentRoom(clientId);
      const preferred = String(msg.playerName || client.savedPlayerName || '').trim().slice(0, 16);
      if (preferred) client.savedPlayerName = preferred;
      const playerName = pickSeatPlayerName(room, preferred);
      room.seats.push({ clientId, sessionId: client.sessionId, playerName });
      client.roomCode = code;
      broadcastRoomState(room);
      broadcastRoomsList();
      return;
    }

    if (msg.type === 'spectate_room') {
      const code = String(msg.code || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        send(ws, { type: 'error', message: `Room ${code} not found.` });
        return;
      }
      if (room.status === 'waiting' || !room.gameState) {
        send(ws, {
          type: 'error',
          message: `Room ${code} has not started yet. Join as a player instead.`,
        });
        return;
      }
      leaveCurrentRoom(clientId);
      room.spectators.add(clientId);
      client.roomCode = code;
      broadcastRoomState(room);
      broadcastRoomsList();
      return;
    }

    if (msg.type === 'rename_player') {
      if (!client.roomCode) return;
      const room = rooms.get(client.roomCode);
      if (!room || room.status !== 'waiting') return;

      const newName = String(msg.name || '').trim().slice(0, 16);
      if (!newName) {
        send(ws, { type: 'error', message: 'Vui lòng nhập tên hợp lệ.' });
        return;
      }

      const duplicate = room.seats.some(
        (s) => s.clientId !== clientId && s.playerName.toLowerCase() === newName.toLowerCase()
      );
      if (duplicate) {
        send(ws, {
          type: 'error',
          message: `Tên "${newName}" đã tồn tại trong phòng, vui lòng chọn tên khác.`,
        });
        return;
      }

      const seat = room.seats.find((s) => s.clientId === clientId);
      if (!seat) return;
      seat.playerName = newName;
      client.savedPlayerName = newName;
      broadcastRoomState(room);
      return;
    }

    if (msg.type === 'leave_room') {
      leaveCurrentRoom(clientId);
      send(ws, { type: 'left_room' });
      return;
    }

    if (msg.type === 'start_room_game') {
      if (!client.roomCode) return;
      const room = rooms.get(client.roomCode);
      if (!room || room.hostClientId !== clientId || room.status !== 'waiting') return;

      clearRoomTimers(room);
      room.status = 'playing';
      room.lastTimerKey = '';
      room.gameState = createInitialGameState({
        playerCount: room.maxPlayers,
        humanCount: room.seats.length,
        humanNames: room.seats.map((s) => s.playerName),
        includeExpansion: true,
      });
      // Disable pass-and-play privacy gate in online rooms since each player has their own device
      if (room.gameState.pending?.type === 'pass_and_play_gate') {
        room.gameState = { ...room.gameState, pending: null };
      }
      broadcastRoomState(room);
      broadcastRoomsList();
      syncRoomLoop(room);
      return;
    }

    if (msg.type === 'game_action') {
      if (!client.roomCode) return;
      const room = rooms.get(client.roomCode);
      if (!room || !room.gameState || room.status !== 'playing') return;

      const seatIdx = room.seats.findIndex((s) => s.clientId === clientId);
      if (seatIdx === -1) return;
      const actorId = `p_${seatIdx}`;

      const expected = getExpectedHumanActorId(room.gameState);
      if (expected !== actorId) return;

      if (room.aiTimer) {
        clearTimeout(room.aiTimer);
        room.aiTimer = null;
      }

      room.gameState = applyClientAction(room.gameState, actorId, msg.action as ClientAction);
      // Clear any pass_and_play_gate if triggered on turn wrap
      if (room.gameState.pending?.type === 'pass_and_play_gate') {
        room.gameState = { ...room.gameState, pending: null };
      }
      broadcastRoomState(room);
      syncRoomLoop(room);
    }
  });

  ws.on('close', () => {
    const c = clients.get(clientId);
    if (c?.roomCode) {
      handleSocketDisconnect(clientId);
    } else {
      clients.delete(clientId);
    }
  });
});

httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`Shadow Hunters server listening on http://0.0.0.0:${PORT}`);
});
