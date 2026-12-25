const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const STATIC_DIR = __dirname;

const app = express();
app.use(express.json());

// Prevent direct download of backend server/config files
app.use((req, res, next) => {
  if (/^\/(server\.js|package\.json|render\.yaml|Dockerfile|server\/)/i.test(req.path)) {
    return res.status(404).send('Not Found');
  }
  next();
});

app.use(express.static(STATIC_DIR));

// In-memory real-time rooms store (auto-cleaned when destroyed)
const rooms = new Map(); // roomId -> room object
const clients = new Map(); // clientId -> { ws, id, name, color, roomId }

function makeId(prefix = 'RM') {
  return `${prefix}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function makeCode() {
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function publicRoomSnapshot(room) {
  return {
    id: room.id,
    name: room.name,
    contentId: room.contentId,
    platform: room.platform,
    visibility: room.visibility,
    inviteCode: room.visibility === 'private' ? undefined : null,
    ownerId: room.ownerId,
    ownerName: room.ownerName,
    ownerHasPlatform: true,
    maxParticipants: room.maxParticipants,
    currentParticipants: room.members.size,
    durationSec: room.durationSec,
    remainingSec: Math.max(0, Math.round((room.expiresAt - Date.now()) / 1000)),
    status: 'live',
    rules: room.rules,
    streamState: room.streamState
  };
}

function getAllPublicRooms() {
  const list = [];
  for (const room of rooms.values()) {
    list.push(publicRoomSnapshot(room));
  }
  return list;
}

function send(ws, payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastAll(payload) {
  const raw = JSON.stringify(payload);
  for (const c of clients.values()) {
    if (c.ws.readyState === WebSocket.OPEN) {
      c.ws.send(raw);
    }
  }
}

function broadcastRoom(roomId, payload, excludeClientId = null) {
  const room = rooms.get(roomId);
  if (!room) return;
  const raw = JSON.stringify(payload);
  for (const memberId of room.members.keys()) {
    if (excludeClientId && memberId === excludeClientId) continue;
    const c = clients.get(memberId);
    if (c && c.ws.readyState === WebSocket.OPEN) {
      c.ws.send(raw);
    }
  }
}

function serializeMembers(room) {
  return Array.from(room.members.values()).map((m) => ({
    id: m.id,
    name: m.name,
    rawName: m.rawName,
    color: m.color,
    isAdmin: m.id === room.ownerId,
    camOn: m.camOn,
    micOn: m.micOn,
    mutedByAdmin: m.mutedByAdmin,
    speaking: m.speaking
  }));
}

function destroyRoom(roomId, reason = 'Fin du programme') {
  const room = rooms.get(roomId);
  if (!room) return;
  broadcastRoom(roomId, { type: 'room_destroyed', roomId, reason });
  for (const memberId of room.members.keys()) {
    const c = clients.get(memberId);
    if (c) c.roomId = null;
  }
  rooms.delete(roomId);
  broadcastAll({ type: 'rooms_list', rooms: getAllPublicRooms() });
  console.log(`[DESTROYED] Room ${roomId} (${reason})`);
}

// REST endpoints
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, rooms: rooms.size, connectedClients: clients.size, uptimeSec: Math.round(process.uptime()) });
});

app.get('/api/rooms', (_req, res) => {
  res.json({ rooms: getAllPublicRooms() });
});

app.post('/api/rooms/verify-code', (req, res) => {
  const code = String(req.body?.code || '').trim().toUpperCase();
  if (!code) return res.status(400).json({ ok: false, error: 'Code manquant' });
  for (const room of rooms.values()) {
    if ((room.inviteCode && room.inviteCode.toUpperCase() === code) || room.id.toUpperCase() === code) {
      return res.json({ ok: true, room: publicRoomSnapshot(room), roomId: room.id, name: room.name });
    }
  }
  return res.status(404).json({ ok: false, error: 'Code invalide' });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  const clientId = makeId('USR');
  const client = { ws, id: clientId, name: 'Invité', color: '#FF3B5C', roomId: null };
  clients.set(clientId, client);

  send(ws, {
    type: 'welcome',
    clientId,
    rooms: getAllPublicRooms()
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch (_) {
      return;
    }

    if (msg.type === 'ping') {
      send(ws, { type: 'pong' });
      return;
    }

    if (msg.type === 'hello') {
      client.name = String(msg.name || 'Utilisateur').slice(0, 28);
      client.color = msg.color || '#FF3B5C';
      return;
    }

    if (msg.type === 'create_room') {
      const durationSec = Math.max(30, Math.min(21600, Number(msg.durationSec) || 5400));
      const roomId = makeId('RM');
      const visibility = msg.visibility === 'private' ? 'private' : 'public';
      const inviteCode = visibility === 'private' ? makeCode() : null;
      const room = {
        id: roomId,
        name: String(msg.name || 'Nouvelle Room').slice(0, 60),
        contentId: msg.contentId || 'match-rma-fcb',
        platform: msg.platform || 'bein',
        visibility,
        inviteCode,
        ownerId: client.id,
        ownerName: `${client.name} (Admin)`,
        maxParticipants: Math.max(2, Math.min(100, Number(msg.maxParticipants) || 28)),
        durationSec,
        expiresAt: Date.now() + durationSec * 1000,
        rules: String(msg.rules || 'Respect mutuel.'),
        streamState: { mode: 'demo', url: '', label: 'Démo animée', isPlaying: true, progress: 0 },
        members: new Map(),
        waiting: new Map()
      };
      rooms.set(roomId, room);
      joinClientToRoom(client, room);
      send(ws, { type: 'room_created', room: { ...publicRoomSnapshot(room), inviteCode } });
      broadcastAll({ type: 'rooms_list', rooms: getAllPublicRooms() });
      console.log(`[CREATED] ${roomId} (${visibility}) by ${client.name}`);
      return;
    }

    if (msg.type === 'join_room') {
      const room = rooms.get(msg.roomId);
      if (!room) {
        send(ws, { type: 'error', message: 'Cette room n’existe plus ou a été détruite.' });
        return;
      }
      if (room.visibility === 'private' && room.ownerId !== client.id) {
        const provided = String(msg.inviteCode || '').trim().toUpperCase();
        if (!provided || provided !== room.inviteCode) {
          send(ws, { type: 'error', message: 'Code d’invitation invalide pour cette room privée.' });
          return;
        }
      }
      if (room.members.size >= room.maxParticipants && !room.members.has(client.id)) {
        send(ws, { type: 'error', message: 'Cette room est complète.' });
        return;
      }
      joinClientToRoom(client, room);
      broadcastAll({ type: 'rooms_list', rooms: getAllPublicRooms() });
      return;
    }

    if (msg.type === 'leave_room') {
      leaveCurrentRoom(client);
      broadcastAll({ type: 'rooms_list', rooms: getAllPublicRooms() });
      return;
    }

    const roomId = client.roomId;
    if (!roomId || !rooms.has(roomId)) return;
    const room = rooms.get(roomId);

    if (msg.type === 'chat') {
      const entry = {
        kind: 'chat',
        author: client.name + (client.id === room.ownerId ? ' (Admin)' : ''),
        time: new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
        text: String(msg.text || '').slice(0, 400)
      };
      if (!entry.text) return;
      broadcastRoom(roomId, { type: 'chat', roomId, entry });
      return;
    }

    if (msg.type === 'reaction') {
      broadcastRoom(roomId, { type: 'reaction', roomId, emoji: String(msg.emoji || '🔥').slice(0, 8) }, client.id);
      return;
    }

    if (msg.type === 'playback') {
      room.streamState.isPlaying = Boolean(msg.isPlaying);
      room.streamState.progress = Number(msg.progress) || 0;
      broadcastRoom(roomId, { type: 'playback', roomId, isPlaying: room.streamState.isPlaying, progress: room.streamState.progress }, client.id);
      return;
    }

    if (msg.type === 'stream_source') {
      room.streamState.mode = msg.mode || 'demo';
      room.streamState.url = String(msg.url || '');
      room.streamState.label = String(msg.label || '');
      broadcastRoom(roomId, { type: 'stream_source', roomId, mode: room.streamState.mode, url: room.streamState.url, label: room.streamState.label }, client.id);
      return;
    }

    if (msg.type === 'sync_countdown') {
      broadcastRoom(roomId, { type: 'sync_countdown', roomId }, client.id);
      return;
    }

    if (msg.type === 'media_state') {
      const member = room.members.get(client.id);
      if (member) {
        if (typeof msg.camOn === 'boolean') member.camOn = msg.camOn;
        if (typeof msg.micOn === 'boolean' && !member.mutedByAdmin) member.micOn = msg.micOn;
        if (typeof msg.speaking === 'boolean') member.speaking = msg.speaking;
        broadcastRoom(roomId, { type: 'members_updated', roomId, members: serializeMembers(room) });
      }
      return;
    }

    // Admin-only moderation actions
    if (msg.type === 'admin_kick' && client.id === room.ownerId) {
      const target = room.members.get(msg.targetId);
      if (!target || target.id === room.ownerId) return;
      const targetClient = clients.get(target.id);
      room.members.delete(target.id);
      if (targetClient) {
        targetClient.roomId = null;
        send(targetClient.ws, { type: 'kicked', roomId, reason: 'Retiré par l’administrateur.' });
      }
      broadcastRoom(roomId, { type: 'members_updated', roomId, members: serializeMembers(room) });
      broadcastAll({ type: 'rooms_list', rooms: getAllPublicRooms() });
      return;
    }

    if (msg.type === 'admin_mute' && client.id === room.ownerId) {
      const target = room.members.get(msg.targetId);
      if (!target) return;
      target.mutedByAdmin = !target.mutedByAdmin;
      if (target.mutedByAdmin) {
        target.micOn = false;
        target.speaking = false;
      }
      broadcastRoom(roomId, { type: 'members_updated', roomId, members: serializeMembers(room) });
      return;
    }

    if (msg.type === 'admin_end_room' && client.id === room.ownerId) {
      destroyRoom(roomId, 'Terminé par l’administrateur');
      return;
    }

    if (msg.type === 'admin_fast_end' && client.id === room.ownerId) {
      room.expiresAt = Date.now() + 10000;
      broadcastRoom(roomId, { type: 'timer_sync', roomId, remainingSec: 10 });
      return;
    }

    // WebRTC peer-to-peer signaling (audio/video/screen across cities)
    if (msg.type === 'webrtc_signal' && msg.targetId) {
      const target = clients.get(msg.targetId);
      if (target && target.roomId === roomId) {
        send(target.ws, {
          type: 'webrtc_signal',
          fromId: client.id,
          data: msg.data
        });
      }
    }
  });

  ws.on('close', () => {
    leaveCurrentRoom(client);
    clients.delete(clientId);
    broadcastAll({ type: 'rooms_list', rooms: getAllPublicRooms() });
  });
});

function joinClientToRoom(client, room) {
  if (client.roomId && client.roomId !== room.id) {
    leaveCurrentRoom(client);
  }
  client.roomId = room.id;
  room.members.set(client.id, {
    id: client.id,
    name: client.name + (client.id === room.ownerId ? ' (Admin)' : ''),
    rawName: client.name,
    color: client.color,
    camOn: false,
    micOn: false,
    mutedByAdmin: false,
    speaking: false
  });
  send(client.ws, {
    type: 'room_joined',
    room: { ...publicRoomSnapshot(room), inviteCode: client.id === room.ownerId ? room.inviteCode : undefined },
    isAdmin: client.id === room.ownerId,
    members: serializeMembers(room)
  });
  broadcastRoom(room.id, {
    type: 'members_updated',
    roomId: room.id,
    members: serializeMembers(room)
  }, client.id);
}

function leaveCurrentRoom(client) {
  if (!client.roomId) return;
  const room = rooms.get(client.roomId);
  if (room) {
    room.members.delete(client.id);
    broadcastRoom(room.id, {
      type: 'members_updated',
      roomId: room.id,
      members: serializeMembers(room)
    });
  }
  client.roomId = null;
}

// Auto-destroy expired rooms every second
setInterval(() => {
  const now = Date.now();
  for (const [roomId, room] of rooms.entries()) {
    const rem = Math.round((room.expiresAt - now) / 1000);
    if (rem <= 0) {
      destroyRoom(roomId, 'Fin du film ou du match');
    } else if (rem % 15 === 0 || rem <= 15) {
      broadcastRoom(roomId, { type: 'timer_sync', roomId, remainingSec: rem });
    }
  }
}, 1000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`ciné-supporteur.com server listening on http://0.0.0.0:${PORT}`);
  console.log(`WebSocket endpoint: ws://localhost:${PORT}/ws`);
});
