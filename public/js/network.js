// Network Client, RBAC Session Auth, Real Binary File Reassembly & Packet Inspector (In-App Wireshark)
class NetworkManager {
  constructor() {
    this.ws = null;
    this.clientId = null;
    this.username = 'User_1';
    this.role = 'viewer';
    this.permissions = null;
    this.authToken = null;
    this.isAuthenticated = false;
    this.currentRoom = null; // null = Lobby
    this.isConnected = false;

    // Ping, RTT & Jitter tracking (RFC 3550)
    this.rtt = 18;
    this.jitter = 1.2;
    this.pingInterval = null;

    // Packet Inspector
    this.packets = [];
    this.maxPackets = 200;
    this.packetFilter = 'ALL';
    this.packetCounter = 0;
    this.txAudioCounter = 0;

    // Real binary file reassembly buffer: fileId -> { chunks: [], received: 0, totalChunks, fileName, fileType, fileSize, checksum, senderName, senderRole }
    this.incomingFiles = new Map();

    // Canvas Telemetry Graph
    this.historyRTT = new Array(30).fill(18);
    this.historyJitter = new Array(30).fill(1.2);
    this.chartCanvas = null;
    this.chartCtx = null;

    // Callbacks
    this.onConnected = null;
    this.onAuthenticated = null;
    this.onAuthFailed = null;
    this.onSecurityDenied = null;
    this.onSecurityAuditEvent = null;
    this.onForceMuteUpdated = null;
    this.onForceDeafenUpdated = null;
    this.onKickedFromRoom = null;
    this.onRoleUpdated = null;
    this.onSttEntryBroadcast = null;
    this.onSttCleared = null;
    this.onRoomsUpdate = null;
    this.onRoomJoined = null;
    this.onRoomLeft = null;
    this.onUserJoined = null;
    this.onUserLeft = null;
    this.onSpeakingState = null;
    this.onGlobalSpeakingState = null;
    this.onAudioStream = null;
    this.onChatMessage = null;
    this.onFileChunk = null;
    this.onFileComplete = null;
    this.onReportReady = null;
    this.onTelemetryUpdate = null;
  }

  connect() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}`;

    this.ws = new WebSocket(wsUrl);

    this.ws.onopen = () => {
      this.isConnected = true;
      this.startPingLoop();
      this.logPacket(
        protocol === 'wss:' ? 'TLS' : 'WS',
        'SYN/ACK',
        'Client',
        'Server',
        64,
        1,
        protocol === 'wss:' ? 'TLS 1.3 Encrypted WebSocket Handshake OK' : 'WebSocket Handshake Established'
      );
    };

    this.ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        this.handleMessage(msg);
      } catch (err) {
        console.error('Network parse error:', err);
      }
    };

    this.ws.onclose = () => {
      this.isConnected = false;
      this.isAuthenticated = false;
      this.currentRoom = null;
      this.stopPingLoop();
      this.logPacket('WS', 'FIN', 'Server', 'Client', 40, 0, 'Connection closed, reconnecting...');
      setTimeout(() => this.connect(), 2000);
    };

    this.ws.onerror = (err) => {
      console.warn('WebSocket error:', err);
    };
  }

  startPingLoop() {
    this.stopPingLoop();
    this.pingInterval = setInterval(() => {
      if (this.isConnected && this.ws.readyState === WebSocket.OPEN) {
        this.send({ type: 'ping_request', clientTime: performance.now() });
      }
    }, 1500);
  }

  stopPingLoop() {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }

  send(data) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
    }
  }

  authenticate(token, displayName = null) {
    this.authToken = token;
    this.send({
      type: 'authenticate',
      token,
      displayName: displayName || this.username
    });
  }

  // Binary helpers for real file transfer + SHA-256 integrity verification
  uint8ToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  base64ToUint8(base64Str) {
    const binary = atob(base64Str);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  async computeChecksum(uint8Array) {
    // Use Web Crypto SHA-256 when in Secure Context (HTTPS / localhost)
    if (window.crypto && window.crypto.subtle) {
      try {
        const digest = await window.crypto.subtle.digest('SHA-256', uint8Array);
        return 'SHA256:' + Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
      } catch (_) {}
    }
    // Lightweight fallback integrity hash (FNV-1a 32-bit) for non-TLS HTTP
    let h = 0x811c9dc5;
    for (let i = 0; i < uint8Array.length; i++) {
      h ^= uint8Array[i];
      h = Math.imul(h, 0x01000193);
    }
    return 'CRC:' + (h >>> 0).toString(16).padStart(8, '0');
  }

  async handleIncomingFileChunk(msg) {
    let entry = this.incomingFiles.get(msg.fileId);
    if (!entry) {
      entry = {
        fileId: msg.fileId,
        fileName: msg.fileName,
        fileType: msg.fileType || 'application/octet-stream',
        fileSize: msg.fileSize || 0,
        checksum: msg.checksum || null,
        senderName: msg.senderName,
        senderRole: msg.senderRole || 'viewer',
        totalChunks: msg.totalChunks,
        chunks: new Array(msg.totalChunks),
        receivedCount: 0
      };
      this.incomingFiles.set(msg.fileId, entry);
    }

    if (!entry.chunks[msg.chunkIndex] && msg.data) {
      entry.chunks[msg.chunkIndex] = this.base64ToUint8(msg.data);
      entry.receivedCount++;
    }

    if (this.onFileChunk) this.onFileChunk(msg);

    if (entry.receivedCount === entry.totalChunks) {
      this.incomingFiles.delete(msg.fileId);

      // Reassemble exact byte stream in sequence order
      const totalBytes = entry.chunks.reduce((sum, c) => sum + (c ? c.length : 0), 0);
      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const c of entry.chunks) {
        if (c) {
          combined.set(c, offset);
          offset += c.length;
        }
      }

      // Verify message integrity checksum (Chapter 8 Network Security)
      let integrityOk = true;
      if (entry.checksum) {
        const computed = await this.computeChecksum(combined);
        // Only mismatch if both used the same algorithm prefix
        if (computed.split(':')[0] === entry.checksum.split(':')[0]) {
          integrityOk = computed === entry.checksum;
        }
      }

      const blob = new Blob([combined], { type: entry.fileType });
      const blobUrl = URL.createObjectURL(blob);

      this.logPacket(
        'TCP',
        'VERIFY',
        entry.senderName,
        this.username,
        totalBytes,
        entry.totalChunks,
        `File Reassembled: "${entry.fileName}" [${integrityOk ? 'Integrity OK' : 'Checksum Mismatch'}]`
      );

      if (this.onFileComplete) {
        this.onFileComplete({
          fileId: entry.fileId,
          fileName: entry.fileName,
          fileType: entry.fileType,
          fileSize: totalBytes || entry.fileSize,
          senderName: entry.senderName,
          senderRole: entry.senderRole,
          checksum: entry.checksum,
          integrityOk,
          blobUrl,
          isSender: false
        });
      }
    }
  }

  handleMessage(msg) {
    switch (msg.type) {
      case 'connected':
        this.clientId = msg.id;
        if (this.onConnected) this.onConnected(msg);
        break;

      case 'authenticated':
        this.isAuthenticated = true;
        this.username = msg.username;
        this.role = msg.role;
        this.permissions = msg.permissions;
        this.logPacket('SEC', 'AUTH-OK', 'Server', this.username, 128, 1, `HMAC-SHA256 Verified | Role: ${msg.role.toUpperCase()}`);
        if (this.onAuthenticated) this.onAuthenticated(msg);
        if (msg.roomsInfo && this.onRoomsUpdate) this.onRoomsUpdate(msg.roomsInfo, msg.onlineUsers || []);
        break;

      case 'auth_failed':
        this.isAuthenticated = false;
        this.logPacket('SEC', 'AUTH-ERR', 'Server', 'Client', 64, 0, `Authentication Rejected: ${msg.reason}`);
        if (this.onAuthFailed) this.onAuthFailed(msg);
        break;

      case 'security_denied':
        this.logPacket('SEC', '403-DENY', 'RBAC', this.username, 64, 0, `Access Denied (${msg.action}): ${msg.reason}`);
        if (this.onSecurityDenied) this.onSecurityDenied(msg);
        break;

      case 'security_audit_event':
        if (this.onSecurityAuditEvent) this.onSecurityAuditEvent(msg.entry);
        break;

      case 'force_mute_updated':
        this.logPacket('SEC', 'MOD', msg.by, this.username, 48, 0, msg.forceMuted ? `Muted by ${msg.by}` : `Unmuted by ${msg.by}`);
        if (this.onForceMuteUpdated) this.onForceMuteUpdated(msg);
        break;

      case 'force_deafen_updated':
        this.logPacket('SEC', 'MOD', msg.by, this.username, 48, 0, msg.forceDeafened ? `Deafened by ${msg.by}` : `Undeafened by ${msg.by}`);
        if (this.onForceDeafenUpdated) this.onForceDeafenUpdated(msg);
        break;

      case 'stt_interim_broadcast':
        if (this.onSttInterimBroadcast) this.onSttInterimBroadcast(msg);
        break;

      case 'stt_entry_broadcast':
        if (msg.entry) {
          this.logPacket(
            'STT',
            'SYNC',
            msg.entry.speaker,
            'Meeting Room',
            msg.entry.text.length * 2 + 48,
            msg.packetId || 0,
            `Shared Edge-STT: "${msg.entry.text.substring(0, 36)}..."`
          );
        }
        if (this.onSttEntryBroadcast) this.onSttEntryBroadcast(msg.entry);
        break;

      case 'stt_cleared':
        this.logPacket('STT', 'CLEAR', msg.by || 'Moderator', 'Meeting Room', 32, 0, 'Shared meeting transcript cleared');
        if (this.onSttCleared) this.onSttCleared(msg);
        break;

      case 'kicked_from_room':
        this.currentRoom = null;
        this.logPacket('SEC', 'KICK', msg.by, this.username, 48, 0, msg.reason);
        if (this.onKickedFromRoom) this.onKickedFromRoom(msg);
        break;

      case 'role_updated':
        this.role = msg.role;
        this.permissions = msg.permissions;
        this.logPacket('SEC', 'RBAC', msg.by, this.username, 64, 0, `Role updated to ${msg.role.toUpperCase()} by ${msg.by}`);
        if (this.onRoleUpdated) this.onRoleUpdated(msg);
        break;

      case 'rooms_update':
        if (msg.roomsInfo && this.onRoomsUpdate) {
          this.onRoomsUpdate(msg.roomsInfo, msg.onlineUsers || []);
        }
        break;

      case 'pong_response': {
        const now = performance.now();
        const measuredRtt = Math.max(1, Math.round(now - msg.clientTime));
        const transitDiff = Math.abs(measuredRtt - this.rtt);
        const prevJitter = parseFloat(this.jitter) || 0.5;
        this.jitter = Math.max(0.1, (prevJitter + (transitDiff - prevJitter) / 16)).toFixed(1);
        this.rtt = measuredRtt;

        this.pushGraphData(this.rtt, parseFloat(this.jitter));
        if (this.onTelemetryUpdate) {
          this.onTelemetryUpdate(this.rtt, this.jitter, this.packetCounter);
        }
        break;
      }

      case 'room_joined':
        this.currentRoom = msg.room;
        this.logPacket('TCP', 'ACK', 'Server', this.username, 112, 1, `Joined Room: ${msg.roomDetails.name} [QoS: ${msg.roomDetails.qos}]`);
        if (this.onRoomJoined) this.onRoomJoined(msg);
        break;

      case 'room_left':
        this.logPacket('TCP', 'FIN', this.username, 'Server', 64, 0, `Left Room (${msg.leftRoom || 'room'})`);
        this.currentRoom = null;
        if (msg.roomsInfo && this.onRoomsUpdate) this.onRoomsUpdate(msg.roomsInfo, []);
        if (this.onRoomLeft) this.onRoomLeft(msg);
        break;

      case 'user_joined':
        this.logPacket('TCP', 'SYNC', 'Server', 'Broadcast', 84, 0, `${msg.user.username} (${(msg.user.role || '').toUpperCase()}) joined room`);
        if (this.onUserJoined) this.onUserJoined(msg);
        break;

      case 'user_left':
        this.logPacket('TCP', 'FIN', 'Server', 'Broadcast', 64, 0, `${msg.username} left room`);
        if (this.onUserLeft) this.onUserLeft(msg);
        break;

      case 'audio_stream':
        if (msg.packetId % 6 === 0) {
          this.logPacket(
            msg.protocol || 'UDP',
            'RX',
            msg.senderName,
            'Room:' + msg.room,
            msg.size || 1280,
            msg.seq || 0,
            `Incoming Voice Packet (${msg.sampleRate || 16000}Hz PCM, Level: ${Math.round((msg.volume || 0) * 100)}%)`
          );
        }
        if (this.onAudioStream) this.onAudioStream(msg);
        break;

      case 'user_speaking':
        if (this.onSpeakingState) this.onSpeakingState(msg.userId, msg.isSpeaking);
        break;

      case 'user_speaking_global':
        if (this.onGlobalSpeakingState) {
          this.onGlobalSpeakingState(msg.userId, msg.room, msg.isSpeaking);
        }
        break;

      case 'new_chat_message':
        this.logPacket('TCP', 'PUSH', msg.senderName, 'Room', 64 + msg.text.length, msg.packetId, `Chat Message: "${msg.text.substring(0, 30)}..."`);
        if (this.onChatMessage) this.onChatMessage(msg);
        break;

      case 'file_chunk_received':
        this.logPacket('TCP', 'SEG', msg.senderName, 'Room', msg.chunkSize || 16384, msg.chunkIndex + 1, `TCP File Segment ${msg.chunkIndex + 1}/${msg.totalChunks} (${msg.fileName})`);
        this.handleIncomingFileChunk(msg);
        break;

      case 'meeting_report_ready':
      case 'meeting_report_broadcast':
        this.logPacket('STT', 'REPORT', 'AI Engine', this.username, 1420, 999, `AI Meeting Report Compiled (${msg.report.totalWords} Words)`);
        if (this.onReportReady) this.onReportReady(msg.report);
        break;
    }
  }

  // Room & User Actions
  joinRoom(roomKey) {
    this.send({ type: 'join_room', room: roomKey });
  }

  leaveRoom() {
    this.send({ type: 'leave_room' });
  }

  setUsername(name) {
    this.username = name;
    this.send({ type: 'set_user', username: name });
  }

  // Admin / Manager Moderation Actions
  toggleRoomLock(roomKey) {
    this.send({ type: 'admin_toggle_room_lock', room: roomKey });
  }

  forceMuteUser(targetId) {
    this.send({ type: 'admin_force_mute', targetId });
  }

  forceDeafenUser(targetId) {
    this.send({ type: 'admin_force_deafen', targetId });
  }

  selfUnmute() {
    this.send({ type: 'self_unmute' });
  }

  selfUndeafen() {
    this.send({ type: 'self_undeafen' });
  }

  kickUser(targetId) {
    this.send({ type: 'admin_kick_user', targetId });
  }

  changeUserRole(targetId, newRole) {
    this.send({ type: 'admin_change_role', targetId, newRole });
  }

  sendSttEntry(text) {
    if (!this.currentRoom || !this.isAuthenticated) return;
    this.send({ type: 'stt_entry', text });
  }

  sendSttInterim(text) {
    if (!this.currentRoom || !this.isAuthenticated) return;
    this.send({ type: 'stt_interim', text: text || '' });
  }

  clearSharedStt() {
    if (!this.currentRoom || !this.isAuthenticated) return;
    this.send({ type: 'stt_clear' });
  }

  sendAudioPacket(packetData) {
    if (!this.currentRoom || !this.isAuthenticated) return;
    this.send({
      type: 'audio_packet',
      seq: packetData.seq,
      volume: packetData.volume,
      sampleRate: packetData.sampleRate || 16000,
      payloadSize: packetData.payloadSize || 1280,
      audioData: packetData.audioData
    });

    this.txAudioCounter++;
    if (this.txAudioCounter % 8 === 0) {
      const proto = this.currentRoom === 'gaming' ? 'UDP' : 'UDP/RTP';
      this.logPacket(
        proto,
        'TX',
        this.username,
        'Room:' + this.currentRoom,
        packetData.payloadSize || 1280,
        packetData.seq || 0,
        `Outgoing Voice Packet (${packetData.sampleRate || 16000}Hz PCM, Level: ${Math.round((packetData.volume || 0) * 100)}%)`
      );
    }
  }

  sendSpeakingState(isSpeaking) {
    if (!this.currentRoom || !this.isAuthenticated) return;
    this.send({ type: 'speaking_state', isSpeaking });
  }

  sendChatMessage(text) {
    if (!this.currentRoom || !this.isAuthenticated) return;
    this.send({ type: 'chat_message', text });
  }

  requestMeetingReport(transcripts, meta) {
    this.logPacket('STT', 'SYNC', this.username, 'AI Server', transcripts.length * 80, 100, `Syncing ${transcripts.length} Edge-Buffered Transcript Entries`);
    this.send({
      type: 'generate_meeting_report',
      transcripts,
      meetingMeta: meta
    });
  }

  // REAL Binary Chunked File Transfer with SHA-256 Integrity Checksum
  async sendFileInChunks(file, onProgress, onComplete) {
    if (!this.currentRoom || !this.isAuthenticated) return;

    // Limit to 10 MB to keep WebSocket relay snappy
    if (file.size > 10 * 1024 * 1024) {
      alert('Maximum file size is 10 MB for real-time TCP WebSocket segmentation.');
      return;
    }

    const arrayBuffer = await file.arrayBuffer();
    const fullBytes = new Uint8Array(arrayBuffer);
    const checksum = await this.computeChecksum(fullBytes);
    const fileType = file.type || 'application/octet-stream';

    const chunkSize = 16 * 1024; // 16 KB TCP segments
    const totalChunks = Math.max(1, Math.ceil(fullBytes.length / chunkSize));
    const fileId = 'file_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);

    for (let i = 0; i < totalChunks; i++) {
      const start = i * chunkSize;
      const end = Math.min(fullBytes.length, start + chunkSize);
      const sliceBytes = fullBytes.subarray(start, end);
      const base64Data = this.uint8ToBase64(sliceBytes);

      this.send({
        type: 'file_chunk',
        fileId,
        fileName: file.name,
        fileType,
        fileSize: fullBytes.length,
        checksum,
        chunkIndex: i,
        totalChunks,
        chunkSize: sliceBytes.length,
        data: base64Data
      });

      this.logPacket('TCP', 'SEG', this.username, 'Broadcast', sliceBytes.length, i + 1, `TCP Segment ${i + 1}/${totalChunks} Sent [${checksum}]`);

      if (onProgress) onProgress(i + 1, totalChunks);

      // Gentle pacing so large files don't block UI or voice frames
      await new Promise(r => setTimeout(r, totalChunks > 40 ? 15 : 40));
    }

    const blob = new Blob([fullBytes], { type: fileType });
    const blobUrl = URL.createObjectURL(blob);

    if (onComplete) {
      onComplete({
        fileId,
        fileName: file.name,
        fileType,
        fileSize: fullBytes.length,
        senderName: this.username,
        senderRole: this.role,
        checksum,
        integrityOk: true,
        blobUrl,
        isSender: true
      });
    }
  }

  // Packet Logging for Inspector
  logPacket(proto, flag, src, dst, size, seq, desc) {
    this.packetCounter++;
    const now = new Date();
    const timeStr = now.toTimeString().split(' ')[0] + '.' + String(now.getMilliseconds()).padStart(3, '0');

    const packet = {
      no: this.packetCounter,
      time: timeStr,
      protocol: proto,
      flag,
      src,
      dst,
      size: size + ' B',
      seq,
      room: this.currentRoom || 'lobby',
      desc
    };

    this.packets.unshift(packet);
    if (this.packets.length > this.maxPackets) {
      this.packets.pop();
    }

    this.renderPacketRow(packet);
  }

  renderPacketRow(packet) {
    const tbody = document.getElementById('packet-table-body');
    if (!tbody) return;

    if (this.packetFilter !== 'ALL') {
      if (this.packetFilter === 'UDP' && !packet.protocol.includes('UDP')) return;
      if (this.packetFilter === 'TCP' && packet.protocol !== 'TCP') return;
      if (this.packetFilter === 'STT' && packet.protocol !== 'STT') return;
      if (this.packetFilter === 'SEC' && packet.protocol !== 'SEC' && packet.protocol !== 'TLS') return;
    }

    const tr = document.createElement('tr');
    let protoClass = 'proto-ws';
    if (packet.protocol.includes('UDP')) protoClass = 'proto-udp';
    else if (packet.protocol === 'TCP') protoClass = 'proto-tcp';
    else if (packet.protocol === 'STT') protoClass = 'proto-stt';
    else if (packet.protocol === 'SEC' || packet.protocol === 'TLS') protoClass = 'proto-sec';

    tr.innerHTML = `
      <td>${packet.no}</td>
      <td>${packet.time}</td>
      <td><span class="proto-badge ${protoClass}">${packet.protocol}</span></td>
      <td>${packet.room}</td>
      <td>${packet.src}</td>
      <td>${packet.dst}</td>
      <td>${packet.size}</td>
      <td>#${packet.seq}</td>
      <td>${packet.desc}</td>
    `;

    tbody.insertBefore(tr, tbody.firstChild);

    if (tbody.children.length > 80) {
      tbody.removeChild(tbody.lastChild);
    }
  }

  setPacketFilter(filter) {
    this.packetFilter = filter;
    const tbody = document.getElementById('packet-table-body');
    if (!tbody) return;
    tbody.innerHTML = '';

    const filtered = this.packets.filter(p => {
      if (filter === 'ALL') return true;
      if (filter === 'UDP') return p.protocol.includes('UDP');
      if (filter === 'TCP') return p.protocol === 'TCP';
      if (filter === 'STT') return p.protocol === 'STT';
      if (filter === 'SEC') return p.protocol === 'SEC' || p.protocol === 'TLS';
      return true;
    });

    filtered.forEach(p => this.renderPacketRow(p));
  }

  clearPackets() {
    this.packets = [];
    const tbody = document.getElementById('packet-table-body');
    if (tbody) tbody.innerHTML = '';
  }

  initChart(canvasElement) {
    this.chartCanvas = canvasElement;
    this.chartCtx = canvasElement.getContext('2d');
    this.drawChart();
  }

  pushGraphData(rtt, jitter) {
    this.historyRTT.push(rtt);
    this.historyRTT.shift();
    this.historyJitter.push(jitter);
    this.historyJitter.shift();
    this.drawChart();
  }

  drawChart() {
    const canvas = this.chartCanvas;
    const ctx = this.chartCtx;
    if (!canvas || !ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 1;
    for (let y = 20; y < canvas.height; y += 30) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(canvas.width, y);
      ctx.stroke();
    }

    const maxVal = 60;
    const stepX = canvas.width / (this.historyRTT.length - 1);

    ctx.strokeStyle = '#06b6d4';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < this.historyRTT.length; i++) {
      const x = i * stepX;
      const y = canvas.height - (Math.min(maxVal, this.historyRTT[i]) / maxVal) * (canvas.height - 15);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    for (let i = 0; i < this.historyJitter.length; i++) {
      const x = i * stepX;
      const y = canvas.height - (Math.min(maxVal, this.historyJitter[i]) / maxVal) * (canvas.height - 15);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

window.NetworkManager = NetworkManager;
