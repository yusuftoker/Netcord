// Main Application Orchestrator (100% English + RBAC Inline Moderation + Shared Edge-STT + Clean Gaming Room)
document.addEventListener('DOMContentLoaded', () => {
  const audio = new AudioEngine();
  const stt = new STTManager();
  const net = new NetworkManager();
  const aiReport = new AISummarizerUI();

  const ROOM_META = {
    meeting: {
      name: 'Meeting Room',
      shortLabel: 'Meeting Room',
      badge: 'Balanced QoS',
      badgeClass: 'badge-blue'
    },
    gaming: {
      name: 'Gaming Room',
      shortLabel: 'Gaming Room',
      badge: 'Pure UDP',
      badgeClass: 'badge-orange'
    },
    studio: {
      name: 'Studio & Chat',
      shortLabel: 'Studio & Chat',
      badge: 'High-Fidelity',
      badgeClass: 'badge-purple'
    }
  };

  const ROLE_LABELS = {
    admin: 'ADMIN',
    manager: 'MANAGER',
    viewer: 'VIEWER'
  };

  // State
  let currentRoom = null; // null = Lobby (strictly max 1 room at a time)
  let participants = [];
  let sharedTranscripts = [];
  let onlineUsers = [];
  let auditEntries = [];
  let currentUser = null;
  let isForceMuted = false;
  let isForceDeafened = false;
  let roomsSnapshot = {
    meeting: { name: 'Meeting Room', locked: false, userCount: 0, users: [] },
    gaming: { name: 'Gaming Room', locked: false, userCount: 0, users: [] },
    studio: { name: 'Studio & Chat', locked: false, userCount: 0, users: [] }
  };
  let isPTTDown = false;
  let toastTimer = null;
  const remoteSpeakTimers = new Map();
  let sttUserPaused = true; // Manual STT start — only runs after user clicks Start STT
  let sttAutoStartTimer = null;
  const activeInterims = new Map(); // speakerId -> { speaker, text, updatedAt }
  let lastInterimSentAt = 0;
  let lastInterimSentText = '';

  // Auth DOM
  const authOverlay = document.getElementById('auth-overlay');
  const tabLogin = document.getElementById('tab-login');
  const tabRegister = document.getElementById('tab-register');
  const formLogin = document.getElementById('form-login');
  const formRegister = document.getElementById('form-register');
  const loginUsername = document.getElementById('login-username');
  const loginPassword = document.getElementById('login-password');
  const loginError = document.getElementById('login-error');
  const regUsername = document.getElementById('reg-username');
  const regDisplayName = document.getElementById('reg-displayname');
  const regPassword = document.getElementById('reg-password');
  const regRole = document.getElementById('reg-role');
  const registerError = document.getElementById('register-error');
  const securityToast = document.getElementById('security-toast');

  // Header & Banner DOM
  const httpsWarningBanner = document.getElementById('https-warning-banner');
  const httpsSwitchLink = document.getElementById('https-switch-link');
  const headerRtt = document.getElementById('val-rtt');
  const headerJitter = document.getElementById('val-jitter');
  const headerPackets = document.getElementById('val-packets');
  const headerRoomStatus = document.getElementById('header-room-status');
  const headerRoomDot = document.getElementById('header-room-dot');
  const headerRoomText = document.getElementById('header-room-text');
  const btnHeaderLeaveRoom = document.getElementById('btn-header-leave-room');
  const headerRolePill = document.getElementById('header-role-pill');

  // Sidebar & Room Views
  const channelCards = {
    meeting: document.getElementById('channel-meeting'),
    gaming: document.getElementById('channel-gaming'),
    studio: document.getElementById('channel-studio')
  };

  const roomViews = {
    lobby: document.getElementById('view-lobby'),
    meeting: document.getElementById('view-meeting'),
    gaming: document.getElementById('view-gaming'),
    studio: document.getElementById('view-studio')
  };

  const lobbyRoomsGrid = document.getElementById('lobby-rooms-grid');
  const voiceConnectedPanel = document.getElementById('voice-connected-panel');
  const voicePanelRoomName = document.getElementById('voice-panel-room-name');
  const voicePanelMicStatus = document.getElementById('voice-panel-mic-status');
  const btnLeaveRoom = document.getElementById('btn-leave-room');

  const inputUsername = document.getElementById('input-username');
  const currentUserAvatar = document.getElementById('current-user-avatar');
  const currentRoomLabel = document.getElementById('current-room-label');

  const btnToggleMic = document.getElementById('btn-toggle-mic');
  const micIconOn = document.getElementById('mic-icon-on');
  const micIconOff = document.getElementById('mic-icon-off');

  const btnToggleDeafen = document.getElementById('btn-toggle-deafen');
  const deafenIconOn = document.getElementById('deafen-icon-on');
  const deafenIconOff = document.getElementById('deafen-icon-off');

  // Meeting Room DOM
  const meetingGrid = document.getElementById('meeting-participants-grid');
  const sttDisplay = document.getElementById('stt-transcript-display');
  const sttInterimPreview = document.getElementById('stt-interim-preview');
  const sttInterimText = document.getElementById('stt-interim-text');
  const sttEngineTag = document.getElementById('stt-engine-tag');
  const sttLangSelect = document.getElementById('stt-lang-select');
  const sttWordCount = document.getElementById('stt-word-count');
  const sttBufferSize = document.getElementById('stt-buffer-size');
  const btnToggleSTT = document.getElementById('btn-toggle-stt-listen');
  const sttListenText = document.getElementById('stt-listen-text');
  const btnClearTranscripts = document.getElementById('btn-clear-transcripts');
  const btnFinishMeeting = document.getElementById('btn-finish-meeting');

  // Gaming Room DOM (Simplified)
  const gamingGrid = document.getElementById('gaming-participants-grid');
  const gamingCanvas = document.getElementById('gaming-audio-canvas');
  const gamingRttVal = document.getElementById('gaming-rtt-val');
  const gamingJitterVal = document.getElementById('gaming-jitter-val');

  // Studio Room DOM
  const studioGrid = document.getElementById('studio-participants-grid');
  const chatMessages = document.getElementById('chat-messages-container');
  const chatForm = document.getElementById('chat-input-form');
  const chatInput = document.getElementById('chat-input-text');
  const btnChatSend = document.getElementById('btn-chat-send');
  const btnSelectFile = document.getElementById('btn-trigger-file-select');
  const fileInputElement = document.getElementById('file-input-element');
  const btnSendSampleFile = document.getElementById('btn-send-sample-file');
  const fileProgressBox = document.getElementById('file-transfer-progress-box');
  const transferFileName = document.getElementById('transfer-file-name');
  const transferPacketStats = document.getElementById('transfer-packet-stats');
  const transferProgressFill = document.getElementById('transfer-progress-fill');
  const transferQuickActions = document.getElementById('transfer-quick-actions');
  const transferOpenLink = document.getElementById('transfer-open-link');
  const transferDownloadLink = document.getElementById('transfer-download-link');

  // Inspector DOM (Simplified bar — no filter buttons)
  const inspectorDrawer = document.getElementById('network-inspector');
  const btnToggleInspector = document.getElementById('btn-toggle-inspector');
  const inspectorToggleBar = document.getElementById('inspector-toggle-bar');
  const chartCanvas = document.getElementById('canvas-network-graph');

  // Modals DOM
  const modalReport = document.getElementById('modal-meeting-report');
  const reportModalContent = document.getElementById('report-modal-content');
  const btnCloseReportModal = document.getElementById('btn-close-report-modal');
  const btnExportReportMd = document.getElementById('btn-export-report-md');
  const btnPrintReport = document.getElementById('btn-print-report');

  const modalQoS = document.getElementById('modal-qos-comparison');
  const btnOpenQoSModal = document.getElementById('btn-open-qos-modal');
  const btnCloseQoSModal = document.getElementById('btn-close-qos-modal');
  const btnCloseQoSModalFooter = document.getElementById('btn-close-qos-modal-footer');

  const modalInfo = document.getElementById('modal-info');
  const btnOpenInfoModal = document.getElementById('btn-open-info-modal');
  const btnCloseInfoModal = document.getElementById('btn-close-info-modal');
  const btnCloseInfoModalFooter = document.getElementById('btn-close-info-modal-footer');

  const modalSecurity = document.getElementById('modal-security');
  const btnOpenSecurityModal = document.getElementById('btn-open-security-modal');
  const btnCloseSecurityModal = document.getElementById('btn-close-security-modal');
  const btnCloseSecurityModalFooter = document.getElementById('btn-close-security-modal-footer');
  const btnSignOut = document.getElementById('btn-sign-out');
  const secModalUser = document.getElementById('sec-modal-user');
  const secModalRole = document.getElementById('sec-modal-role');
  const secModalToken = document.getElementById('sec-modal-token');
  const secModalTls = document.getElementById('sec-modal-tls');
  const secModerationSection = document.getElementById('sec-moderation-section');
  const secRoomLocksBar = document.getElementById('sec-room-locks-bar');
  const secOnlineUsersBody = document.getElementById('sec-online-users-body');
  const secAuditLogList = document.getElementById('sec-audit-log-list');

  // Setup Visualizers
  audio.init(gamingCanvas);
  net.initChart(chartCanvas);

  function showToast(message, type = 'danger') {
    securityToast.textContent = message;
    securityToast.className = 'security-toast';
    if (type === 'ok') securityToast.classList.add('toast-ok');
    else if (type === 'warn') securityToast.classList.add('toast-warn');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => securityToast.classList.add('hidden'), 4200);
  }

  function formatBytes(bytes) {
    if (!bytes || bytes < 1024) return `${bytes || 0} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function roleBadgeHtml(role) {
    const r = role || 'viewer';
    const label = ROLE_LABELS[r] || r.toUpperCase();
    return `<span class="role-badge role-${r}">${label}</span>`;
  }

  function checkHttpsWarning(httpsPort = 3443, httpsEnabled = true) {
    const isLocalhost = ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname);
    if (httpsEnabled && window.location.protocol === 'http:' && !isLocalhost) {
      httpsSwitchLink.href = `https://${window.location.hostname}:${httpsPort}`;
      httpsWarningBanner.classList.remove('hidden');
    } else {
      httpsWarningBanner.classList.add('hidden');
    }
  }
  checkHttpsWarning(3443, true);

  document.addEventListener('click', () => {
    audio.ensureAudioContext();
  });

  // ==========================================================================
  // 1. CHAPTER 8 AUTHENTICATION (SIGN IN & REGISTER)
  // ==========================================================================
  tabLogin.addEventListener('click', () => {
    tabLogin.classList.add('active');
    tabRegister.classList.remove('active');
    formLogin.classList.remove('hidden');
    formRegister.classList.add('hidden');
    loginError.classList.add('hidden');
  });

  tabRegister.addEventListener('click', () => {
    tabRegister.classList.add('active');
    tabLogin.classList.remove('active');
    formRegister.classList.remove('hidden');
    formLogin.classList.add('hidden');
    registerError.classList.add('hidden');
  });

  document.querySelectorAll('.quick-role-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      loginUsername.value = btn.dataset.u;
      loginPassword.value = btn.dataset.p;
      formLogin.requestSubmit();
    });
  });

  formLogin.addEventListener('submit', async (e) => {
    e.preventDefault();
    loginError.classList.add('hidden');
    try {
      const resp = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: loginUsername.value.trim(),
          password: loginPassword.value
        })
      });
      const data = await resp.json();
      if (!resp.ok || !data.success) {
        loginError.textContent = data.error || 'Authentication failed.';
        loginError.classList.remove('hidden');
        return;
      }
      completeHttpAuth(data.token, data.user.displayName);
    } catch (err) {
      loginError.textContent = 'Cannot reach server: ' + err.message;
      loginError.classList.remove('hidden');
    }
  });

  formRegister.addEventListener('submit', async (e) => {
    e.preventDefault();
    registerError.classList.add('hidden');
    try {
      const resp = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: regUsername.value.trim(),
          displayName: regDisplayName.value.trim(),
          password: regPassword.value,
          role: regRole.value
        })
      });
      const data = await resp.json();
      if (!resp.ok || !data.success) {
        registerError.textContent = data.error || 'Registration failed.';
        registerError.classList.remove('hidden');
        return;
      }
      completeHttpAuth(data.token, data.user.displayName);
    } catch (err) {
      registerError.textContent = 'Cannot reach server: ' + err.message;
      registerError.classList.remove('hidden');
    }
  });

  function completeHttpAuth(token, displayName) {
    sessionStorage.setItem('netcord_token', token);
    sessionStorage.setItem('netcord_displayName', displayName);
    if (net.isConnected) {
      net.authenticate(token, displayName);
    }
  }

  function signOut() {
    if (currentRoom) leaveRoom();
    sessionStorage.removeItem('netcord_token');
    sessionStorage.removeItem('netcord_displayName');
    currentUser = null;
    isForceMuted = false;
    isForceDeafened = false;
    audio.setForceDeafened(false);
    net.isAuthenticated = false;
    net.authToken = null;
    modalSecurity.classList.add('hidden');
    authOverlay.classList.remove('hidden');
    showToast('Signed out. Select a role to sign in again.', 'warn');
  }

  btnSignOut.addEventListener('click', signOut);

  net.connect();

  // ==========================================================================
  // 2. AUDIO ENGINE CALLBACKS
  // ==========================================================================
  audio.onSpeakingChange = (isSpeaking) => {
    if (!currentRoom || !canSpeakNow()) return;
    net.sendSpeakingState(isSpeaking);
    updateUserSpeakingVisual(net.clientId || 'me', isSpeaking);
  };

  audio.onAudioPacket = (packet) => {
    if (!currentRoom || !canSpeakNow()) return;
    net.sendAudioPacket(packet);
  };

  function canSpeakNow() {
    return Boolean(currentUser && currentUser.permissions && currentUser.permissions.speak && !isForceMuted);
  }

  // ==========================================================================
  // 3. NETWORK & SECURITY CALLBACKS
  // ==========================================================================
  net.onConnected = (msg) => {
    checkHttpsWarning(msg.httpsPort || 3443, msg.httpsEnabled);

    const savedToken = sessionStorage.getItem('netcord_token');
    const savedDisplay = sessionStorage.getItem('netcord_displayName');
    if (savedToken) {
      net.authenticate(savedToken, savedDisplay);
    }
  };

  net.onAuthenticated = (msg) => {
    currentUser = {
      id: msg.id,
      username: msg.username,
      accountName: msg.accountName,
      role: msg.role,
      permissions: msg.permissions,
      tokenFingerprint: msg.tokenFingerprint,
      transportEncrypted: msg.transportEncrypted
    };
    isForceMuted = false;
    isForceDeafened = false;
    audio.setForceDeafened(false);
    auditEntries = msg.auditLog || [];

    inputUsername.value = msg.username;
    currentUserAvatar.textContent = msg.username.charAt(0).toUpperCase();
    stt.setSpeaker(msg.username);

    authOverlay.classList.add('hidden');
    applyRolePermissions();
    renderSecurityModal();
    showToast(`Signed in as ${msg.username} (${msg.permissions.label})`, 'ok');

    if (currentRoom) {
      net.joinRoom(currentRoom);
    }
  };

  net.onAuthFailed = (msg) => {
    sessionStorage.removeItem('netcord_token');
    authOverlay.classList.remove('hidden');
    loginError.textContent = msg.reason || 'Session expired. Please sign in again.';
    loginError.classList.remove('hidden');
  };

  net.onSecurityDenied = (msg) => {
    showToast(`🛡️ Access Denied (RBAC): ${msg.reason}`, 'danger');
  };

  net.onSecurityAuditEvent = (entry) => {
    auditEntries.unshift(entry);
    if (auditEntries.length > 60) auditEntries.pop();
    renderAuditLog();
  };

  net.onForceMuteUpdated = (msg) => {
    isForceMuted = Boolean(msg.forceMuted);
    if (isForceMuted) {
      audio.isSpeaking = false;
      showToast(`🔇 Your microphone was muted by ${msg.by}.`, 'warn');
    } else {
      showToast(`🎙️ Your microphone was unmuted by ${msg.by}.`, 'ok');
    }
    applyRolePermissions();
    updateMicStatusText();
    syncMeetingSttState(150);
  };

  net.onForceDeafenUpdated = (msg) => {
    isForceDeafened = Boolean(msg.forceDeafened);
    audio.setForceDeafened(isForceDeafened);
    if (isForceDeafened) {
      showToast(`🔕 You were deafened by ${msg.by}.`, 'warn');
    } else {
      showToast(`🔊 You were undeafened by ${msg.by}.`, 'ok');
    }
    applyRolePermissions();
    updateMicStatusText();
    syncMeetingSttState(150);
  };

  net.onKickedFromRoom = (msg) => {
    currentRoom = null;
    participants = [];
    audio.setTransmitting(false);
    sttUserPaused = true;
    activeInterims.clear();
    renderActiveInterims();
    syncMeetingSttState(0);
    updateRoomUI();
    renderSidebarRooms(roomsSnapshot);
    renderLobbyRooms(roomsSnapshot);
    showToast(`⛔ ${msg.reason}`, 'danger');
  };

  net.onRoleUpdated = (msg) => {
    if (!currentUser) return;
    currentUser.role = msg.role;
    currentUser.permissions = msg.permissions;
    if (msg.auditLog) auditEntries = msg.auditLog;
    applyRolePermissions();
    renderParticipants();
    renderSecurityModal();
    syncMeetingSttState(150);
    showToast(`🔑 Your role was changed to ${msg.permissions.label} by ${msg.by}.`, 'warn');
  };

  net.onRoomsUpdate = (roomsInfo, usersList = []) => {
    roomsSnapshot = roomsInfo;
    if (usersList.length > 0 || onlineUsers.length > 0) {
      onlineUsers = usersList;
    }
    renderSidebarRooms(roomsInfo);
    renderLobbyRooms(roomsInfo);
    renderSecurityModal();

    if (currentRoom && roomsInfo[currentRoom]) {
      participants = roomsInfo[currentRoom].users || [];
      renderParticipants();
    }
  };

  net.onTelemetryUpdate = (rtt, jitter, packets) => {
    headerRtt.textContent = rtt + ' ms';
    headerJitter.textContent = jitter + ' ms';
    headerPackets.textContent = packets;

    if (gamingRttVal) gamingRttVal.textContent = `${rtt} ms`;
    if (gamingJitterVal) gamingJitterVal.textContent = `${jitter} ms`;
  };

  net.onRoomJoined = (msg) => {
    currentRoom = msg.room;
    participants = msg.users || [];

    audio.setMode(currentRoom);
    audio.setTransmitting(true);

    if (currentRoom === 'meeting') {
      sharedTranscripts = msg.transcripts || [];
      sttUserPaused = true;
      activeInterims.clear();
      renderSharedTranscriptAll();
      renderActiveInterims();
      // Keep STT manual on join; user clicks Start STT when ready
      syncMeetingSttState(0);
    } else {
      sttUserPaused = true;
      activeInterims.clear();
      renderActiveInterims();
      syncMeetingSttState(0);
    }

    updateRoomUI();
    applyRolePermissions();
    renderSidebarRooms(roomsSnapshot);
    renderParticipants();
    audio.playNotification('join');
  };

  net.onRoomLeft = () => {
    currentRoom = null;
    participants = [];
    audio.setTransmitting(false);
    sttUserPaused = true;
    activeInterims.clear();
    renderActiveInterims();
    syncMeetingSttState(0);

    updateRoomUI();
    renderSidebarRooms(roomsSnapshot);
    renderLobbyRooms(roomsSnapshot);
    audio.playNotification('leave');
  };

  net.onUserJoined = (msg) => {
    if (msg.room !== currentRoom) return;
    if (!participants.some(p => p.id === msg.user.id)) {
      participants.push(msg.user);
    }
    renderParticipants();
    audio.playNotification('join');
  };

  net.onUserLeft = (msg) => {
    if (msg.room !== currentRoom) return;
    participants = participants.filter(p => p.id !== msg.id);
    if (activeInterims.has(msg.id)) {
      activeInterims.delete(msg.id);
      renderActiveInterims();
    }
    renderParticipants();
  };

  net.onSpeakingState = (userId, isSpeaking) => {
    updateUserSpeakingVisual(userId, isSpeaking);
  };

  net.onGlobalSpeakingState = (userId, roomKey, isSpeaking) => {
    const sidebarItem = document.getElementById(`sidebar-user-${userId}`);
    if (sidebarItem) {
      sidebarItem.classList.toggle('speaking', isSpeaking);
    }
  };

  // Real PCM audio playback from peers
  net.onAudioStream = (packet) => {
    if (!currentRoom || packet.room !== currentRoom) return;

    if (packet.audioData) {
      audio.playRemoteAudio(packet.senderId, packet.audioData, packet.sampleRate || 16000);
    }

    updateUserSpeakingVisual(packet.senderId, true);
    if (remoteSpeakTimers.has(packet.senderId)) {
      clearTimeout(remoteSpeakTimers.get(packet.senderId));
    }
    remoteSpeakTimers.set(
      packet.senderId,
      setTimeout(() => {
        updateUserSpeakingVisual(packet.senderId, false);
        remoteSpeakTimers.delete(packet.senderId);
      }, 280)
    );
  };

  // Shared Meeting Room Edge-STT broadcasts (independent concurrent speakers)
  net.onSttInterimBroadcast = (msg) => {
    if (currentRoom !== 'meeting' || !msg || !msg.speakerId) return;
    const text = (msg.text || '').trim();
    if (text) {
      activeInterims.set(msg.speakerId, {
        speaker: msg.speaker || 'User',
        text,
        updatedAt: Date.now()
      });
    } else {
      activeInterims.delete(msg.speakerId);
    }
    renderActiveInterims();
  };

  net.onSttEntryBroadcast = (entry) => {
    if (!entry) return;
    if (entry.speakerId && activeInterims.has(entry.speakerId)) {
      activeInterims.delete(entry.speakerId);
      renderActiveInterims();
    }
    sharedTranscripts.push(entry);
    appendSharedTranscriptRow(entry);
    updateSharedSttStats();
  };

  net.onSttCleared = () => {
    sharedTranscripts = [];
    activeInterims.clear();
    renderActiveInterims();
    stt.clearTranscripts();
    renderSharedTranscriptAll();
  };

  net.onChatMessage = (msg) => {
    const timeStr = new Date(msg.timestamp || Date.now()).toTimeString().slice(0, 5);
    const row = document.createElement('div');
    row.className = 'chat-row-modern';
    row.innerHTML = `
      <div class="chat-row-avatar">${escapeHtml((msg.senderName || 'U').charAt(0).toUpperCase())}</div>
      <div class="chat-row-body">
        <div class="chat-row-head">
          <div class="chat-row-left">
            <span class="chat-author">${escapeHtml(msg.senderName)}</span>
            ${roleBadgeHtml(msg.senderRole)}
          </div>
          <span class="chat-row-time">${timeStr}</span>
        </div>
        <div class="chat-row-text">${escapeHtml(msg.text)}</div>
      </div>
    `;
    chatMessages.appendChild(row);
    chatMessages.scrollTop = chatMessages.scrollHeight;
  };

  net.onFileChunk = (msg) => {
    fileProgressBox.classList.remove('hidden');
    if (transferQuickActions) transferQuickActions.classList.add('hidden');
    transferFileName.textContent = msg.fileName;
    transferPacketStats.textContent = `Receiving: ${msg.chunkIndex + 1} / ${msg.totalChunks} Segments`;
    const pct = Math.round(((msg.chunkIndex + 1) / msg.totalChunks) * 100);
    transferProgressFill.style.width = pct + '%';
  };

  net.onFileComplete = (fileInfo) => {
    transferPacketStats.textContent = `Delivered • ${formatBytes(fileInfo.fileSize)} • ${fileInfo.integrityOk ? '✓ Verified' : '⚠️ Checksum'}`;
    transferProgressFill.style.width = '100%';
    if (transferQuickActions && transferOpenLink && transferDownloadLink) {
      transferOpenLink.href = fileInfo.blobUrl;
      transferDownloadLink.href = fileInfo.blobUrl;
      transferDownloadLink.download = fileInfo.fileName;
      transferQuickActions.classList.remove('hidden');
    }
    renderFileAttachmentCard(fileInfo);
  };

  net.onReportReady = (report) => {
    aiReport.renderReport(report, reportModalContent);
    modalReport.classList.remove('hidden');
  };

  function renderFileAttachmentCard(fileInfo) {
    const isImage = (fileInfo.fileType || '').startsWith('image/');
    const card = document.createElement('div');
    card.className = 'file-attachment-card';

    const previewHtml = isImage
      ? `<a href="${fileInfo.blobUrl}" target="_blank" rel="noopener"><img class="file-card-preview" src="${fileInfo.blobUrl}" alt="${escapeHtml(fileInfo.fileName)}"></a>`
      : '';

    const integrityHtml = fileInfo.integrityOk
      ? `<span class="integrity-badge">✓ ${escapeHtml(fileInfo.checksum || 'Integrity OK')}</span>`
      : `<span class="integrity-badge bad">⚠️ Checksum Mismatch</span>`;

    card.innerHTML = `
      <div class="chat-author-row">
        <span class="chat-author">${escapeHtml(fileInfo.senderName)} ${fileInfo.isSender ? '(You)' : ''}</span>
        ${roleBadgeHtml(fileInfo.senderRole)}
      </div>
      <div class="file-card-top">
        <div class="file-card-icon">${isImage ? '🖼️' : '📄'}</div>
        <div class="file-card-meta">
          <div class="file-card-name" title="${escapeHtml(fileInfo.fileName)}">${escapeHtml(fileInfo.fileName)}</div>
          <div class="file-card-sub">
            <span>${formatBytes(fileInfo.fileSize)}</span>
            ${integrityHtml}
          </div>
        </div>
      </div>
      ${previewHtml}
      <div class="file-card-actions">
        <a href="${fileInfo.blobUrl}" target="_blank" rel="noopener" class="btn btn-secondary btn-xs">Open File</a>
        <a href="${fileInfo.blobUrl}" download="${escapeHtml(fileInfo.fileName)}" class="btn btn-primary btn-xs">⬇ Download</a>
      </div>
    `;

    chatMessages.appendChild(card);
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  // ==========================================================================
  // 4. SHARED MEETING STT RENDERING (AUTO PER-BROWSER & CONCURRENT SPEAKERS)
  // ==========================================================================
  function shouldAcceptLocalStt() {
    if (currentRoom !== 'meeting' || !canSpeakNow() || audio.isMuted) return false;
    // If another peer is actively speaking while our AEC-cleaned local mic is completely silent,
    // ignore speaker-bleed pickup so we don't attribute their voice to this browser.
    // When both people speak at the same time, both AEC mics are active so both pass through.
    if (remoteSpeakTimers.size > 0 && !audio.wasLocalMicActive(3500)) {
      return false;
    }
    return true;
  }

  function clearLocalInterimBroadcast() {
    const myId = net.clientId || 'me';
    if (activeInterims.has(myId)) {
      activeInterims.delete(myId);
      renderActiveInterims();
    }
    if (lastInterimSentText) {
      lastInterimSentText = '';
      lastInterimSentAt = 0;
      if (currentRoom === 'meeting') net.sendSttInterim('');
    }
  }

  function syncMeetingSttState(delayMs = 0) {
    if (sttAutoStartTimer) {
      clearTimeout(sttAutoStartTimer);
      sttAutoStartTimer = null;
    }

    const shouldRun = currentRoom === 'meeting' && canSpeakNow() && !audio.isMuted && !sttUserPaused;
    if (!shouldRun) {
      if (stt.isListening) {
        stt.stop();
        updateSTTButtonState(false);
      }
      clearLocalInterimBroadcast();
      return;
    }

    if (stt.isListening || !stt.isSupported) {
      updateSTTButtonState(stt.isListening);
      return;
    }

    const startNow = () => {
      sttAutoStartTimer = null;
      if (currentRoom !== 'meeting' || !canSpeakNow() || audio.isMuted || sttUserPaused || stt.isListening) return;
      const res = stt.start();
      updateSTTButtonState(Boolean(res && res.listening));
    };

    if (delayMs > 0) {
      sttAutoStartTimer = setTimeout(startNow, delayMs);
    } else {
      startNow();
    }
  }

  function renderActiveInterims() {
    if (!sttInterimPreview || !sttInterimText) return;
    const now = Date.now();
    for (const [id, item] of activeInterims.entries()) {
      if (!item.text || (now - item.updatedAt) > 8000) {
        activeInterims.delete(id);
      }
    }

    if (activeInterims.size === 0) {
      sttInterimText.innerHTML = '';
      sttInterimPreview.classList.add('hidden');
      return;
    }

    const rowsHtml = Array.from(activeInterims.entries()).map(([id, item]) => {
      const isMe = id === net.clientId || id === 'me';
      return `<div class="stt-interim-row"><span class="stt-interim-speaker">${escapeHtml(item.speaker)}${isMe ? ' (You)' : ''}:</span> <span>${escapeHtml(item.text)}</span></div>`;
    }).join('');

    sttInterimText.innerHTML = rowsHtml;
    sttInterimPreview.classList.remove('hidden');
  }

  // Local browser Web Speech API captures ONLY this user's speech -> streams live interim + sends final sentence independently
  stt.onTranscriptAdded = (entry) => {
    clearLocalInterimBroadcast();
    if (shouldAcceptLocalStt()) {
      net.sendSttEntry(entry.text);
    }
  };

  stt.onInterimUpdate = (interimText) => {
    const clean = (interimText || '').trim();
    if (!clean || !shouldAcceptLocalStt()) {
      clearLocalInterimBroadcast();
      return;
    }

    const myId = net.clientId || 'me';
    activeInterims.set(myId, {
      speaker: net.username || stt.currentSpeaker,
      text: clean,
      updatedAt: Date.now()
    });
    renderActiveInterims();

    const now = Date.now();
    if (clean !== lastInterimSentText && (now - lastInterimSentAt) >= 180) {
      lastInterimSentText = clean;
      lastInterimSentAt = now;
      net.sendSttInterim(clean);
    }
  };

  stt.onStatusChange = (status, detail) => {
    if (sttEngineTag) {
      if (status === 'idle' || !detail) {
        sttEngineTag.classList.add('hidden');
      } else {
        sttEngineTag.textContent = detail;
        sttEngineTag.classList.remove('hidden');
      }
    }
    if (status === 'error') {
      updateSTTButtonState(false);
      showToast(`🎙️ ${detail}`, 'warn');
    }
  };

  if (sttLangSelect) {
    sttLangSelect.value = stt.lang || 'en-US';
    sttLangSelect.addEventListener('change', () => {
      stt.setLanguage(sttLangSelect.value);
      showToast(`STT language set to ${sttLangSelect.value}`, 'ok');
    });
  }

  function renderSharedTranscriptAll() {
    if (!sttDisplay) return;
    if (sharedTranscripts.length === 0) {
      sttDisplay.innerHTML = `
        <div class="empty-stt-hint">
          Click <strong>Start STT</strong> and speak.
        </div>
      `;
    } else {
      sttDisplay.innerHTML = '';
      sharedTranscripts.forEach(entry => appendSharedTranscriptRow(entry));
    }
    updateSharedSttStats();
  }

  function appendSharedTranscriptRow(entry) {
    if (!sttDisplay) return;
    const hint = sttDisplay.querySelector('.empty-stt-hint');
    if (hint) hint.remove();

    const isOther = entry.speakerId && entry.speakerId !== net.clientId;
    const row = document.createElement('div');
    row.className = `stt-bubble-row ${isOther ? 'is-other' : ''}`;
    row.innerHTML = `
      <div class="stt-bubble-avatar">${escapeHtml((entry.speaker || 'U').charAt(0).toUpperCase())}</div>
      <div class="stt-bubble">
        <div class="stt-bubble-meta">
          <span class="stt-bubble-speaker">${escapeHtml(entry.speaker)} ${entry.speakerId === net.clientId ? '(You)' : ''}</span>
          ${roleBadgeHtml(entry.role)}
          <span class="stt-bubble-time">${escapeHtml(entry.timeStr || '')}</span>
        </div>
        <div class="stt-bubble-text">"${escapeHtml(entry.text)}"</div>
      </div>
    `;
    sttDisplay.appendChild(row);
    sttDisplay.scrollTop = sttDisplay.scrollHeight;
  }

  function updateSharedSttStats() {
    const totalWords = sharedTranscripts.reduce((sum, item) => sum + (item.words || (item.text || '').split(/\s+/).filter(Boolean).length), 0);
    const totalChars = sharedTranscripts.reduce((sum, item) => sum + (item.text || '').length, 0);
    const kb = ((totalChars * 2 + sharedTranscripts.length * 48) / 1024).toFixed(1);
    sttWordCount.textContent = `Words: ${totalWords}`;
    sttBufferSize.textContent = `${kb} KB`;
  }

  // ==========================================================================
  // 5. ROLE-BASED ACCESS CONTROL (RBAC) UI SYNC
  // ==========================================================================
  function applyRolePermissions() {
    if (!currentUser || !currentUser.permissions) return;
    const p = currentUser.permissions;

    headerRolePill.textContent = ROLE_LABELS[currentUser.role] || currentUser.role.toUpperCase();
    headerRolePill.className = `role-badge role-${currentUser.role}`;

    const isAdminUser = currentUser.role === 'admin';
    const speakAllowed = p.speak && !isForceMuted;
    // Administrators can always click their own bottom-left mic button to override a force-mute!
    btnToggleMic.disabled = isAdminUser ? false : !speakAllowed;
    if (!p.speak) {
      btnToggleMic.title = 'Viewer role is listen-only (Microphone restricted by RBAC)';
      micIconOn.classList.add('hidden');
      micIconOff.classList.remove('hidden');
      btnToggleMic.classList.add('active');
    } else if (isForceMuted) {
      btnToggleMic.title = isAdminUser
        ? 'Muted by Moderator — Click to unmute yourself (Admin Override)'
        : 'Muted by Manager/Administrator';
      micIconOn.classList.add('hidden');
      micIconOff.classList.remove('hidden');
      btnToggleMic.classList.add('active');
    } else {
      btnToggleMic.title = 'Mute / Unmute Microphone';
      micIconOn.classList.toggle('hidden', audio.isMuted);
      micIconOff.classList.toggle('hidden', !audio.isMuted);
      btnToggleMic.classList.toggle('active', audio.isMuted);
    }

    // Deafen state sync (Administrators can always click their own bottom-left deafen button to override force-deafen!)
    const effectivelyDeafened = audio.isDeafened || isForceDeafened;
    deafenIconOn.classList.toggle('hidden', effectivelyDeafened);
    deafenIconOff.classList.toggle('hidden', !effectivelyDeafened);
    btnToggleDeafen.classList.toggle('active', effectivelyDeafened);
    btnToggleDeafen.disabled = isAdminUser ? false : isForceDeafened;
    btnToggleDeafen.title = isForceDeafened
      ? (isAdminUser ? 'Deafened by Moderator — Click to undeafen yourself (Admin Override)' : 'Deafened by Manager/Administrator')
      : 'Deafen / Undeafen Audio';

    // Chat permission
    chatInput.disabled = !p.chat;
    btnChatSend.disabled = !p.chat;
    chatInput.placeholder = p.chat ? 'Message...' : 'Read-only (Viewer)';

    // File Upload permission
    btnSelectFile.disabled = !p.uploadFile;
    btnSendSampleFile.disabled = !p.uploadFile;

    // Meeting STT & AI Report permissions
    btnToggleSTT.disabled = !speakAllowed;
    btnClearTranscripts.disabled = !p.manageRooms;
    btnFinishMeeting.disabled = !p.generateReport;

    updateMicStatusText();
  }

  function renderSecurityModal() {
    if (!currentUser) return;
    secModalUser.textContent = `${currentUser.username} (@${currentUser.accountName})`;
    secModalRole.innerHTML = `${roleBadgeHtml(currentUser.role)} <span style="font-weight:500;color:var(--text-muted);">${currentUser.permissions.label}</span>`;
    secModalToken.textContent = currentUser.tokenFingerprint || 'HS256-OK';
    secModalTls.textContent = currentUser.transportEncrypted ? '🔒 TLS/HTTPS Encrypted (WSS)' : '⚠️ Plain HTTP (Switch to HTTPS)';

    const canModerate = Boolean(currentUser.permissions && currentUser.permissions.manageRooms);
    const isAdmin = Boolean(currentUser.permissions && currentUser.permissions.kickUsers);

    secModerationSection.classList.toggle('hidden', !canModerate);
    if (canModerate) {
      secRoomLocksBar.innerHTML = ['meeting', 'gaming', 'studio'].map(key => {
        const r = roomsSnapshot[key] || { name: ROOM_META[key].name, locked: false };
        return `
          <button class="btn ${r.locked ? 'btn-danger' : 'btn-secondary'} btn-xs sec-lock-btn" data-room="${key}">
            ${r.locked ? '🔒 Unlock' : '🔓 Lock'} ${ROOM_META[key].name}
          </button>
        `;
      }).join('');

      secRoomLocksBar.querySelectorAll('.sec-lock-btn').forEach(btn => {
        btn.addEventListener('click', () => net.toggleRoomLock(btn.dataset.room));
      });

      secOnlineUsersBody.innerHTML = onlineUsers.map(u => {
        const isMe = u.id === net.clientId;
        const roomName = u.currentRoom && ROOM_META[u.currentRoom] ? ROOM_META[u.currentRoom].name : 'Lobby';
        const roleSelectHtml = isAdmin && !isMe
          ? `<select class="sec-role-select" data-uid="${u.id}">
               <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Administrator</option>
               <option value="manager" ${u.role === 'manager' ? 'selected' : ''}>Manager</option>
               <option value="viewer" ${u.role === 'viewer' ? 'selected' : ''}>Viewer</option>
             </select>`
          : roleBadgeHtml(u.role);

        const actionsHtml = isMe
          ? '<span class="tag">Current Session</span>'
          : `<div class="sec-mod-actions">
               <button class="btn btn-secondary btn-xs sec-mute-btn" data-uid="${u.id}">${u.forceMuted ? 'Unmute' : 'Mute'}</button>
               <button class="btn btn-secondary btn-xs sec-deafen-btn" data-uid="${u.id}">${u.forceDeafened ? 'Undeafen' : 'Deafen'}</button>
               ${isAdmin ? `<button class="btn btn-danger btn-xs sec-kick-btn" data-uid="${u.id}">Kick</button>` : ''}
             </div>`;

        return `
          <tr>
            <td><strong>${escapeHtml(u.username)}</strong> ${isMe ? '(You)' : ''}</td>
            <td>${roleSelectHtml}</td>
            <td>${roomName}</td>
            <td>${actionsHtml}</td>
          </tr>
        `;
      }).join('');

      secOnlineUsersBody.querySelectorAll('.sec-mute-btn').forEach(btn => {
        btn.addEventListener('click', () => net.forceMuteUser(btn.dataset.uid));
      });
      secOnlineUsersBody.querySelectorAll('.sec-deafen-btn').forEach(btn => {
        btn.addEventListener('click', () => net.forceDeafenUser(btn.dataset.uid));
      });
      secOnlineUsersBody.querySelectorAll('.sec-kick-btn').forEach(btn => {
        btn.addEventListener('click', () => net.kickUser(btn.dataset.uid));
      });
      secOnlineUsersBody.querySelectorAll('.sec-role-select').forEach(sel => {
        sel.addEventListener('change', () => net.changeUserRole(sel.dataset.uid, sel.value));
      });
    }

    renderAuditLog();
  }

  function renderAuditLog() {
    if (!secAuditLogList) return;
    if (!currentUser || !currentUser.permissions || !currentUser.permissions.viewAuditLog) {
      secAuditLogList.innerHTML = '<div class="channel-empty-note">Security Audit Log requires Manager or Administrator privileges (RBAC Protected).</div>';
      return;
    }
    if (auditEntries.length === 0) {
      secAuditLogList.innerHTML = '<div class="channel-empty-note">No security events recorded yet.</div>';
      return;
    }
    secAuditLogList.innerHTML = auditEntries.map(e => `
      <div class="sec-audit-row ${e.severity || 'info'}">
        <span>[${escapeHtml(e.timeStr)}]</span>
        <strong>${escapeHtml(e.eventType)}</strong>
        <span>(${escapeHtml(e.actor)} / ${escapeHtml((e.role || '').toUpperCase())}):</span>
        <span>${escapeHtml(e.detail)}</span>
      </div>
    `).join('');
  }

  // ==========================================================================
  // 6. STRICT SINGLE-ROOM JOIN & LEAVE FLOW
  // ==========================================================================
  async function joinRoom(roomKey) {
    if (!ROOM_META[roomKey] || !net.isAuthenticated) return;
    if (currentRoom === roomKey) return;

    audio.ensureAudioContext();

    if (canSpeakNow()) {
      const micRes = await audio.startMicrophone();
      updateMicStatusText(micRes);
    } else {
      updateMicStatusText();
    }

    if (roomKey !== 'meeting' && stt.isListening) {
      stt.stop();
      updateSTTButtonState(false);
      if (roomKey === 'gaming') {
        net.logPacket('UDP', 'SWITCH', net.username, 'System', 40, 0, 'Switched to Gaming Room: Edge STT paused.');
      }
    }

    net.joinRoom(roomKey);
  }

  function leaveRoom() {
    if (!currentRoom) return;
    audio.setTransmitting(false);
    net.leaveRoom();
  }

  function updateMicStatusText(micRes = null) {
    if (!voicePanelMicStatus) return;
    voicePanelMicStatus.classList.remove('mic-error');

    if (isForceDeafened) {
      voicePanelMicStatus.classList.add('mic-error');
      voicePanelMicStatus.textContent = '🔕 Deafened by Moderator';
      return;
    }

    if (currentUser && currentUser.permissions && !currentUser.permissions.speak) {
      voicePanelMicStatus.textContent = '👁️ Viewer Mode (Listen-Only)';
      return;
    }

    if (isForceMuted) {
      voicePanelMicStatus.classList.add('mic-error');
      voicePanelMicStatus.textContent = '🔇 Muted by Moderator';
      return;
    }

    if (audio.isDeafened) {
      voicePanelMicStatus.textContent = '🔇 Output Deafened';
      return;
    }

    if (audio.micReady) {
      if (audio.isMuted) {
        voicePanelMicStatus.textContent = '🔇 Microphone Muted';
      } else {
        const rate = currentRoom === 'studio' ? '24 kHz HQ' : '16 kHz PCM';
        voicePanelMicStatus.textContent = `🎙️ Microphone Active (${rate})`;
      }
      return;
    }

    const reason = (micRes && micRes.reason) || audio.micError;
    voicePanelMicStatus.classList.add('mic-error');
    if (reason === 'insecure_context') {
      voicePanelMicStatus.textContent = '⚠️ HTTPS required for Mic (Listening active)';
    } else if (reason === 'NotAllowedError' || reason === 'PermissionDeniedError') {
      voicePanelMicStatus.textContent = '⚠️ Microphone permission denied';
    } else if (reason === 'NotFoundError') {
      voicePanelMicStatus.textContent = '⚠️ No microphone found (Listening active)';
    } else {
      voicePanelMicStatus.textContent = '⚠️ Microphone inactive (Click mic icon)';
    }
  }

  function updateRoomUI() {
    ['meeting', 'gaming', 'studio'].forEach(key => {
      const card = channelCards[key];
      const badge = document.getElementById(`joined-badge-${key}`);
      const isHere = currentRoom === key;

      if (card) {
        card.classList.toggle('active', isHere);
        card.classList.toggle('joined', isHere);
      }
      if (badge) {
        badge.classList.toggle('hidden', !isHere);
      }
    });

    Object.keys(roomViews).forEach(key => {
      if (!roomViews[key]) return;
      const shouldShow = currentRoom ? (key === currentRoom) : (key === 'lobby');
      roomViews[key].classList.toggle('active', shouldShow);
    });

    if (currentRoom && ROOM_META[currentRoom]) {
      const meta = ROOM_META[currentRoom];
      headerRoomStatus.classList.add('in-room');
      headerRoomDot.classList.remove('gray');
      headerRoomDot.classList.add('green');
      headerRoomText.textContent = meta.name;
      btnHeaderLeaveRoom.classList.remove('hidden');

      voiceConnectedPanel.classList.remove('hidden');
      voicePanelRoomName.textContent = meta.name;
      currentRoomLabel.textContent = meta.name;
      updateMicStatusText();
    } else {
      headerRoomStatus.classList.remove('in-room');
      headerRoomDot.classList.remove('green');
      headerRoomDot.classList.add('gray');
      headerRoomText.textContent = 'Lobby';
      btnHeaderLeaveRoom.classList.add('hidden');

      voiceConnectedPanel.classList.add('hidden');
      currentRoomLabel.textContent = 'Lobby';
    }
  }

  function renderSidebarRooms(roomsInfo) {
    ['meeting', 'gaming', 'studio'].forEach(roomKey => {
      const room = roomsInfo[roomKey] || { users: [], userCount: 0, locked: false };
      const users = room.users || [];

      const countEl = document.getElementById(`count-${roomKey}`);
      if (countEl) {
        countEl.textContent = `${users.length}`;
        countEl.classList.toggle('has-users', users.length > 0);
      }

      const lockEl = document.getElementById(`lock-badge-${roomKey}`);
      if (lockEl) {
        lockEl.classList.toggle('hidden', !room.locked);
      }

      const listEl = document.getElementById(`sidebar-users-${roomKey}`);
      if (!listEl) return;

      if (users.length === 0) {
        listEl.innerHTML = '';
        return;
      }

      listEl.innerHTML = users.map(u => {
        const isMe = u.id === net.clientId;
        const statusIcons = `${u.forceMuted ? '🔇' : ''}${u.forceDeafened ? '🔕' : ''}`;
        return `
          <div class="channel-user-item ${isMe ? 'is-me' : ''} ${u.isSpeaking ? 'speaking' : ''}" id="sidebar-user-${u.id}">
            <span class="channel-user-avatar">${escapeHtml(u.username.charAt(0).toUpperCase())}</span>
            <span class="channel-user-name">${escapeHtml(u.username)} ${isMe ? '<span class="channel-user-me-tag">(You)</span>' : ''} ${statusIcons}</span>
            ${roleBadgeHtml(u.role)}
            <span class="channel-user-speaking-dot"></span>
          </div>
        `;
      }).join('');
    });
  }

  function renderLobbyRooms(roomsInfo) {
    if (!lobbyRoomsGrid) return;

    lobbyRoomsGrid.innerHTML = ['meeting', 'gaming', 'studio'].map(roomKey => {
      const meta = ROOM_META[roomKey];
      const room = roomsInfo[roomKey] || { users: [], userCount: 0, locked: false };
      const users = room.users || [];

      const rosterHtml = users.length > 0
        ? `<div class="lobby-user-chips">${users.map(u => `<span class="lobby-user-chip">🟢 ${escapeHtml(u.username)}</span>`).join('')}</div>`
        : `<div class="channel-empty-note">Empty</div>`;

      return `
        <div class="lobby-room-card">
          <div class="lobby-room-top">
            <div class="lobby-room-title">${room.locked ? '🔒 ' : ''}${meta.name}</div>
            <span class="badge ${meta.badgeClass}">${meta.badge}</span>
          </div>
          <div class="lobby-room-roster">
            ${rosterHtml}
          </div>
          <button class="btn btn-primary btn-block lobby-join-btn" data-room="${roomKey}">
            ${room.locked ? '🔒 Locked' : 'Join'}
          </button>
        </div>
      `;
    }).join('');

    lobbyRoomsGrid.querySelectorAll('.lobby-join-btn').forEach(btn => {
      btn.addEventListener('click', () => joinRoom(btn.dataset.room));
    });
  }

  Object.keys(channelCards).forEach(roomKey => {
    channelCards[roomKey].addEventListener('click', () => joinRoom(roomKey));
  });

  btnLeaveRoom.addEventListener('click', leaveRoom);
  btnHeaderLeaveRoom.addEventListener('click', leaveRoom);
  document.querySelectorAll('.btn-leave-room-trigger').forEach(btn => {
    btn.addEventListener('click', leaveRoom);
  });

  // ==========================================================================
  // 7. USER PROFILE, MIC & DEAFEN CONTROLS
  // ==========================================================================
  function applyUsernameChange() {
    const newName = inputUsername.value.trim() || 'User';
    inputUsername.value = newName;
    sessionStorage.setItem('netcord_displayName', newName);
    currentUserAvatar.textContent = newName.charAt(0).toUpperCase();
    stt.setSpeaker(newName);
    net.setUsername(newName);
  }

  inputUsername.addEventListener('change', applyUsernameChange);
  inputUsername.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      inputUsername.blur();
    }
  });

  btnToggleMic.addEventListener('click', async () => {
    // Allow Administrators to self-unmute when force-muted by another Admin/Moderator
    if (isForceMuted && currentUser && currentUser.role === 'admin') {
      net.selfUnmute();
      if (audio.isMuted) audio.toggleMute();
      syncMeetingSttState(150);
      return;
    }

    if (!canSpeakNow()) {
      showToast('🛡️ Your current role cannot transmit voice audio.', 'danger');
      return;
    }

    if (!audio.micReady) {
      const res = await audio.startMicrophone();
      updateMicStatusText(res);
      if (!res.ok) {
        if (res.reason === 'insecure_context') {
          alert('Browsers block microphone access over plain HTTP on LAN/Hamachi. Please click "Switch to HTTPS" in the top banner.');
        } else {
          alert('Could not access microphone: ' + (res.message || res.reason));
        }
        return;
      }
      micIconOn.classList.remove('hidden');
      micIconOff.classList.add('hidden');
      btnToggleMic.classList.remove('active');
      syncMeetingSttState(300);
      return;
    }

    const isMuted = audio.toggleMute();
    micIconOn.classList.toggle('hidden', isMuted);
    micIconOff.classList.toggle('hidden', !isMuted);
    btnToggleMic.classList.toggle('active', isMuted);
    updateMicStatusText();
    renderParticipants();
    syncMeetingSttState(150);
  });

  btnToggleDeafen.addEventListener('click', () => {
    // Allow Administrators to self-undeafen when force-deafened by another Admin/Moderator
    if (isForceDeafened && currentUser && currentUser.role === 'admin') {
      net.selfUndeafen();
      if (audio.isDeafened) audio.toggleDeafen();
      return;
    }
    if (isForceDeafened) return;
    const isDeafened = audio.toggleDeafen();
    deafenIconOn.classList.toggle('hidden', isDeafened);
    deafenIconOff.classList.toggle('hidden', !isDeafened);
    btnToggleDeafen.classList.toggle('active', isDeafened);
    updateMicStatusText();
  });

  // ==========================================================================
  // 8. MEETING ROOM ACTIONS
  // ==========================================================================
  btnToggleSTT.addEventListener('click', () => {
    if (!canSpeakNow()) {
      showToast('🛡️ Your current role cannot transmit Edge-STT speech.', 'danger');
      return;
    }
    if (stt.isListening) {
      sttUserPaused = true;
      stt.stop();
      clearLocalInterimBroadcast();
      updateSTTButtonState(false);
      return;
    }
    if (audio.isMuted) {
      showToast('🔇 Unmute your microphone to start STT.', 'warn');
      return;
    }
    sttUserPaused = false;
    const res = stt.start();
    if (!res.success && res.reason === 'unsupported') {
      alert('Your browser does not support Web Speech API natively or requires HTTPS (use Chrome/Edge over HTTPS).');
      return;
    }
    updateSTTButtonState(Boolean(res.listening));
  });

  function updateSTTButtonState(listening) {
    if (listening) {
      sttListenText.textContent = 'Stop STT';
      btnToggleSTT.classList.add('btn-primary');
      btnToggleSTT.classList.remove('btn-secondary');
    } else {
      sttListenText.textContent = 'Start STT';
      btnToggleSTT.classList.remove('btn-primary');
      btnToggleSTT.classList.add('btn-secondary');
    }
  }

  btnClearTranscripts.addEventListener('click', () => {
    net.clearSharedStt();
  });

  btnFinishMeeting.addEventListener('click', () => {
    net.requestMeetingReport(sharedTranscripts, {
      title: 'Meeting Summary Report'
    });
  });

  // Gaming Push-to-Talk (Spacebar)
  window.addEventListener('keydown', (e) => {
    if (currentRoom === 'gaming' && canSpeakNow() && e.code === 'Space' && !isPTTDown && document.activeElement.tagName !== 'INPUT') {
      e.preventDefault();
      isPTTDown = true;
      audio.forceTransmit = true;
      net.sendSpeakingState(true);
      updateUserSpeakingVisual(net.clientId || 'me', true);
    }
  });

  window.addEventListener('keyup', (e) => {
    if (currentRoom === 'gaming' && e.code === 'Space' && isPTTDown && document.activeElement.tagName !== 'INPUT') {
      e.preventDefault();
      isPTTDown = false;
      audio.forceTransmit = false;
      net.sendSpeakingState(false);
      updateUserSpeakingVisual(net.clientId || 'me', false);
    }
  });

  // ==========================================================================
  // 9. STUDIO ROOM: SCROLLABLE CHAT & REAL DOWNLOADABLE FILE TRANSFER
  // ==========================================================================
  chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = chatInput.value.trim();
    if (!text) return;
    net.sendChatMessage(text);
    chatInput.value = '';
  });

  btnSelectFile.addEventListener('click', () => fileInputElement.click());
  fileInputElement.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    initiateFileTransfer(file);
    fileInputElement.value = '';
  });

  btnSendSampleFile.addEventListener('click', () => {
    const sampleText = [
      'NetCord - Computer Networks Course Project',
      'Chapter 8 Network Security & QoS Verification Report',
      '====================================================',
      'Transport Protocols: UDP/RTP (Voice) + TCP (Chat & Segmented File Transfer)',
      'Security Stack: TLS/HTTPS, Salted scrypt Passwords, HMAC-SHA256 Session Tokens, RBAC (Admin/Manager/Viewer), SHA-256 Integrity Checksum',
      '',
      'Sample Network Telemetry Log:',
      ...Array.from({ length: 120 }, (_, i) => `Packet #${i + 1} | Protocol: TCP-SEG | Chunk: 16KB | Integrity: SHA-256 VERIFIED | Status: ACK`)
    ].join('\n');
    const blob = new Blob([sampleText], { type: 'text/plain;charset=utf-8' });
    const file = new File([blob], 'NetCord_QoS_Security_Report.txt', { type: 'text/plain' });
    initiateFileTransfer(file);
  });

  function initiateFileTransfer(file) {
    fileProgressBox.classList.remove('hidden');
    if (transferQuickActions) transferQuickActions.classList.add('hidden');
    transferFileName.textContent = file.name;
    transferProgressFill.style.width = '0%';

    net.sendFileInChunks(
      file,
      (sent, total) => {
        transferPacketStats.textContent = `Sending: ${sent} / ${total} Segments`;
        const pct = Math.round((sent / total) * 100);
        transferProgressFill.style.width = pct + '%';
      },
      (completedInfo) => {
        transferPacketStats.textContent = `Delivered • ${formatBytes(completedInfo.fileSize)} • ✓ Verified`;
        if (transferQuickActions && transferOpenLink && transferDownloadLink) {
          transferOpenLink.href = completedInfo.blobUrl;
          transferDownloadLink.href = completedInfo.blobUrl;
          transferDownloadLink.download = completedInfo.fileName;
          transferQuickActions.classList.remove('hidden');
        }
        renderFileAttachmentCard(completedInfo);
      }
    );
  }

  // ==========================================================================
  // 10. PARTICIPANT CARDS WITH INLINE SQUARE MODERATION BUTTONS
  // ==========================================================================
  function buildModerationControlsHtml(u) {
    if (u.isMe || !currentUser || !currentUser.permissions) return '';
    const perms = currentUser.permissions;
    const isAdmin = Boolean(perms.kickUsers);
    const canMuteDeafen = Boolean(perms.manageRooms) && !(u.role === 'admin' && !isAdmin);

    if (!canMuteDeafen && !isAdmin) return '';

    const muteBtn = canMuteDeafen ? `
      <button type="button" class="p-mod-btn mod-mute ${u.forceMuted ? 'active' : ''}" data-mod-action="mute" data-uid="${u.id}" title="${u.forceMuted ? 'Unmute Microphone' : 'Mute Microphone'}">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2">
          <line x1="1" y1="1" x2="23" y2="23"></line>
          <path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"></path>
          <path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"></path>
          <line x1="12" y1="19" x2="12" y2="23"></line>
        </svg>
      </button>
    ` : '';

    const deafenBtn = canMuteDeafen ? `
      <button type="button" class="p-mod-btn mod-deafen ${u.forceDeafened ? 'active' : ''}" data-mod-action="deafen" data-uid="${u.id}" title="${u.forceDeafened ? 'Undeafen Audio' : 'Deafen User'}">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2">
          <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
          <line x1="23" y1="9" x2="17" y2="15"></line>
          <line x1="17" y1="9" x2="23" y2="15"></line>
        </svg>
      </button>
    ` : '';

    const kickBtn = isAdmin ? `
      <button type="button" class="p-mod-btn mod-kick" data-mod-action="kick" data-uid="${u.id}" title="Kick from Room">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2">
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
          <polyline points="16 17 21 12 16 7"></polyline>
          <line x1="21" y1="12" x2="9" y2="12"></line>
        </svg>
      </button>
    ` : '';

    return `<div class="p-mod-controls">${muteBtn}${deafenBtn}${kickBtn}</div>`;
  }

  function buildStatusFlagsHtml(u) {
    const flags = [];
    if (u.forceMuted) flags.push('<span class="p-flag-pill">🔇 Muted</span>');
    if (u.forceDeafened) flags.push('<span class="p-flag-pill">🔕 Deafened</span>');
    return flags.length > 0 ? `<div class="p-status-flags">${flags.join('')}</div>` : '';
  }

  function renderMeetingCardHtml(u) {
    let statusClass = 'is-listening';
    let statusLabel = 'Listening';
    if (u.forceDeafened) { statusClass = 'is-muted'; statusLabel = '🔕 Deafened'; }
    else if (u.forceMuted || (u.isMe && audio.isMuted)) { statusClass = 'is-muted'; statusLabel = '🔇 Muted'; }
    else if (u.isSpeaking) { statusClass = 'is-speaking'; statusLabel = 'Speaking'; }

    const eqBars = '<span></span>'.repeat(7);
    const modHtml = buildModerationControlsHtml(u);

    return `
      <div class="meeting-user-card ${u.isSpeaking ? 'speaking' : ''}" id="p-card-${u.id}">
        <div class="meeting-card-main">
          <div class="meeting-avatar">${escapeHtml(u.username.charAt(0).toUpperCase())}</div>
          <div class="meeting-card-info">
            <div class="meeting-card-name-row">
              <span class="meeting-card-name">${escapeHtml(u.username)} ${u.isMe ? '(You)' : ''}</span>
              ${roleBadgeHtml(u.role)}
            </div>
            <span class="meeting-status-pill ${statusClass}">${statusLabel}</span>
          </div>
          <div class="eq-bars-mini">${eqBars}</div>
        </div>
        ${modHtml}
      </div>
    `;
  }

  function renderGamingPlayerHtml(u) {
    const modHtml = buildModerationControlsHtml(u);
    const statusIcons = `${u.forceMuted ? '🔇' : ''}${u.forceDeafened ? '🔕' : ''}`;
    return `
      <div class="gaming-player-card ${u.isSpeaking ? 'speaking' : ''}" id="p-gaming-${u.id}">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" style="color:${u.isSpeaking ? '#10b981' : 'var(--text-muted)'};"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
        <span>${escapeHtml(u.username)} ${u.isMe ? '(You)' : ''} ${statusIcons}</span>
        ${roleBadgeHtml(u.role)}
        ${modHtml}
      </div>
    `;
  }

  function renderStudioCardHtml(u) {
    const barsHtml = Array.from({ length: 24 }, (_, idx) => `<span class="${idx < 16 ? 'lit' : ''}"></span>`).join('');
    const modHtml = buildModerationControlsHtml(u);
    const selfMuteBtn = u.isMe
      ? `<button type="button" class="btn btn-secondary btn-xs btn-block studio-self-mute-btn">${audio.isMuted ? '🎙️ Unmute' : '🔇 Mute'}</button>`
      : '';

    return `
      <div class="studio-voice-card ${u.isSpeaking ? 'speaking' : ''}" id="p-studio-${u.id}">
        <div class="studio-vc-top">
          <div class="studio-vc-avatar">${escapeHtml(u.username.charAt(0).toUpperCase())}</div>
          <div>
            <div class="studio-vc-name">${escapeHtml(u.username)} ${u.isMe ? '(You)' : ''}</div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              ${roleBadgeHtml(u.role)}
              ${buildStatusFlagsHtml(u)}
            </div>
          </div>
        </div>
        <div>
          <div class="studio-eq-box">
            <div class="studio-eq-bars">${barsHtml}</div>
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" style="color:var(--text-muted);flex-shrink:0;"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/></svg>
          </div>
        </div>
        <div class="studio-vc-footer">
          ${selfMuteBtn || modHtml}
        </div>
      </div>
    `;
  }

  function renderParticipants() {
    if (!currentRoom) return;

    const realPeers = participants.filter(p => p.id !== net.clientId);
    const myRole = currentUser ? currentUser.role : 'viewer';
    const allUsers = [
      {
        id: net.clientId || 'me',
        username: net.username,
        role: myRole,
        isMe: true,
        isSpeaking: audio.isSpeaking,
        forceMuted: isForceMuted,
        forceDeafened: isForceDeafened
      },
      ...realPeers.map(p => ({ ...p, isMe: false }))
    ];

    if (meetingGrid) {
      meetingGrid.innerHTML = allUsers.map(u => renderMeetingCardHtml(u)).join('');
    }
    if (gamingGrid) {
      gamingGrid.innerHTML = allUsers.map(u => renderGamingPlayerHtml(u)).join('');
    }
    if (studioGrid) {
      studioGrid.innerHTML = allUsers.map(u => renderStudioCardHtml(u)).join('');
    }
  }

  // Event delegation for inline square Mute / Deafen / Kick buttons + Studio self-mute
  function handleGridModerationClick(e) {
    if (e.target.closest('.studio-self-mute-btn')) {
      btnToggleMic.click();
      return;
    }
    const btn = e.target.closest('.p-mod-btn');
    if (!btn) return;
    const action = btn.dataset.modAction;
    const targetId = btn.dataset.uid;
    if (!targetId) return;

    if (action === 'mute') net.forceMuteUser(targetId);
    else if (action === 'deafen') net.forceDeafenUser(targetId);
    else if (action === 'kick') net.kickUser(targetId);
  }

  [meetingGrid, gamingGrid, studioGrid].forEach(grid => {
    if (grid) grid.addEventListener('click', handleGridModerationClick);
  });

  function updateUserSpeakingVisual(userId, isSpeaking) {
    ['p-card-', 'p-studio-', 'p-gaming-', 'sidebar-user-'].forEach(prefix => {
      const el = document.getElementById(`${prefix}${userId}`);
      if (el) el.classList.toggle('speaking', isSpeaking);
    });
    const meetingCard = document.getElementById(`p-card-${userId}`);
    if (meetingCard) {
      const pill = meetingCard.querySelector('.meeting-status-pill');
      if (pill && !pill.classList.contains('is-muted')) {
        pill.textContent = isSpeaking ? 'Speaking' : 'Listening';
        pill.classList.toggle('is-speaking', isSpeaking);
        pill.classList.toggle('is-listening', !isSpeaking);
      }
    }
  }

  // ==========================================================================
  // 11. INSPECTOR & MODALS
  // ==========================================================================
  btnToggleInspector.addEventListener('click', () => inspectorDrawer.classList.toggle('collapsed'));
  inspectorToggleBar.addEventListener('click', () => inspectorDrawer.classList.toggle('collapsed'));

  btnOpenQoSModal.addEventListener('click', () => modalQoS.classList.remove('hidden'));
  btnCloseQoSModal.addEventListener('click', () => modalQoS.classList.add('hidden'));
  btnCloseQoSModalFooter.addEventListener('click', () => modalQoS.classList.add('hidden'));

  if (btnOpenInfoModal && modalInfo) {
    btnOpenInfoModal.addEventListener('click', () => modalInfo.classList.remove('hidden'));
  }
  if (btnCloseInfoModal && modalInfo) {
    btnCloseInfoModal.addEventListener('click', () => modalInfo.classList.add('hidden'));
  }
  if (btnCloseInfoModalFooter && modalInfo) {
    btnCloseInfoModalFooter.addEventListener('click', () => modalInfo.classList.add('hidden'));
  }

  btnOpenSecurityModal.addEventListener('click', () => {
    renderSecurityModal();
    modalSecurity.classList.remove('hidden');
  });
  btnCloseSecurityModal.addEventListener('click', () => modalSecurity.classList.add('hidden'));
  btnCloseSecurityModalFooter.addEventListener('click', () => modalSecurity.classList.add('hidden'));

  btnCloseReportModal.addEventListener('click', () => modalReport.classList.add('hidden'));
  btnExportReportMd.addEventListener('click', () => {
    if (aiReport.currentReport) aiReport.exportMarkdown(aiReport.currentReport);
  });
  btnPrintReport.addEventListener('click', () => window.print());

  [modalReport, modalQoS, modalSecurity, modalInfo].forEach(m => {
    if (!m) return;
    m.addEventListener('click', (e) => {
      if (e.target === m) m.classList.add('hidden');
    });
  });

  function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Initial Lobby render
  updateRoomUI();
  renderSidebarRooms(roomsSnapshot);
  renderLobbyRooms(roomsSnapshot);
});
