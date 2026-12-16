const express = require('express');
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const WebSocket = require('ws');

const app = express();

// Load optional server_config.json (written by NetCord Desktop Manager) with env var overrides
let savedConfig = {};
const configPath = path.join(__dirname, 'server_config.json');
if (fs.existsSync(configPath)) {
  try {
    savedConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (e) {
    console.warn('Could not read server_config.json, using defaults:', e.message);
  }
}

const HOST = (process.env.HOST || savedConfig.host || '0.0.0.0').trim();
const PORT = parseInt(process.env.PORT || savedConfig.httpPort || 3000, 10);
const HTTPS_PORT = parseInt(process.env.HTTPS_PORT || savedConfig.httpsPort || 3443, 10);

app.use(express.json({ limit: '25mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ============================================================================
// CHAPTER 8: NETWORK SECURITY — AUTHENTICATION, CRYPTO & RBAC ACCESS CONTROL
// ============================================================================
const SERVER_HMAC_SECRET = crypto.randomBytes(32);

const ROLE_PERMISSIONS = {
  admin: {
    label: 'Administrator',
    joinRoom: true,
    speak: true,
    chat: true,
    uploadFile: true,
    downloadFile: true,
    generateReport: true,
    manageRooms: true,
    kickUsers: true,
    changeRoles: true,
    viewAuditLog: true
  },
  manager: {
    label: 'Manager',
    joinRoom: true,
    speak: true,
    chat: true,
    uploadFile: true,
    downloadFile: true,
    generateReport: true,
    manageRooms: true,
    kickUsers: false,
    changeRoles: false,
    viewAuditLog: true
  },
  viewer: {
    label: 'Viewer',
    joinRoom: true,
    speak: false,
    chat: false,
    uploadFile: false,
    downloadFile: true,
    generateReport: false,
    manageRooms: false,
    kickUsers: false,
    changeRoles: false,
    viewAuditLog: false
  }
};

// Salted scrypt password hashing (Chapter 8: Secure Credential Storage)
function hashPassword(password, saltHex = null) {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPassword(password, salt, expectedHashHex) {
  const actualHash = crypto.scryptSync(password, salt, 64);
  const expectedHash = Buffer.from(expectedHashHex, 'hex');
  if (actualHash.length !== expectedHash.length) return false;
  return crypto.timingSafeEqual(actualHash, expectedHash);
}

// HMAC-SHA256 Signed Session Token (Chapter 8: Message Authentication & Session Integrity)
function signSessionToken(payloadObj) {
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'NETCORD-JWT' })).toString('base64url');
  const body = {
    ...payloadObj,
    iat: Date.now(),
    exp: Date.now() + 12 * 60 * 60 * 1000 // 12 hours
  };
  const payloadB64 = Buffer.from(JSON.stringify(body)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SERVER_HMAC_SECRET)
    .update(`${headerB64}.${payloadB64}`)
    .digest('base64url');
  return `${headerB64}.${payloadB64}.${sig}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SERVER_HMAC_SECRET)
    .update(`${headerB64}.${payloadB64}`)
    .digest('base64url');

  const sigBuf = Buffer.from(sigB64);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

// In-memory User Directory (seeded with 3 default role accounts)
const usersDb = new Map();

function seedUser(username, password, role, displayName) {
  const { salt, hash } = hashPassword(password);
  usersDb.set(username.toLowerCase(), {
    username: username.toLowerCase(),
    displayName: displayName || username,
    role,
    salt,
    hash,
    createdAt: Date.now()
  });
}

seedUser('admin', 'admin123', 'admin', 'Admin_Lead');
seedUser('manager', 'manager123', 'manager', 'Session_Manager');
seedUser('viewer', 'viewer123', 'viewer', 'Guest_Viewer');

// Security Audit Log (newest first, capped at 100 entries)
const securityAuditLog = [];

function recordSecurityEvent(eventType, actor, role, detail, severity = 'info') {
  const entry = {
    id: 'sec_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    timestamp: new Date().toISOString(),
    timeStr: new Date().toTimeString().split(' ')[0],
    eventType,
    actor: actor || 'Anonymous',
    role: role || 'none',
    detail,
    severity // 'info', 'ok', 'warn', 'danger'
  };
  securityAuditLog.unshift(entry);
  if (securityAuditLog.length > 100) securityAuditLog.pop();

  // Push live audit event to authorized connected users (admin & manager)
  const payload = JSON.stringify({ type: 'security_audit_event', entry });
  allClients.forEach(c => {
    if (c.readyState === WebSocket.OPEN && c.authenticated && ROLE_PERMISSIONS[c.role]?.viewAuditLog) {
      c.send(payload);
    }
  });
  return entry;
}

// ============================================================================
// ROOMS & CONNECTION STATE
// ============================================================================
const rooms = {
  meeting: { name: 'Meeting Room', type: 'meeting', qos: 'Balanced (Edge-STT)', locked: false, clients: new Map(), transcripts: [] },
  gaming: { name: 'Gaming Room', type: 'gaming', qos: 'Ultra-Low Latency (UDP)', locked: false, clients: new Map() },
  studio: { name: 'Studio & Chat', type: 'studio', qos: 'High-Fidelity (HQ Audio)', locked: false, clients: new Map() }
};

const allClients = new Set();
let packetCounter = 0;

function getLanIps() {
  const ips = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push({ name, address: net.address });
      }
    }
  }
  return ips;
}

function broadcastToAll(data, onlyAuthenticated = true) {
  const payload = JSON.stringify(data);
  allClients.forEach(client => {
    if (client.readyState === WebSocket.OPEN && (!onlyAuthenticated || client.authenticated)) {
      client.send(payload);
    }
  });
}

function getRoomsInfo() {
  const info = {};
  for (const [key, room] of Object.entries(rooms)) {
    info[key] = {
      name: room.name,
      type: room.type,
      qos: room.qos,
      locked: Boolean(room.locked),
      userCount: room.clients.size,
      users: Array.from(room.clients.values()).map(c => ({
        id: c.id,
        username: c.username,
        accountName: c.accountName,
        role: c.role,
        isSpeaking: Boolean(c.isSpeaking),
        forceMuted: Boolean(c.forceMuted),
        forceDeafened: Boolean(c.forceDeafened)
      }))
    };
  }
  return info;
}

function getConnectedUsersList() {
  const list = [];
  allClients.forEach(c => {
    if (c.authenticated) {
      list.push({
        id: c.id,
        username: c.username,
        accountName: c.accountName,
        role: c.role,
        currentRoom: c.currentRoom,
        forceMuted: Boolean(c.forceMuted),
        forceDeafened: Boolean(c.forceDeafened)
      });
    }
  });
  return list;
}

function broadcastRoomState() {
  broadcastToAll({
    type: 'rooms_update',
    roomsInfo: getRoomsInfo(),
    onlineUsers: getConnectedUsersList()
  });
}

function broadcastToRoom(roomKey, data, senderWs = null) {
  const room = rooms[roomKey];
  if (!room) return;
  const payload = JSON.stringify(data);
  room.clients.forEach(client => {
    if (client !== senderWs && client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

function leaveCurrentRoom(ws) {
  if (ws.currentRoom && rooms[ws.currentRoom]) {
    const oldRoomKey = ws.currentRoom;
    const room = rooms[oldRoomKey];
    room.clients.delete(ws.id);
    ws.isSpeaking = false;
    ws.currentRoom = null;

    broadcastToRoom(oldRoomKey, {
      type: 'user_left',
      id: ws.id,
      username: ws.username,
      room: oldRoomKey
    });
    if (oldRoomKey === 'meeting') {
      broadcastToRoom('meeting', {
        type: 'stt_interim_broadcast',
        speakerId: ws.id,
        speaker: ws.username,
        role: ws.role,
        text: ''
      });
    }
    broadcastRoomState();
    return oldRoomKey;
  }
  return null;
}

function denyAction(ws, action, reason) {
  recordSecurityEvent('RBAC_DENIED', ws.username, ws.role, `Blocked "${action}": ${reason}`, 'danger');
  ws.send(JSON.stringify({
    type: 'security_denied',
    action,
    reason
  }));
}

// ============================================================================
// WEBSOCKET CONNECTION & MESSAGE HANDLER
// ============================================================================
function handleWsConnection(ws, req) {
  ws.id = 'client_' + Math.random().toString(36).substring(2, 9);
  ws.authenticated = false;
  ws.accountName = null;
  ws.username = 'Unauthenticated_' + ws.id.substring(7);
  ws.role = 'viewer';
  ws.currentRoom = null;
  ws.isSpeaking = false;
  ws.forceMuted = false;
  ws.forceDeafened = false;
  ws.isEncryptedTransport = Boolean(req.socket && req.socket.encrypted);

  allClients.add(ws);

  ws.send(JSON.stringify({
    type: 'connected',
    id: ws.id,
    authRequired: true,
    httpsEnabled: Boolean(httpsServer),
    httpsPort: HTTPS_PORT,
    transportEncrypted: ws.isEncryptedTransport
  }));

  ws.on('message', (messageRaw) => {
    try {
      const msg = JSON.parse(messageRaw);
      handleClientMessage(ws, msg);
    } catch (e) {
      console.error('Invalid message format:', e.message);
    }
  });

  ws.on('close', () => {
    if (ws.authenticated) {
      recordSecurityEvent('SESSION_CLOSED', ws.username, ws.role, 'Client disconnected from WebSocket session.', 'info');
    }
    leaveCurrentRoom(ws);
    allClients.delete(ws);
    broadcastRoomState();
  });
}

function handleClientMessage(ws, msg) {
  // Always allow ping & authenticate before auth completes
  if (msg.type === 'ping_request') {
    ws.send(JSON.stringify({
      type: 'pong_response',
      clientTime: msg.clientTime,
      serverTime: Date.now()
    }));
    return;
  }

  if (msg.type === 'authenticate') {
    const payload = verifySessionToken(msg.token);
    if (!payload) {
      recordSecurityEvent('AUTH_FAILED', 'Unknown', 'none', 'Invalid or expired HMAC-SHA256 session token presented on WebSocket.', 'danger');
      ws.send(JSON.stringify({
        type: 'auth_failed',
        reason: 'Invalid or expired session token. Please sign in again.'
      }));
      return;
    }

    const userRecord = usersDb.get(payload.username);
    const activeRole = userRecord ? userRecord.role : payload.role;

    ws.authenticated = true;
    ws.accountName = payload.username;
    ws.username = (msg.displayName || payload.displayName || payload.username).trim().slice(0, 32);
    ws.role = ROLE_PERMISSIONS[activeRole] ? activeRole : 'viewer';
    ws.forceMuted = false;
    ws.forceDeafened = false;

    const perms = ROLE_PERMISSIONS[ws.role];
    recordSecurityEvent(
      'WS_AUTHENTICATED',
      ws.username,
      ws.role,
      `Session verified via HMAC-SHA256 (${ws.isEncryptedTransport ? 'TLS/WSS Encrypted' : 'Plain WS'}).`,
      'ok'
    );

    ws.send(JSON.stringify({
      type: 'authenticated',
      id: ws.id,
      username: ws.username,
      accountName: ws.accountName,
      role: ws.role,
      permissions: perms,
      tokenFingerprint: crypto.createHash('sha256').update(msg.token).digest('hex').slice(0, 16),
      transportEncrypted: ws.isEncryptedTransport,
      roomsInfo: getRoomsInfo(),
      onlineUsers: getConnectedUsersList(),
      auditLog: perms.viewAuditLog ? securityAuditLog.slice(0, 40) : []
    }));

    broadcastRoomState();
    return;
  }

  // Enforce authentication for all subsequent actions (Chapter 8 Access Control)
  if (!ws.authenticated) {
    denyAction(ws, msg.type, 'Authentication required. Sign in with a valid role token first.');
    return;
  }

  const perms = ROLE_PERMISSIONS[ws.role] || ROLE_PERMISSIONS.viewer;

  switch (msg.type) {
    case 'set_user': {
      if (msg.username && typeof msg.username === 'string') {
        ws.username = msg.username.trim().slice(0, 32) || ws.username;
      }
      ws.send(JSON.stringify({ type: 'user_updated', username: ws.username, id: ws.id }));
      broadcastRoomState();
      break;
    }

    case 'join_room': {
      const roomKey = msg.room;
      if (!rooms[roomKey]) return;

      // Room Lock Access Control: only Admins & Managers can enter locked rooms
      if (rooms[roomKey].locked && !perms.manageRooms) {
        denyAction(ws, 'join_room', `${rooms[roomKey].name} is locked by a Manager/Administrator.`);
        return;
      }

      if (ws.currentRoom && ws.currentRoom !== roomKey) {
        leaveCurrentRoom(ws);
      }

      for (const [k, r] of Object.entries(rooms)) {
        if (k !== roomKey && r.clients.has(ws.id)) {
          r.clients.delete(ws.id);
        }
      }

      const alreadyInRoom = ws.currentRoom === roomKey;
      ws.currentRoom = roomKey;
      ws.isSpeaking = false;
      rooms[roomKey].clients.set(ws.id, ws);

      ws.send(JSON.stringify({
        type: 'room_joined',
        room: roomKey,
        roomDetails: {
          name: rooms[roomKey].name,
          type: rooms[roomKey].type,
          qos: rooms[roomKey].qos,
          locked: Boolean(rooms[roomKey].locked)
        },
        users: Array.from(rooms[roomKey].clients.values()).map(c => ({
          id: c.id,
          username: c.username,
          role: c.role,
          isSpeaking: Boolean(c.isSpeaking),
          forceMuted: Boolean(c.forceMuted),
          forceDeafened: Boolean(c.forceDeafened)
        })),
        transcripts: roomKey === 'meeting' ? rooms.meeting.transcripts : []
      }));

      if (!alreadyInRoom) {
        broadcastToRoom(roomKey, {
          type: 'user_joined',
          user: {
            id: ws.id,
            username: ws.username,
            role: ws.role,
            isSpeaking: false,
            forceMuted: Boolean(ws.forceMuted),
            forceDeafened: Boolean(ws.forceDeafened)
          },
          room: roomKey
        }, ws);
      }

      broadcastRoomState();
      break;
    }

    case 'leave_room': {
      const leftRoom = leaveCurrentRoom(ws);
      ws.send(JSON.stringify({
        type: 'room_left',
        leftRoom,
        roomsInfo: getRoomsInfo()
      }));
      break;
    }

    case 'audio_packet': {
      if (!ws.currentRoom) return;
      if (!perms.speak) {
        // Silently drop continuous viewer audio packets after notifying once
        return;
      }
      if (ws.forceMuted) return;

      packetCounter++;
      const audioData = typeof msg.audioData === 'string' ? msg.audioData : null;
      const packetSize = msg.payloadSize || (audioData ? Math.floor(audioData.length * 0.75) : (ws.currentRoom === 'gaming' ? 48 : 128));

      const packetMetadata = {
        packetId: packetCounter,
        protocol: ws.currentRoom === 'gaming' ? 'UDP' : 'UDP/RTP',
        seq: msg.seq || packetCounter,
        size: packetSize,
        sampleRate: msg.sampleRate || 16000,
        timestamp: Date.now(),
        senderId: ws.id,
        senderName: ws.username,
        senderRole: ws.role,
        room: ws.currentRoom,
        volume: msg.volume || 0
      };

      // Relay real PCM audio only to non-deafened peers in the same room
      const audioPayload = JSON.stringify({
        type: 'audio_stream',
        ...packetMetadata,
        audioData
      });
      rooms[ws.currentRoom].clients.forEach(client => {
        if (client !== ws && !client.forceDeafened && client.readyState === WebSocket.OPEN) {
          client.send(audioPayload);
        }
      });
      break;
    }

    // ---- SHARED MEETING ROOM EDGE-STT TRANSCRIPT SYNC (CONCURRENT MULTI-SPEAKER) ----
    case 'stt_interim': {
      if (ws.currentRoom !== 'meeting') return;
      if (!perms.speak || ws.forceMuted) return;
      const interimText = typeof msg.text === 'string' ? msg.text.trim().slice(0, 400) : '';
      const payload = JSON.stringify({
        type: 'stt_interim_broadcast',
        speakerId: ws.id,
        speaker: ws.username,
        role: ws.role,
        text: interimText,
        timestamp: Date.now()
      });
      rooms.meeting.clients.forEach(c => {
        if (c.readyState === WebSocket.OPEN) c.send(payload);
      });
      break;
    }

    case 'stt_entry': {
      if (ws.currentRoom !== 'meeting') return;
      if (!perms.speak || ws.forceMuted) return;
      const cleanText = typeof msg.text === 'string' ? msg.text.trim().slice(0, 1000) : '';
      if (!cleanText) return;

      // Suppress acoustic speaker-bleed echo only when another speaker sent a near-identical >=3-word sentence within 2.5s
      const nowMs = Date.now();
      const normWords = cleanText.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').split(/\s+/).filter(Boolean);
      if (normWords.length >= 3) {
        const recentOther = rooms.meeting.transcripts.slice(-6).filter(
          e => e.speakerId !== ws.id && (nowMs - (e.timestamp || 0)) <= 2500
        );
        const curSet = new Set(normWords);
        const isAcousticEcho = recentOther.some(e => {
          const otherWords = (e.text || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').split(/\s+/).filter(Boolean);
          if (otherWords.length < 3) return false;
          const otherSet = new Set(otherWords);
          let overlap = 0;
          curSet.forEach(w => { if (otherSet.has(w)) overlap++; });
          const sim = (2 * overlap) / (curSet.size + otherSet.size);
          return sim >= 0.80;
        });
        if (isAcousticEcho) {
          // Clear stale interim for this echo-only client without adding duplicate bubble
          const clearEchoInterim = JSON.stringify({
            type: 'stt_interim_broadcast',
            speakerId: ws.id,
            speaker: ws.username,
            role: ws.role,
            text: ''
          });
          rooms.meeting.clients.forEach(c => {
            if (c.readyState === WebSocket.OPEN) c.send(clearEchoInterim);
          });
          return;
        }
      }

      packetCounter++;
      const now = new Date();
      const entry = {
        id: 'stt_' + nowMs + '_' + Math.random().toString(36).slice(2, 6),
        speakerId: ws.id,
        speaker: ws.username,
        role: ws.role,
        text: cleanText,
        words: cleanText.split(/\s+/).filter(Boolean).length,
        timestamp: nowMs,
        timeStr: now.toTimeString().split(' ')[0]
      };
      rooms.meeting.transcripts.push(entry);
      if (rooms.meeting.transcripts.length > 500) {
        rooms.meeting.transcripts.shift();
      }

      const payload = JSON.stringify({
        type: 'stt_entry_broadcast',
        packetId: packetCounter,
        entry
      });
      rooms.meeting.clients.forEach(c => {
        if (c.readyState === WebSocket.OPEN) c.send(payload);
      });
      break;
    }

    case 'stt_clear': {
      if (ws.currentRoom !== 'meeting') return;
      if (!perms.manageRooms) {
        denyAction(ws, 'stt_clear', 'Only Managers and Administrators can clear the shared meeting transcript.');
        return;
      }
      rooms.meeting.transcripts = [];
      const payload = JSON.stringify({
        type: 'stt_cleared',
        by: ws.username
      });
      rooms.meeting.clients.forEach(c => {
        if (c.readyState === WebSocket.OPEN) c.send(payload);
      });
      break;
    }

    case 'speaking_state': {
      if (!ws.currentRoom) return;
      if (!perms.speak || ws.forceMuted) return;
      ws.isSpeaking = !!msg.isSpeaking;
      broadcastToRoom(ws.currentRoom, {
        type: 'user_speaking',
        userId: ws.id,
        isSpeaking: ws.isSpeaking
      });
      broadcastToAll({
        type: 'user_speaking_global',
        userId: ws.id,
        room: ws.currentRoom,
        isSpeaking: ws.isSpeaking
      });
      break;
    }

    case 'chat_message': {
      if (!ws.currentRoom) return;
      if (!perms.chat) {
        denyAction(ws, 'chat_message', 'Viewers have read-only access and cannot send chat messages.');
        return;
      }
      if (!msg.text || typeof msg.text !== 'string') return;

      packetCounter++;
      const chatPacket = {
        type: 'new_chat_message',
        packetId: packetCounter,
        protocol: 'TCP',
        id: 'msg_' + Date.now(),
        senderId: ws.id,
        senderName: ws.username,
        senderRole: ws.role,
        text: msg.text.trim().slice(0, 1000),
        timestamp: Date.now()
      };
      const payload = JSON.stringify(chatPacket);
      rooms[ws.currentRoom].clients.forEach(c => {
        if (c.readyState === WebSocket.OPEN) c.send(payload);
      });
      break;
    }

    case 'file_chunk': {
      if (!ws.currentRoom) return;
      if (!perms.uploadFile) {
        denyAction(ws, 'file_chunk', 'Viewers cannot upload files. Sign in as Manager or Administrator.');
        return;
      }
      packetCounter++;

      if (msg.chunkIndex === 0) {
        recordSecurityEvent(
          'FILE_TRANSFER_INIT',
          ws.username,
          ws.role,
          `Started segmented TCP transfer: "${msg.fileName}" (${Math.round((msg.fileSize || 0) / 1024)} KB, ${msg.totalChunks} segments).`,
          'info'
        );
      }

      // Relay FULL binary base64 chunk + fileType + SHA-256 checksum to other peers in the room
      broadcastToRoom(ws.currentRoom, {
        type: 'file_chunk_received',
        packetId: packetCounter,
        protocol: 'TCP',
        fileId: msg.fileId,
        fileName: msg.fileName,
        fileType: msg.fileType || 'application/octet-stream',
        fileSize: msg.fileSize,
        checksum: msg.checksum || null,
        chunkIndex: msg.chunkIndex,
        totalChunks: msg.totalChunks,
        chunkSize: msg.chunkSize,
        data: msg.data,
        senderId: ws.id,
        senderName: ws.username,
        senderRole: ws.role
      }, ws);
      break;
    }

    case 'generate_meeting_report': {
      if (!perms.generateReport) {
        denyAction(ws, 'generate_meeting_report', 'Only Managers and Administrators can generate AI meeting reports.');
        return;
      }
      // Use authoritative shared server transcript log (fallback to client array if provided)
      const sharedLog = rooms.meeting.transcripts.length > 0
        ? rooms.meeting.transcripts
        : (msg.transcripts || []);
      const report = generateAIAnalysis(sharedLog, msg.meetingMeta || {});

      recordSecurityEvent('AI_REPORT_GENERATED', ws.username, ws.role, `Generated meeting summary (${report.totalWords} words, ${report.totalEntries} lines).`, 'ok');

      ws.send(JSON.stringify({
        type: 'meeting_report_ready',
        report
      }));

      if (ws.currentRoom) {
        broadcastToRoom(ws.currentRoom, {
          type: 'meeting_report_broadcast',
          generatedBy: ws.username,
          report
        }, ws);
      }
      break;
    }

    // ---- ADMIN & MANAGER ACCESS CONTROL MODERATION ACTIONS ----
    case 'admin_toggle_room_lock': {
      if (!perms.manageRooms) {
        denyAction(ws, 'admin_toggle_room_lock', 'Only Managers and Administrators can lock or unlock rooms.');
        return;
      }
      const room = rooms[msg.room];
      if (!room) return;
      room.locked = !room.locked;
      recordSecurityEvent(
        room.locked ? 'ROOM_LOCKED' : 'ROOM_UNLOCKED',
        ws.username,
        ws.role,
        `${room.name} is now ${room.locked ? 'LOCKED (Viewer entry blocked)' : 'UNLOCKED (Open access)'}.`,
        'warn'
      );
      broadcastRoomState();
      break;
    }

    case 'admin_force_mute': {
      if (!perms.manageRooms) {
        denyAction(ws, 'admin_force_mute', 'Only Managers and Administrators can remotely mute participants.');
        return;
      }
      const target = findClientById(msg.targetId);
      if (!target) return;
      if (target.role === 'admin' && ws.role !== 'admin') {
        denyAction(ws, 'admin_force_mute', 'Managers cannot mute an Administrator.');
        return;
      }
      target.forceMuted = !target.forceMuted;
      if (target.forceMuted) target.isSpeaking = false;

      recordSecurityEvent(
        target.forceMuted ? 'USER_MUTED' : 'USER_UNMUTED',
        ws.username,
        ws.role,
        `${target.forceMuted ? 'Muted' : 'Unmuted'} user "${target.username}".`,
        'warn'
      );
      target.send(JSON.stringify({
        type: 'force_mute_updated',
        forceMuted: target.forceMuted,
        by: ws.username
      }));
      broadcastRoomState();
      break;
    }

    case 'admin_force_deafen': {
      if (!perms.manageRooms) {
        denyAction(ws, 'admin_force_deafen', 'Only Managers and Administrators can remotely deafen participants.');
        return;
      }
      const target = findClientById(msg.targetId);
      if (!target) return;
      if (target.role === 'admin' && ws.role !== 'admin') {
        denyAction(ws, 'admin_force_deafen', 'Managers cannot deafen an Administrator.');
        return;
      }
      target.forceDeafened = !target.forceDeafened;

      recordSecurityEvent(
        target.forceDeafened ? 'USER_DEAFENED' : 'USER_UNDEAFENED',
        ws.username,
        ws.role,
        `${target.forceDeafened ? 'Deafened' : 'Undeafened'} user "${target.username}".`,
        'warn'
      );
      target.send(JSON.stringify({
        type: 'force_deafen_updated',
        forceDeafened: target.forceDeafened,
        by: ws.username
      }));
      broadcastRoomState();
      break;
    }

    case 'self_unmute': {
      if (ws.role !== 'admin') {
        denyAction(ws, 'self_unmute', 'Only Administrators can override a moderator mute.');
        return;
      }
      if (!ws.forceMuted) return;
      ws.forceMuted = false;
      recordSecurityEvent('ADMIN_SELF_UNMUTE', ws.username, ws.role, 'Administrator overrode force-mute on their own session.', 'info');
      ws.send(JSON.stringify({
        type: 'force_mute_updated',
        forceMuted: false,
        by: ws.username
      }));
      broadcastRoomState();
      break;
    }

    case 'self_undeafen': {
      if (ws.role !== 'admin') {
        denyAction(ws, 'self_undeafen', 'Only Administrators can override a moderator deafen.');
        return;
      }
      if (!ws.forceDeafened) return;
      ws.forceDeafened = false;
      recordSecurityEvent('ADMIN_SELF_UNDEAFEN', ws.username, ws.role, 'Administrator overrode force-deafen on their own session.', 'info');
      ws.send(JSON.stringify({
        type: 'force_deafen_updated',
        forceDeafened: false,
        by: ws.username
      }));
      broadcastRoomState();
      break;
    }

    case 'admin_kick_user': {
      if (!perms.kickUsers) {
        denyAction(ws, 'admin_kick_user', 'Only Administrators can kick users from voice rooms.');
        return;
      }
      const target = findClientById(msg.targetId);
      if (!target || target.id === ws.id) return;
      const oldRoom = leaveCurrentRoom(target);
      recordSecurityEvent(
        'USER_KICKED',
        ws.username,
        ws.role,
        `Kicked "${target.username}" from ${oldRoom ? rooms[oldRoom].name : 'session'}.`,
        'danger'
      );
      target.send(JSON.stringify({
        type: 'kicked_from_room',
        by: ws.username,
        room: oldRoom,
        reason: `Removed from room by Administrator (${ws.username}).`
      }));
      break;
    }

    case 'admin_change_role': {
      if (!perms.changeRoles) {
        denyAction(ws, 'admin_change_role', 'Only Administrators can modify user access roles.');
        return;
      }
      const target = findClientById(msg.targetId);
      const newRole = msg.newRole;
      if (!target || !ROLE_PERMISSIONS[newRole]) return;
      const oldRole = target.role;
      target.role = newRole;
      if (usersDb.has(target.accountName)) {
        usersDb.get(target.accountName).role = newRole;
      }
      recordSecurityEvent(
        'ROLE_CHANGED',
        ws.username,
        ws.role,
        `Changed "${target.username}" role: ${oldRole.toUpperCase()} -> ${newRole.toUpperCase()}.`,
        'warn'
      );
      target.send(JSON.stringify({
        type: 'role_updated',
        role: newRole,
        permissions: ROLE_PERMISSIONS[newRole],
        by: ws.username,
        auditLog: ROLE_PERMISSIONS[newRole].viewAuditLog ? securityAuditLog.slice(0, 40) : []
      }));
      broadcastRoomState();
      break;
    }
  }
}

function findClientById(id) {
  for (const c of allClients) {
    if (c.id === id) return c;
  }
  return null;
}

// ============================================================================
// REAL MEETING SUMMARY ENGINE (EXTRACTIVE SUMMARY + SHARED CONVERSATION LOG)
// ============================================================================
const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'are', 'was', 'were',
  'will', 'would', 'could', 'should', 'can', 'not', 'but', 'you', 'your', 'our', 'we',
  'they', 'them', 'their', 'she', 'him', 'his', 'her', 'its', 'has', 'had', 'been',
  'about', 'into', 'over', 'also', 'just', 'like', 'some', 'more', 'very', 'then',
  'than', 'what', 'when', 'where', 'which', 'who', 'how', 'why', 'all', 'any', 'each',
  'here', 'there', 'today', 'hello', 'everyone', 'guys', 'okay', 'yeah', 'yes', 'well',
  'think', 'know', 'want', 'need', 'going', 'make', 'let', 'see', 'look', 'really',
  'much', 'many', 'such', 'only', 'other', 'does', 'did', 'doing', 'done', 'being'
]);

function generateAIAnalysis(transcripts, meta) {
  const entries = Array.isArray(transcripts) ? transcripts : [];
  const totalEntries = entries.length;
  const dateStr = new Date().toLocaleDateString('en-US', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });

  if (totalEntries === 0) {
    return {
      title: meta.title || 'Meeting Summary Report',
      date: dateStr,
      totalWords: 0,
      totalEntries: 0,
      participantsList: [],
      mainTopics: [],
      summaryText: 'No speech-to-text entries were recorded during this meeting. Enable "Start Edge STT" in the Meeting Room and speak to capture the shared conversation log before generating a summary.',
      transcriptLog: []
    };
  }

  let totalWords = 0;
  const speakerOrder = [];
  const wordFreq = new Map();

  entries.forEach(item => {
    const speaker = item.speaker || 'Participant';
    if (!speakerOrder.includes(speaker)) speakerOrder.push(speaker);

    const text = (item.text || '').trim();
    const words = text.split(/\s+/).filter(Boolean);
    totalWords += words.length;

    words.forEach(rawWord => {
      const cleaned = rawWord.toLowerCase().replace(/[^a-z0-9-]/g, '');
      if (cleaned.length >= 3 && !STOP_WORDS.has(cleaned)) {
        wordFreq.set(cleaned, (wordFreq.get(cleaned) || 0) + 1);
      }
    });
  });

  // Extract top discussed concepts / themes from the real transcript
  const mainTopics = Array.from(wordFreq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([word]) => word);

  // Extractive summarization: score each spoken sentence by keyword density & position
  const scored = entries.map((item, idx) => {
    const text = (item.text || '').trim();
    const tokens = text.toLowerCase().split(/\s+/).map(w => w.replace(/[^a-z0-9-]/g, ''));
    let score = 0;
    tokens.forEach(t => {
      if (wordFreq.has(t)) score += wordFreq.get(t);
    });
    // Slightly boost opening and closing remarks for narrative flow
    if (idx === 0 || idx === entries.length - 1) score += 2;
    const normalizedScore = tokens.length > 0 ? score / Math.sqrt(tokens.length) : 0;
    return { idx, speaker: item.speaker || 'Participant', text, score: normalizedScore };
  });

  // Pick up to 4 most informative lines in their original chronological order
  const keyHighlights = scored
    .slice()
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(4, scored.length))
    .sort((a, b) => a.idx - b.idx);

  const topicPhrase = mainTopics.length > 0
    ? `The core concepts discussed during this meeting revolved around ${mainTopics.slice(0, 4).join(', ')}.`
    : 'Participants exchanged brief remarks during this session.';

  const speakerPhrase = speakerOrder.length === 1
    ? `${speakerOrder[0]} spoke across ${totalEntries} transcript entry(ies) (${totalWords} words).`
    : `${speakerOrder.join(', ')} participated in the shared discussion across ${totalEntries} transcript entries (${totalWords} words).`;

  const highlightsNarrative = keyHighlights
    .map(h => `${h.speaker} noted: "${h.text}"`)
    .join(' ');

  const summaryText = `${speakerPhrase} ${topicPhrase}\n\nKey Discussion Highlights:\n${highlightsNarrative}`;

  const transcriptLog = entries.map(item => ({
    timeStr: item.timeStr || new Date(item.timestamp || Date.now()).toTimeString().split(' ')[0],
    speaker: item.speaker || 'Participant',
    role: item.role || 'viewer',
    text: item.text || ''
  }));

  return {
    title: meta.title || 'Meeting Summary Report',
    date: dateStr,
    totalWords,
    totalEntries,
    participantsList: speakerOrder,
    mainTopics,
    summaryText,
    transcriptLog
  };
}

// ============================================================================
// REST API ENDPOINTS (AUTH + TELEMETRY + SUMMARIZATION)
// ============================================================================
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ success: false, error: 'Username and password are required.' });
  }
  const key = String(username).trim().toLowerCase();
  const user = usersDb.get(key);
  if (!user || !verifyPassword(String(password), user.salt, user.hash)) {
    recordSecurityEvent('LOGIN_FAILED', key, 'none', 'Failed sign-in attempt (invalid credentials).', 'danger');
    return res.status(401).json({ success: false, error: 'Invalid username or password.' });
  }

  const token = signSessionToken({
    username: user.username,
    displayName: user.displayName,
    role: user.role
  });

  recordSecurityEvent('LOGIN_SUCCESS', user.displayName, user.role, 'Authenticated using scrypt password hash; issued HMAC-SHA256 token.', 'ok');

  return res.json({
    success: true,
    token,
    user: {
      username: user.username,
      displayName: user.displayName,
      role: user.role,
      permissions: ROLE_PERMISSIONS[user.role]
    }
  });
});

app.post('/api/auth/register', (req, res) => {
  const { username, displayName, password, role } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ success: false, error: 'Username and password are required.' });
  }
  const cleanKey = String(username).trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '');
  if (cleanKey.length < 3) {
    return res.status(400).json({ success: false, error: 'Username must be at least 3 alphanumeric characters.' });
  }
  if (String(password).length < 4) {
    return res.status(400).json({ success: false, error: 'Password must be at least 4 characters.' });
  }
  if (usersDb.has(cleanKey)) {
    return res.status(409).json({ success: false, error: 'That username is already registered. Please sign in instead.' });
  }

  const safeRole = ROLE_PERMISSIONS[role] ? role : 'viewer';
  const finalDisplay = (displayName && String(displayName).trim().slice(0, 32)) || cleanKey;
  const { salt, hash } = hashPassword(String(password));

  const newUser = {
    username: cleanKey,
    displayName: finalDisplay,
    role: safeRole,
    salt,
    hash,
    createdAt: Date.now()
  };
  usersDb.set(cleanKey, newUser);

  const token = signSessionToken({
    username: newUser.username,
    displayName: newUser.displayName,
    role: newUser.role
  });

  recordSecurityEvent('USER_REGISTERED', newUser.displayName, newUser.role, `New account registered with salted scrypt hash (Role: ${safeRole.toUpperCase()}).`, 'ok');

  return res.json({
    success: true,
    token,
    user: {
      username: newUser.username,
      displayName: newUser.displayName,
      role: newUser.role,
      permissions: ROLE_PERMISSIONS[newUser.role]
    }
  });
});

app.post('/api/summarize', (req, res) => {
  const { transcripts, meetingMeta } = req.body;
  const report = generateAIAnalysis(transcripts || [], meetingMeta || {});
  res.json({ success: true, report });
});

app.get('/api/network-stats', (req, res) => {
  res.json({
    totalPackets: packetCounter,
    activeRooms: getRoomsInfo(),
    serverUptimeSeconds: process.uptime(),
    httpsPort: HTTPS_PORT,
    lanIps: getLanIps(),
    securityEnabled: true
  });
});

// ============================================================================
// HTTP & HTTPS SERVERS
// ============================================================================
const httpServer = http.createServer(app);
const wssHttp = new WebSocket.Server({ server: httpServer });
wssHttp.on('connection', handleWsConnection);

httpServer.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[ERROR] HTTP port (${PORT}) is already in use!`);
  } else if (err.code === 'EADDRNOTAVAIL') {
    console.error(`[ERROR] Selected IP address (${HOST}) is not available on this machine.`);
  } else {
    console.error('[HTTP ERROR]', err.message);
  }
  process.exit(1);
});

let httpsServer = null;
const certPath = path.join(__dirname, 'certs', 'cert.pem');
const keyPath = path.join(__dirname, 'certs', 'key.pem');

if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
  try {
    const tlsOptions = {
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath)
    };
    httpsServer = https.createServer(tlsOptions, app);
    const wssHttps = new WebSocket.Server({ server: httpsServer });
    wssHttps.on('connection', handleWsConnection);

    httpsServer.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`[ERROR] HTTPS port (${HTTPS_PORT}) is already in use!`);
      } else if (err.code === 'EADDRNOTAVAIL') {
        console.error(`[ERROR] Selected IP address (${HOST}) is unavailable for HTTPS.`);
      } else {
        console.error('[HTTPS ERROR]', err.message);
      }
      process.exit(1);
    });

    httpsServer.listen(HTTPS_PORT, HOST, () => {
      console.log(`[HTTPS/TLS] Listening on ${HOST}:${HTTPS_PORT}`);
      if (HOST === '0.0.0.0') {
        console.log(`  Localhost HTTPS : https://localhost:${HTTPS_PORT}`);
        getLanIps().forEach(net => {
          console.log(`  ${net.name} HTTPS : https://${net.address}:${HTTPS_PORT}`);
        });
      } else {
        console.log(`  Bound IP HTTPS  : https://${HOST}:${HTTPS_PORT}`);
      }
    });
  } catch (err) {
    console.warn('Could not start HTTPS server:', err.message);
  }
} else {
  console.warn('[WARN] SSL certificate not found (certs/cert.pem). Running HTTP only.');
}

httpServer.listen(PORT, HOST, () => {
  console.log(`[HTTP] Listening on ${HOST}:${PORT}`);
  if (HOST === '0.0.0.0') {
    console.log(`  Localhost HTTP  : http://localhost:${PORT}`);
    getLanIps().forEach(net => {
      console.log(`  ${net.name} HTTP  : http://${net.address}:${PORT}`);
    });
  } else {
    console.log(`  Bound IP HTTP   : http://${HOST}:${PORT}`);
  }
});

function shutdown() {
  console.log('[SYSTEM] Shutting down NetCord server...');
  allClients.forEach(c => { try { c.close(); } catch (_) {} });
  httpServer.close(() => {});
  if (httpsServer) httpsServer.close(() => {});
  setTimeout(() => process.exit(0), 250);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
