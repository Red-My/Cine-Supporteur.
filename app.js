(function () {
  const { PLATFORMS, CATALOG, MOCK_NAMES, AVATAR_COLORS, createInitialRooms } = window.CINE_DATA;

  const STORAGE_KEYS = {
    user: 'cs_user_v1',
    rooms: 'cs_rooms_v1'
  };

  const CHANNEL = typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel('cine_supporteurs_sync_v1')
    : null;

  const state = {
    user: loadUser(),
    rooms: loadRooms(),
    roomFilter: 'all',
    catalogFilter: 'all',
    activeRoom: null,
    isAdmin: false,
    deviceMode: window.innerWidth <= 820 ? 'mobile' : 'desktop',
    participants: [],
    waitingGuests: [],
    messages: [],
    isPlaying: true,
    videoMuted: true,
    videoProgress: 18,
    hasLocalVideo: false,
    streamMode: 'demo', // demo | local | url | youtube | screen | sync
    screenStream: null,
    hlsInstance: null,
    syncElapsedSec: 0,
    syncTimer: null,
    syncCountdownTimer: null,
    localStream: null,
    micOn: false,
    camOn: false,
    audioCtx: null,
    analyser: null,
    vadTimer: null,
    roomTick: null,
    speakSimTimer: null,
    canvasAnim: null,
    activeSpeakerId: null,
    activeTab: 'chat',
    destroyedRoomIds: new Set(),
    ws: null,
    wsConnected: false,
    wsClientId: null,
    extConnected: false,
    httpPollTimer: null,
    lastEventSeq: 0
  };

  // Pont Chrome Extension (Manifest V3) — synchronise Netflix, Disney+, Prime, beIN, Sky
  function postToExtension(payload) {
    window.postMessage({ source: 'cine-supporteurs-app', ...payload }, '*');
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== 'cine-supporteurs-ext') return;
    const msg = event.data;
    if (msg.type === 'ext_ready') {
      state.extConnected = true;
      if (state.activeRoom) {
        postToExtension({ type: 'cs_room_status', roomName: state.activeRoom.name, platform: state.activeRoom.platform });
      }
      return;
    }
    if (msg.type === 'ext_player_event' && state.activeRoom) {
      if (msg.action === 'play' || msg.action === 'pause') {
        state.isPlaying = msg.action === 'play';
        syncVideoElementState();
        broadcast({ type: 'playback', roomId: state.activeRoom.id, isPlaying: state.isPlaying, progress: msg.progress ?? state.videoProgress });
        pushSystemMessage(`🔌 Extension : ${msg.action === 'play' ? 'Play' : 'Pause'} détecté sur ${msg.platform || 'la plateforme'}.`);
      } else if (msg.action === 'seek' && typeof msg.progress === 'number') {
        state.videoProgress = msg.progress;
        syncVideoElementState();
        broadcast({ type: 'playback', roomId: state.activeRoom.id, isPlaying: state.isPlaying, progress: state.videoProgress });
      }
    }
  });

  const $ = (id) => document.getElementById(id);

  function loadUser() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.user));
      if (saved && saved.name) {
        if (!saved.email || /@cin[eé]-support/i.test(saved.email) || /@exemple\.com$/i.test(saved.email)) {
          saved.email = 'imad00829@gmail.com';
          localStorage.setItem(STORAGE_KEYS.user, JSON.stringify(saved));
        }
        return saved;
      }
    } catch (_) {}
    const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
    return {
      id: 'user-' + Math.random().toString(36).slice(2, 8),
      name: isMobile ? 'Imad (Mobile)' : 'Imad',
      email: 'imad00829@gmail.com',
      color: isMobile ? '#10B981' : '#FF3B5C',
      platforms: ['netflix', 'disney', 'prime', 'bein']
    };
  }

  function saveUser() {
    localStorage.setItem(STORAGE_KEYS.user, JSON.stringify(state.user));
  }

  function loadRooms() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.rooms));
      if (Array.isArray(saved) && saved.length > 0) return saved;
    } catch (_) {}
    const initial = createInitialRooms();
    localStorage.setItem(STORAGE_KEYS.rooms, JSON.stringify(initial));
    return initial;
  }

  function saveRooms() {
    localStorage.setItem(STORAGE_KEYS.rooms, JSON.stringify(state.rooms));
  }

  function broadcast(payload) {
    if (state.wsConnected && state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify(payload));
      return;
    }
    if (CHANNEL) {
      CHANNEL.postMessage({ ...payload, senderId: state.user.id, ts: Date.now() });
    }
    if ((location.protocol === 'http:' || location.protocol === 'https:') && payload.roomId) {
      fetch('/api/rooms/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, senderId: state.user.id })
      }).catch(() => {});
    }
  }

  function handleIncomingSyncEvent(msg) {
    if (!msg || msg.senderId === state.user.id) return;
    if (!state.activeRoom || msg.roomId !== state.activeRoom.id) return;

    if (msg.type === 'chat' && msg.entry) {
      state.messages.push(msg.entry);
      renderChat();
    } else if (msg.type === 'reaction') {
      spawnFloatingEmoji(msg.emoji);
    } else if (msg.type === 'playback') {
      state.isPlaying = msg.isPlaying;
      state.videoProgress = msg.progress;
      syncVideoElementState();
    } else if (msg.type === 'stream_source') {
      applyStreamSource(msg.mode, msg.url, msg.label, false);
    } else if (msg.type === 'sync_countdown') {
      runSyncCountdown(false);
    } else if (msg.type === 'room_destroyed') {
      triggerRoomDestruction(false);
    } else if (msg.type === 'member_joined' && msg.userName) {
      pushSystemMessage(`👋 ${msg.userName} a rejoint la room !`);
    } else if (msg.type === 'kick' && msg.targetName === state.user.name) {
      toast('Vous avez été retiré de la room par l’administrateur.', 'error');
      leaveRoom();
    }
  }

  async function fetchSharedHttpRooms() {
    if (state.wsConnected || (location.protocol !== 'http:' && location.protocol !== 'https:')) return;
    try {
      const res = await fetch('/api/rooms');
      if (!res.ok) return;
      const data = await res.json();
      const serverRooms = Array.isArray(data.rooms) ? data.rooms : [];
      const serverIds = new Set(serverRooms.map((r) => r.id));

      // Push any locally created rooms not yet on server so phone/other tabs find their invite code
      for (const localR of state.rooms) {
        if (!serverIds.has(localR.id) && (localR.ownerId === state.user.id || localR.inviteCode)) {
          fetch('/api/rooms', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(localR)
          }).catch(() => {});
        }
      }

      if (serverRooms.length > 0) {
        const byId = new Map();
        for (const r of serverRooms) byId.set(r.id, r);
        for (const r of state.rooms) {
          if (!byId.has(r.id)) byId.set(r.id, r);
        }
        state.rooms = Array.from(byId.values());
        saveRooms();
        renderRooms();
      }
    } catch (_) {}
  }

  function mergeRealHttpMembers(rawMembers) {
    const realMembers = Array.isArray(rawMembers) ? rawMembers : (rawMembers ? [rawMembers] : []);
    if (realMembers.length === 0 || !state.activeRoom) return;
    const simOnly = state.participants.filter((p) => p.id.startsWith('sim-'));
    const realList = realMembers.map((m) => ({
      id: m.id,
      name: m.name + (m.isAdmin && !String(m.name).includes('(Admin)') ? ' (Admin)' : ''),
      rawName: m.name,
      color: m.color || '#38BDF8',
      isSelf: m.id === state.user.id,
      isAdmin: Boolean(m.isAdmin),
      camOn: false,
      micOn: false,
      mutedByAdmin: false,
      speaking: false
    }));
    // Ensure self is always present
    if (!realList.some((m) => m.isSelf)) {
      realList.unshift({
        id: state.user.id,
        name: state.user.name + (state.isAdmin ? ' (Admin)' : ''),
        rawName: state.user.name,
        color: state.user.color,
        isSelf: true,
        isAdmin: state.isAdmin,
        camOn: state.camOn,
        micOn: state.micOn,
        mutedByAdmin: false,
        speaking: false
      });
    }
    const prevRealCount = state.participants.filter((p) => !p.id.startsWith('sim-')).length;
    state.participants = [...realList, ...simOnly];
    if (realList.length !== prevRealCount) {
      renderTiles();
      renderMembers();
    }
  }

  async function joinRoomHttp(room) {
    if (state.wsConnected || (location.protocol !== 'http:' && location.protocol !== 'https:')) return;
    try {
      const res = await fetch('/api/rooms/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roomId: room.id,
          user: {
            id: state.user.id,
            name: state.user.name,
            color: state.user.color,
            isAdmin: state.isAdmin
          }
        })
      });
      if (!res.ok) return;
      const data = await res.json();
      if (typeof data.latestSeq === 'number') state.lastEventSeq = data.latestSeq;
      if (Array.isArray(data.members)) mergeRealHttpMembers(data.members);
      if (data.streamState && data.streamState.mode && data.streamState.mode !== 'demo') {
        applyStreamSource(data.streamState.mode, data.streamState.url || '', data.streamState.label || '', false);
      }
    } catch (_) {}
  }

  function startHttpEventPolling(roomId) {
    clearInterval(state.httpPollTimer);
    if (state.wsConnected || (location.protocol !== 'http:' && location.protocol !== 'https:')) return;
    state.httpPollTimer = setInterval(async () => {
      if (!state.activeRoom || state.wsConnected) return;
      try {
        const res = await fetch(`/api/rooms/events?roomId=${encodeURIComponent(roomId)}&since=${state.lastEventSeq}`);
        if (!res.ok) return;
        const data = await res.json();
        if (typeof data.latestSeq === 'number' && data.latestSeq > state.lastEventSeq) {
          state.lastEventSeq = data.latestSeq;
        }
        if (data.members) {
          mergeRealHttpMembers(data.members);
        }
        const evList = Array.isArray(data.events) ? data.events : (data.events ? [data.events] : []);
        for (const item of evList) {
          if (item.seq > state.lastEventSeq) state.lastEventSeq = item.seq;
          handleIncomingSyncEvent(item.payload);
        }
      } catch (_) {}
    }, 1200);
  }

  function updateServerBadge() {
    const el = $('serverStatusBadge');
    if (!el) return;
    if (state.wsConnected) {
      el.className = 'badge badge-ok';
      el.textContent = '🟢 Serveur WebSocket en ligne';
      el.title = 'Synchronisation multi-utilisateurs active via WebSocket';
    } else if (location.protocol === 'http:' || location.protocol === 'https:') {
      el.className = 'badge badge-cine';
      el.textContent = '🟡 Serveur HTTP local';
      el.title = 'YouTube/CORS actifs. Installez Node.js pour le mode WebSocket multi-PC.';
    } else {
      el.className = 'badge badge-cine';
      el.textContent = '🟡 Mode local (onglets)';
      el.title = 'Lancez Lancer-Serveur.bat pour activer le serveur.';
    }
  }

  function connectWebSocket() {
    if (location.protocol !== 'http:' && location.protocol !== 'https:') {
      updateServerBadge();
      return;
    }
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${location.host}/ws`;
    let ws;
    try {
      ws = new WebSocket(wsUrl);
    } catch (_) {
      updateServerBadge();
      return;
    }
    state.ws = ws;

    ws.onopen = () => {
      state.wsConnected = true;
      updateServerBadge();
      ws.send(JSON.stringify({ type: 'hello', name: state.user.name, color: state.user.color }));
      checkUrlInviteParam();
      clearInterval(state.wsHeartbeat);
      state.wsHeartbeat = setInterval(() => {
        if (state.ws && state.ws.readyState === WebSocket.OPEN) {
          state.ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 25000);
    };

    ws.onclose = () => {
      clearInterval(state.wsHeartbeat);
      state.wsConnected = false;
      updateServerBadge();
      fetchSharedHttpRooms();
      checkUrlInviteParam();
    };

    ws.onerror = () => {
      state.wsConnected = false;
      updateServerBadge();
    };

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (_) {
        return;
      }

      if (msg.type === 'welcome') {
        state.wsClientId = msg.clientId;
        if (Array.isArray(msg.rooms)) {
          mergeServerRooms(msg.rooms);
        }
        return;
      }

      if (msg.type === 'rooms_list') {
        mergeServerRooms(msg.rooms || []);
        return;
      }

      if (msg.type === 'error') {
        toast(msg.message || 'Erreur serveur.', 'error');
        return;
      }

      if (msg.type === 'room_created' && msg.room) {
        enterRoom(msg.room, true, true);
        toast(msg.room.visibility === 'private'
          ? `Room privée créée sur le serveur ! Code : ${msg.room.inviteCode}`
          : 'Room publique créée sur le serveur !', 'ok');
        return;
      }

      if (msg.type === 'room_joined' && msg.room) {
        enterRoom(msg.room, msg.isAdmin, true);
        if (Array.isArray(msg.members)) {
          applyServerMembers(msg.members);
        }
        return;
      }

      if (!state.activeRoom || msg.roomId !== state.activeRoom.id) return;

      if (msg.type === 'members_updated' && Array.isArray(msg.members)) {
        applyServerMembers(msg.members);
      } else if (msg.type === 'chat' && msg.entry) {
        state.messages.push(msg.entry);
        renderChat();
      } else if (msg.type === 'reaction') {
        spawnFloatingEmoji(msg.emoji);
      } else if (msg.type === 'playback') {
        state.isPlaying = msg.isPlaying;
        state.videoProgress = msg.progress;
        syncVideoElementState();
      } else if (msg.type === 'stream_source') {
        applyStreamSource(msg.mode, msg.url, msg.label, false);
      } else if (msg.type === 'sync_countdown') {
        runSyncCountdown(false);
      } else if (msg.type === 'timer_sync') {
        state.activeRoom.remainingSec = msg.remainingSec;
        updateTimerDisplay();
      } else if (msg.type === 'kicked') {
        toast(msg.reason || 'Vous avez été retiré par l’administrateur.', 'error');
        leaveRoom();
      } else if (msg.type === 'room_destroyed') {
        triggerRoomDestruction(false);
      }
    };
  }

  function mergeServerRooms(serverRooms) {
    if (!state.wsConnected) return;
    // Keep server rooms first + demo rooms only when no live server rooms exist
    state.rooms = serverRooms.length > 0 ? serverRooms : createInitialRooms();
    renderRooms();
  }

  function applyServerMembers(members) {
    state.participants = members.map((m) => ({
      ...m,
      isSelf: m.id === state.wsClientId
    }));
    renderTiles();
    renderMembers();
  }

  async function checkUrlInviteParam() {
    const params = new URLSearchParams(location.search);
    const roomId = params.get('room');
    const code = (params.get('code') || '').trim().toUpperCase();
    if (!roomId && !code) return;
    if (state.activeRoom && state.activeRoom.id === roomId) return;
    if (state.wsConnected && state.ws?.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify({ type: 'join_room', roomId, inviteCode: code }));
      return;
    }
    let localRoom = state.rooms.find((r) => (roomId && r.id === roomId) || (code && String(r.inviteCode || '').toUpperCase() === code));
    if (!localRoom && (location.protocol === 'http:' || location.protocol === 'https:')) {
      try {
        const res = await fetch('/api/rooms/verify-code', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ roomId: roomId || '', code, ownerId: state.user.id })
        });
        if (res.ok) {
          const data = await res.json();
          if (data.room) localRoom = data.room;
        }
      } catch (_) {}
    }
    if (localRoom) {
      enterRoom(localRoom, localRoom.ownerId === state.user.id);
    }
  }

  if (CHANNEL) {
    CHANNEL.onmessage = (event) => {
      const msg = event.data;
      if (!msg || msg.senderId === state.user.id) return;

      if (msg.type === 'rooms_updated') {
        state.rooms = loadRooms();
        renderRooms();
      }
      handleIncomingSyncEvent(msg);
    };
  }

  // Utilities
  function toast(text, type = 'info') {
    const el = document.createElement('div');
    el.className = 'toast' + (type === 'error' ? ' error' : type === 'ok' ? ' ok' : '');
    el.textContent = text;
    $('toastContainer').appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
  }

  function getContent(id) {
    return CATALOG.find((c) => c.id === id) || CATALOG[0];
  }

  function platformBadgeHtml(platId) {
    const p = PLATFORMS[platId] || PLATFORMS.netflix;
    return `<span class="badge" style="background:${p.bg};color:${p.color};border:1px solid ${p.border};">${p.name}</span>`;
  }

  function initials(name) {
    return (name || 'U').trim().slice(0, 2).toUpperCase();
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function openModal(id) {
    $(id).classList.remove('hidden');
  }

  function closeModal(id) {
    $(id).classList.add('hidden');
  }

  // Auth Rendering
  function renderAuthArea() {
    const u = state.user;
    $('authArea').innerHTML = `
      <div class="user-chip" id="btnOpenAuth" title="Modifier mon compte (${escapeHtml(u.email)})">
        <div class="avatar" style="background:${u.color};">${initials(u.name)}</div>
        <span>${escapeHtml(u.name)}</span>
        <span class="user-chip-email" style="color:var(--text-muted);font-size:11px;">${escapeHtml(u.email)}</span>
      </div>
    `;
    $('btnOpenAuth').onclick = () => {
      $('authName').value = state.user.name;
      $('authEmail').value = state.user.email;
      document.querySelectorAll('#authForm input[name="plat"]').forEach((cb) => {
        cb.checked = state.user.platforms.includes(cb.value);
      });
      openModal('authModal');
    };
  }

  // Render Home Rooms
  function renderRooms() {
    const grid = $('roomsGrid');
    const filtered = state.rooms.filter((r) => {
      if (state.roomFilter === 'private') return r.visibility === 'private';
      if (r.visibility !== 'public') return false;
      if (state.roomFilter === 'all') return true;
      return getContent(r.contentId).type === state.roomFilter;
    });

    const publicCount = state.rooms.filter((r) => r.visibility === 'public').length;
    $('roomsCount').textContent = `${publicCount} actives`;

    if (filtered.length === 0) {
      grid.innerHTML = `<div class="panel-card" style="grid-column:1/-1;text-align:center;color:var(--text-muted);">
        Aucune room dans cette catégorie pour le moment. Créez-en une !
      </div>`;
      return;
    }

    grid.innerHTML = filtered.map((room) => {
      const content = getContent(room.contentId);
      const isPrivate = room.visibility === 'private';
      return `
        <article class="room-card">
          <div class="room-card-top">
            ${platformBadgeHtml(room.platform)}
            ${isPrivate
              ? `<span class="badge badge-private">🔒 Privée • Code: ${escapeHtml(room.inviteCode || '—')}</span>`
              : `<span class="badge badge-live">${content.type === 'match' ? 'MATCH' : 'FILM'}</span>`
            }
          </div>
          <h3>${escapeHtml(room.name)}</h3>
          <div class="room-meta">
            <span>🎬 ${escapeHtml(content.title)}</span>
          </div>
          <div class="room-meta">
            <span>👥 ${room.currentParticipants} / ${room.maxParticipants}</span>
            <span>🛡 ${escapeHtml(room.ownerName)}</span>
            <span>⏱ ${formatTime(room.remainingSec)}</span>
          </div>
          <div class="room-card-footer">
            <span style="font-size:12px;color:#94a3b8;">${isPrivate ? 'Sur invitation' : 'Ouvert à tous'}</span>
            <button class="btn ${isPrivate ? 'btn-gold' : 'btn-primary'} btn-sm" data-join="${room.id}">
              ${isPrivate ? 'Entrer (code)' : 'Rejoindre'}
            </button>
          </div>
        </article>
      `;
    }).join('');

    grid.querySelectorAll('[data-join]').forEach((btn) => {
      btn.onclick = () => {
        const room = state.rooms.find((r) => r.id === btn.dataset.join);
        if (!room) return;
        let enteredCode = '';
        if (room.visibility === 'private' && room.ownerId !== state.user.id) {
          const hint = room.inviteCode ? ` (démo : ${room.inviteCode})` : '';
          const code = prompt(`Room privée "${room.name}". Entrez le code d'invitation${hint} :`);
          if (!code) return;
          enteredCode = code.trim().toUpperCase();
          if (!state.wsConnected && enteredCode !== String(room.inviteCode || '').toUpperCase()) {
            toast('Code d’invitation invalide. Seul l’administrateur peut vous inviter.', 'error');
            return;
          }
        }
        if (state.wsConnected && state.ws?.readyState === WebSocket.OPEN && room.id.startsWith('RM-')) {
          state.ws.send(JSON.stringify({ type: 'join_room', roomId: room.id, inviteCode: enteredCode }));
          return;
        }
        enterRoom(room, room.ownerId === state.user.id);
      };
    });
  }

  // Render Catalog
  function renderCatalog() {
    const grid = $('catalogGrid');
    const items = CATALOG.filter((c) => state.catalogFilter === 'all' || c.platform === state.catalogFilter);

    grid.innerHTML = items.map((item) => `
      <article class="media-card">
        <div class="media-poster" style="background:${item.gradient};">
          <div class="media-poster-top">
            ${platformBadgeHtml(item.platform)}
            <span class="badge ${item.live ? 'badge-live' : 'badge-cine'}">${escapeHtml(item.rating)}</span>
          </div>
          ${item.score
            ? `<div class="media-score"><span>${item.score.home}</span><span style="color:var(--accent-cine);">${item.score.homeScore} - ${item.score.awayScore}</span><span>${item.score.away}</span><small style="color:#fda4af;">${item.score.minute}</small></div>`
            : `<span class="badge badge-private" style="width:fit-content;">Visionnage en groupe</span>`
          }
        </div>
        <div class="media-body">
          <h3>${escapeHtml(item.title)}</h3>
          <span style="font-size:12px;color:var(--text-muted);">${escapeHtml(item.subtitle)}</span>
          <p>${escapeHtml(item.description)}</p>
          <div class="media-footer">
            <span style="font-size:12px;color:#94a3b8;">🔥 ${item.viewerCount.toLocaleString('fr-FR')} spectateurs</span>
            <button class="btn btn-primary btn-sm" data-create-from="${item.id}">Créer une room</button>
          </div>
        </div>
      </article>
    `).join('');

    grid.querySelectorAll('[data-create-from]').forEach((btn) => {
      btn.onclick = () => openCreateModalWithContent(btn.dataset.createFrom);
    });
  }

  function populateCreateModal() {
    $('createContent').innerHTML = CATALOG.map(
      (c) => `<option value="${c.id}">${c.type === 'match' ? '⚽' : '🎬'} ${escapeHtml(c.title)} (${PLATFORMS[c.platform].name})</option>`
    ).join('');
    updateCreatePlatformWarning();
  }

  function updateCreatePlatformWarning() {
    const plat = $('createPlatform').value;
    const hasAccount = state.user.platforms.includes(plat);
    $('createPlatformWarn').textContent = hasAccount
      ? `✅ Votre compte ${PLATFORMS[plat].name} est lié — vous pouvez inviter vos amis.`
      : `⚠️ Vous n'avez pas encore coché ${PLATFORMS[plat].name} dans votre profil. Au moins l'administrateur doit avoir un compte sur la plateforme.`;
  }

  function openCreateModalWithContent(contentId) {
    const item = getContent(contentId);
    $('createContent').value = item.id;
    $('createPlatform').value = item.platform;
    $('createName').value = item.type === 'match'
      ? `Room ${item.title}`
      : `Soirée ${item.title}`;
    $('createDuration').value = item.type === 'match' ? '5400' : '7200';
    updateCreatePlatformWarning();
    openModal('createModal');
  }

  // Enter Watch Room
  function enterRoom(room, asAdmin, fromServer = false) {
    state.activeRoom = room;
    state.isAdmin = Boolean(asAdmin || room.ownerId === state.user.id);
    state.activeTab = 'chat';
    state.hasLocalVideo = false;
    state.streamMode = 'demo';
    state.isPlaying = true;
    state.videoProgress = 12;
    state.activeSpeakerId = null;

    const content = getContent(room.contentId);
    resetStreamLayers();
    $('demoCanvas').classList.remove('hidden');
    updateSourceBadge('Démo animée');

    // Build participant list (real server members replace this immediately when fromServer=true)
    if (!fromServer) {
      state.participants = [
        {
          id: state.user.id,
          name: state.user.name + (state.isAdmin ? ' (Admin)' : ''),
          rawName: state.user.name,
          color: state.user.color,
          isSelf: true,
          isAdmin: state.isAdmin,
          camOn: false,
          micOn: false,
          mutedByAdmin: false,
          speaking: false
        }
      ];

      const simulatedCount = Math.min(Math.max(3, room.currentParticipants - 1), 32);
      for (let i = 0; i < simulatedCount; i++) {
        const baseName = MOCK_NAMES[i % MOCK_NAMES.length];
        state.participants.push({
          id: `sim-${i}`,
          name: i === 0 && !state.isAdmin ? room.ownerName : baseName,
          rawName: baseName,
          color: AVATAR_COLORS[(i + 2) % AVATAR_COLORS.length],
          isSelf: false,
          isAdmin: i === 0 && !state.isAdmin,
          camOn: i < 2,
          micOn: i < 4,
          mutedByAdmin: false,
          speaking: false
        });
      }
    } else {
      state.participants = [
        {
          id: state.wsClientId || state.user.id,
          name: state.user.name + (state.isAdmin ? ' (Admin)' : ''),
          rawName: state.user.name,
          color: state.user.color,
          isSelf: true,
          isAdmin: state.isAdmin,
          camOn: false,
          micOn: false,
          mutedByAdmin: false,
          speaking: false
        }
      ];
    }

    state.waitingGuests = room.visibility === 'private'
      ? [{ id: 'wait-1', name: 'Nadia', color: '#EC4899' }]
      : [];

    state.messages = [
      {
        kind: 'system',
        author: 'ciné-supporteur.com',
        time: nowClock(),
        text: `Bienvenue dans "${room.name}". Règles : ${room.rules}`
      },
      {
        kind: 'system',
        author: 'ciné-supporteur.com',
        time: nowClock(),
        text: `Limite d'affichage active : ${state.deviceMode === 'desktop' ? '28 caméras (PC)' : '4 caméras (Mobile/Tablette)'}. Les autres participants restent en audio & chat.`
      },
      {
        kind: 'chat',
        author: state.participants[1]?.name || 'Yassine',
        time: nowClock(),
        text: content.type === 'match'
          ? 'Quelle ambiance ! Le match va être incroyable ce soir 🔥'
          : 'Popcorn prêt ! On lance le film tous ensemble 🍿'
      }
    ];

    // Switch views
    $('homeView').classList.add('hidden');
    $('roomView').classList.remove('hidden');

    // Fill room header
    $('roomTitle').textContent = room.name;
    $('roomSubtitle').textContent = `${content.title} • Hébergé par ${room.ownerName} • ${room.visibility === 'private' ? 'Code : ' + room.inviteCode : 'Salon public'}`;
    $('roomPlatformBadge').outerHTML = platformBadgeHtml(room.platform).replace('class="badge"', 'id="roomPlatformBadge" class="badge"');
    $('roomVisibilityBadge').className = room.visibility === 'private' ? 'badge badge-private' : 'badge badge-ok';
    $('roomVisibilityBadge').textContent = room.visibility === 'private' ? '🔒 Privée' : '🌍 Publique';
    $('btnEndRoomNow').classList.toggle('hidden', !state.isAdmin);
    updateDeviceModeButton();

    switchSideTab('chat');
    renderTiles();
    renderChat();
    renderMembers();
    renderAdminPanel();
    startRoomTimers();
    startDemoCanvas(content, room);
    if (!fromServer) {
      joinRoomHttp(room);
      startHttpEventPolling(room.id);
    }
    postToExtension({ type: 'cs_room_status', roomName: room.name, platform: room.platform });
  }

  function leaveRoom() {
    postToExtension({ type: 'cs_room_status', roomName: '', platform: '' });
    if (state.wsConnected && state.ws?.readyState === WebSocket.OPEN && state.activeRoom) {
      state.ws.send(JSON.stringify({ type: 'leave_room' }));
    } else if (state.activeRoom && (location.protocol === 'http:' || location.protocol === 'https:')) {
      fetch('/api/rooms/leave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomId: state.activeRoom.id, userId: state.user.id })
      }).catch(() => {});
    }
    stopMedia();
    resetStreamLayers();
    clearInterval(state.roomTick);
    clearInterval(state.httpPollTimer);
    clearTimeout(state.speakSimTimer);
    cancelAnimationFrame(state.canvasAnim);
    state.activeRoom = null;
    $('roomView').classList.add('hidden');
    $('homeView').classList.remove('hidden');
    renderRooms();
  }

  // ============ MULTI-SOURCE STREAMING & SYNC ============
  const PLATFORM_URLS = {
    netflix: 'https://www.netflix.com/',
    disney: 'https://www.disneyplus.com/',
    prime: 'https://www.primevideo.com/',
    bein: 'https://www.beinsports.com/',
    sky: 'https://www.skysports.com/'
  };

  function updateSourceBadge(label) {
    $('activeSourceBadge').textContent = `Source : ${label}`;
  }

  function resetStreamLayers() {
    cancelAnimationFrame(state.canvasAnim);
    clearInterval(state.syncTimer);
    clearInterval(state.syncCountdownTimer);
    if (state.hlsInstance) {
      state.hlsInstance.destroy();
      state.hlsInstance = null;
    }
    if (state.screenStream) {
      state.screenStream.getTracks().forEach((t) => t.stop());
      state.screenStream = null;
    }
    const v = $('localVideoPlayer');
    v.onerror = null;
    v.pause();
    v.srcObject = null;
    v.removeAttribute('src');
    v.classList.add('hidden');

    const ifr = $('embedPlayer');
    ifr.src = '';
    ifr.classList.add('hidden');

    $('syncOverlay').classList.add('hidden');
    $('streamErrorBanner').classList.add('hidden');
    $('btnOpenCurrentYt').classList.add('hidden');
    $('ytEmbedTip').classList.add('hidden');
    $('demoCanvas').classList.add('hidden');
    $('playerControlsBar').classList.remove('hidden');
    state.hasLocalVideo = false;
  }

  function showStreamError(title, message, externalUrl = '') {
    $('streamErrorTitle').textContent = title;
    $('streamErrorMsg').textContent = message;
    const extBtn = $('streamErrorExternal');
    if (externalUrl) {
      extBtn.href = externalUrl;
      extBtn.classList.remove('hidden');
    } else {
      extBtn.classList.add('hidden');
    }
    $('streamErrorBanner').classList.remove('hidden');
  }

  function extractYouTubeId(url) {
    try {
      const u = new URL(url);
      if (u.hostname.includes('youtu.be')) return u.pathname.replace(/^\/+/, '').split(/[/?#]/)[0];
      if (u.pathname.startsWith('/live/')) return u.pathname.split('/live/')[1].split(/[/?#]/)[0];
      if (u.pathname.startsWith('/shorts/')) return u.pathname.split('/shorts/')[1].split(/[/?#]/)[0];
      if (u.pathname.startsWith('/embed/')) return u.pathname.split('/embed/')[1].split(/[/?#]/)[0];
      return u.searchParams.get('v');
    } catch (_) {
      return null;
    }
  }

  function loadScriptOnce(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(`script[src="${src}"]`)) return resolve();
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  async function applyStreamSource(mode, url = '', label = '', shouldBroadcast = true) {
    if (!state.activeRoom) return;
    resetStreamLayers();
    state.streamMode = mode;

    if (mode === 'demo') {
      const content = getContent(state.activeRoom.contentId);
      $('demoCanvas').classList.remove('hidden');
      updateSourceBadge('Démo animée');
      state.isPlaying = true;
      startDemoCanvas(content, state.activeRoom);
      if (shouldBroadcast) broadcast({ type: 'stream_source', roomId: state.activeRoom.id, mode: 'demo', url: '', label: 'Démo animée' });
      return;
    }

    if (mode === 'youtube') {
      const ytId = extractYouTubeId(url);
      if (!ytId) {
        toast('Lien YouTube invalide.', 'error');
        return applyStreamSource('demo', '', '', false);
      }
      if (location.protocol === 'file:') {
        showStreamError(
          'YouTube bloque la lecture depuis un fichier local (file://)',
          'Quand index.html est ouvert directement en double-clic, YouTube refuse l’intégration vidéo (Erreur 153). Ouvrez la vidéo sur YouTube, partagez cet onglet avec "Partager écran", ou lancez l’app via un serveur local (http://localhost).',
          url
        );
        updateSourceBadge('YouTube (bloqué sur file://)');
        return;
      }
      const ifr = $('embedPlayer');
      const originParam = (location.protocol === 'http:' || location.protocol === 'https:')
        ? `&origin=${encodeURIComponent(location.origin)}`
        : '';
      ifr.src = `https://www.youtube.com/embed/${encodeURIComponent(ytId)}?autoplay=1&rel=0&playsinline=1${originParam}`;
      ifr.classList.remove('hidden');
      $('btnOpenCurrentYt').href = `https://www.youtube.com/watch?v=${encodeURIComponent(ytId)}`;
      $('btnOpenCurrentYt').classList.remove('hidden');
      $('ytEmbedTip').classList.remove('hidden');
      updateSourceBadge(label || 'YouTube Live / Vidéo');
      pushSystemMessage(`📺 Source changée : YouTube (${label || ytId}).`);
      if (shouldBroadcast) broadcast({ type: 'stream_source', roomId: state.activeRoom.id, mode: 'youtube', url, label: label || 'YouTube Live / Vidéo' });
      return;
    }

    if (mode === 'url') {
      const v = $('localVideoPlayer');
      v.classList.remove('hidden');
      v.muted = state.videoMuted;
      state.hasLocalVideo = true;
      updateSourceBadge(label || 'Flux vidéo direct');

      if (/\.m3u8(\?|$)/i.test(url) && !v.canPlayType('application/vnd.apple.mpegurl')) {
        try {
          await loadScriptOnce('https://cdn.jsdelivr.net/npm/hls.js@1.5.15/dist/hls.min.js');
          if (window.Hls && window.Hls.isSupported()) {
            const hls = new window.Hls();
            hls.loadSource(url);
            hls.attachMedia(v);
            state.hlsInstance = hls;
            hls.on(window.Hls.Events.MANIFEST_PARSED, () => v.play().catch(() => {}));
            hls.on(window.Hls.Events.ERROR, (_, data) => {
              if (data.fatal) {
                showStreamError(
                  'Flux HLS (.m3u8) inaccessible',
                  'Ce lien est expiré, protégé par DRM, ou bloque les lecteurs web externes (CORS). Essayez un autre lien direct ou le Partage d’écran.',
                  url
                );
              }
            });
          } else {
            v.src = url;
          }
        } catch (_) {
          showStreamError(
            'Lecteur HLS (.m3u8) non chargé',
            'Impossible de charger hls.js (vérifiez la connexion Internet) ou utilisez un fichier MP4 local.',
            url
          );
          return;
        }
      } else {
        v.src = url;
        v.play().catch(() => {});
      }

      v.onerror = () => {
        showStreamError(
          'Impossible de lire ce lien vidéo',
          'Le lien n’est peut-être pas un fichier vidéo direct (.mp4/.webm), ou le serveur bloque le streaming externe (CORS/DRM), ou votre connexion l’a refusé.',
          url
        );
      };
      pushSystemMessage(`📡 Flux streaming lancé : ${label || url}`);
      if (shouldBroadcast) broadcast({ type: 'stream_source', roomId: state.activeRoom.id, mode: 'url', url, label: label || 'Flux vidéo direct' });
      return;
    }

    if (mode === 'sync') {
      const plat = PLATFORMS[state.activeRoom.platform] || PLATFORMS.netflix;
      const content = getContent(state.activeRoom.contentId);
      const targetUrl = url || PLATFORM_URLS[plat.id] || 'https://www.netflix.com/';
      $('syncOverlay').classList.remove('hidden');
      $('syncPlatformLabel').textContent = `MODE SYNCHRO • ${(label || plat.name).toUpperCase()}`;
      $('syncTitle').textContent = content.title;
      $('syncOpenPlatform').href = targetUrl;
      $('syncOpenPlatform').textContent = `↗ Ouvrir ${label || plat.name}`;
      state.syncElapsedSec = 0;
      $('syncCountdown').textContent = '00:00:00';
      updateSourceBadge(`Synchro ${label || plat.name}`);
      pushSystemMessage(`🔗 Mode Synchro ${label || plat.name} activé : ouvrez chacun votre compte puis lancez le compte à rebours 3-2-1 !`);
      if (shouldBroadcast) broadcast({ type: 'stream_source', roomId: state.activeRoom.id, mode: 'sync', url: targetUrl, label: label || plat.name });
    }
  }

  function runSyncCountdown(shouldBroadcast = true) {
    if (!state.activeRoom) return;
    clearInterval(state.syncCountdownTimer);
    clearInterval(state.syncTimer);
    if (shouldBroadcast) broadcast({ type: 'sync_countdown', roomId: state.activeRoom.id });

    let count = 3;
    $('syncCountdown').textContent = `PLAY DANS ${count}…`;
    state.syncCountdownTimer = setInterval(() => {
      count -= 1;
      if (count > 0) {
        $('syncCountdown').textContent = `PLAY DANS ${count}…`;
      } else {
        clearInterval(state.syncCountdownTimer);
        state.syncElapsedSec = 0;
        $('syncCountdown').textContent = '▶ PLAY ! (00:00:00)';
        toast('PLAY ! Appuyez tous sur Lecture sur votre plateforme.', 'ok');
        postToExtension({ type: 'cs_sync_go' });
        state.syncTimer = setInterval(() => {
          state.syncElapsedSec += 1;
          const s = state.syncElapsedSec;
          const hh = String(Math.floor(s / 3600)).padStart(2, '0');
          const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
          const ss = String(s % 60).padStart(2, '0');
          $('syncCountdown').textContent = `${hh}:${mm}:${ss}`;
        }, 1000);
      }
    }, 1000);
  }

  async function startScreenShare() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      const msg = (location.protocol === 'file:' || !window.isSecureContext)
        ? 'Votre navigateur bloque le partage d’écran sur cette adresse (non sécurisée / mobile). Sur PC, ouvrez http://127.0.0.1:3000/ (ou le site en HTTPS une fois déployé).'
        : 'Votre navigateur ne supporte pas le partage d’écran (utilisez Chrome ou Edge sur ordinateur).';
      showStreamError('Partage d’écran indisponible ici', msg, '');
      toast(msg, 'error');
      return;
    }
    try {
      let stream;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      } catch (errWithAudio) {
        if (errWithAudio && errWithAudio.name === 'NotAllowedError') throw errWithAudio;
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      }
      resetStreamLayers();
      state.streamMode = 'screen';
      state.screenStream = stream;
      state.hasLocalVideo = true;
      const v = $('localVideoPlayer');
      v.classList.remove('hidden');
      v.srcObject = stream;
      v.muted = true;
      v.play().catch(() => {});
      updateSourceBadge('Partage d’écran en direct');
      pushSystemMessage(`🖥 ${state.user.name} partage son écran sur cet appareil.${!state.wsConnected ? ' (Pour que les autres téléphones voient votre écran, utilisez Source Streaming YouTube/MP4 ou Mode Synchro, ou hébergez le site en HTTPS sur Render).' : ''}`);
      toast('Partage d’écran actif sur cet appareil !', 'ok');
      stream.getVideoTracks()[0].onended = () => {
        if (state.activeRoom && state.streamMode === 'screen') {
          applyStreamSource('demo', '', '', false);
          toast('Partage d’écran terminé.');
        }
      };
    } catch (err) {
      const reason = err?.name === 'NotAllowedError'
        ? 'Autorisation refusée ou fenêtre de sélection annulée. Cliquez sur "Partager écran", choisissez un onglet ou une fenêtre puis cliquez sur "Partager".'
        : `Erreur navigateur (${err?.name || 'inconnue'}) : ${err?.message || 'impossible de démarrer la capture.'}`;
      showStreamError('Partage d’écran impossible', reason, '');
      toast(reason, 'error');
    }
  }

  function updateDeviceModeButton() {
    $('btnToggleDeviceMode').textContent = state.deviceMode === 'desktop'
      ? '💻 Mode PC (max 28)'
      : '📱 Mode Mobile (max 4)';
  }

  function getMaxVisibleCams() {
    return state.deviceMode === 'desktop' ? 28 : 4;
  }

  // Render Video Tiles with strict 28 PC / 4 Mobile cap
  function renderTiles() {
    const grid = $('tilesGrid');
    const maxVisible = getMaxVisibleCams();
    grid.className = 'tiles-grid ' + (state.deviceMode === 'desktop' ? 'mode-desktop' : 'mode-mobile');

    // Prioritize self + active speaker + cam-on participants
    const ordered = [...state.participants].sort((a, b) => {
      if (a.speaking !== b.speaking) return a.speaking ? -1 : 1;
      if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
      if (a.camOn !== b.camOn) return a.camOn ? -1 : 1;
      return 0;
    });

    const visible = ordered.slice(0, maxVisible);
    const overflow = ordered.slice(maxVisible);

    $('tilesSummary').textContent = `Affichage : ${visible.length} / ${maxVisible} caméras (${state.deviceMode === 'desktop' ? 'Ordinateur' : 'Smartphone / Tablette'})`;
    $('membersCount').textContent = state.participants.length;

    grid.innerHTML = visible.map((p) => `
      <div class="video-tile ${p.camOn ? 'cam-on' : ''} ${p.speaking ? 'speaking' : ''}" data-tile="${p.id}">
        ${p.isSelf && p.camOn && state.localStream
          ? `<video id="selfCamVideo" autoplay muted playsinline></video>`
          : `<div class="tile-avatar" style="background:${p.color};">${initials(p.rawName || p.name)}</div>`
        }
        ${p.camOn ? `<span class="tile-cam-badge">${p.speaking ? 'PARLE • CAM' : 'CAM'}</span>` : ''}
        ${state.isAdmin && !p.isSelf
          ? `<button class="tile-kick" data-kick-id="${p.id}" title="Retirer de la room">✕</button>`
          : ''
        }
        <div class="tile-label">
          <span>${escapeHtml(p.name)}</span>
          <span>${p.mutedByAdmin ? '🔇' : p.micOn || p.speaking ? '🎙' : ''}</span>
        </div>
      </div>
    `).join('');

    // Re-attach real webcam stream if active
    const selfVideo = $('selfCamVideo');
    if (selfVideo && state.localStream) {
      selfVideo.srcObject = state.localStream;
    }

    // Bind admin quick kick
    grid.querySelectorAll('[data-kick-id]').forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        kickParticipant(btn.dataset.kickId);
      };
    });

    // Overflow audio/chat-only bar
    const overflowBar = $('overflowBar');
    if (overflow.length > 0) {
      overflowBar.classList.remove('hidden');
      const sampleNames = overflow.slice(0, 6).map((p) => p.name).join(', ');
      overflowBar.innerHTML = `
        <span><strong>+${overflow.length} participants en audio & chat uniquement</strong> (limite de ${maxVisible} caméras atteinte) : ${escapeHtml(sampleNames)}${overflow.length > 6 ? '…' : ''}</span>
        <span class="badge badge-cine">Règle PDF respectée</span>
      `;
    } else {
      overflowBar.classList.add('hidden');
    }

    // Active speaker overlay inside video player
    const speaker = state.participants.find((p) => p.speaking);
    if (speaker) {
      $('activeSpeakerPip').classList.remove('hidden');
      $('speakerAvatar').style.background = speaker.color;
      $('speakerAvatar').textContent = initials(speaker.rawName || speaker.name);
      $('speakerText').textContent = `${speaker.name} parle (caméra activée)`;
    } else {
      $('activeSpeakerPip').classList.add('hidden');
    }
  }

  function renderChat() {
    const container = $('tabChat');
    container.innerHTML = state.messages.map((m) => `
      <div class="chat-msg ${m.kind === 'system' ? 'system' : m.kind === 'warn' ? 'warn' : ''}">
        <div class="chat-msg-head">
          <strong>${escapeHtml(m.author)}</strong>
          <span>${m.time}</span>
        </div>
        <div>${escapeHtml(m.text)}</div>
      </div>
    `).join('');
    container.scrollTop = container.scrollHeight;
  }

  function renderMembers() {
    const container = $('tabMembers');
    container.innerHTML = state.participants.map((p) => `
      <div class="participant-row">
        <div class="participant-info">
          <div class="avatar" style="background:${p.color};">${initials(p.rawName || p.name)}</div>
          <div>
            <strong>${escapeHtml(p.name)}</strong>
            <small>${p.isAdmin ? 'Administrateur' : 'Participant'} • ${p.camOn ? 'Caméra active' : 'Audio / Chat'}</small>
          </div>
        </div>
        <div style="display:flex;gap:4px;">
          ${state.isAdmin && !p.isSelf ? `
            <button class="btn btn-sm" data-mute-id="${p.id}" title="Couper/Rétablir micro">${p.mutedByAdmin ? '🔇' : '🎙'}</button>
            <button class="btn btn-danger btn-sm" data-kick-id="${p.id}" title="Exclure">Retirer</button>
          ` : ''}
        </div>
      </div>
    `).join('');

    container.querySelectorAll('[data-kick-id]').forEach((b) => {
      b.onclick = () => kickParticipant(b.dataset.kickId);
    });
    container.querySelectorAll('[data-mute-id]').forEach((b) => {
      b.onclick = () => toggleMuteByAdmin(b.dataset.muteId);
    });
  }

  function renderAdminPanel() {
    const container = $('tabAdmin');
    if (!state.isAdmin) {
      container.innerHTML = `
        <div class="panel-card">
          <h3>🔒 Modération réservée à l’administrateur</h3>
          <p class="form-hint">Seul le créateur de la room (${escapeHtml(state.activeRoom?.ownerName || 'Admin')}) peut ajouter/accepter des invités ou retirer une personne qui ne respecte pas les règles.</p>
          <button class="btn btn-gold btn-sm" id="btnTakeAdminDemo" style="margin-top:8px;">Activer mode Admin (démo)</button>
        </div>
      `;
      $('btnTakeAdminDemo').onclick = () => {
        state.isAdmin = true;
        $('btnEndRoomNow').classList.remove('hidden');
        renderTiles();
        renderMembers();
        renderAdminPanel();
        toast('Mode Administrateur activé pour la démonstration.', 'ok');
      };
      return;
    }

    const waitingHtml = state.waitingGuests.length > 0
      ? state.waitingGuests.map((w) => `
          <div class="participant-row">
            <div class="participant-info">
              <div class="avatar" style="background:${w.color};">${initials(w.name)}</div>
              <div><strong>${escapeHtml(w.name)}</strong><small>Demande à rejoindre</small></div>
            </div>
            <div style="display:flex;gap:4px;">
              <button class="btn btn-sm active-toggle" data-approve="${w.id}">Accepter</button>
              <button class="btn btn-danger btn-sm" data-reject="${w.id}">Refuser</button>
            </div>
          </div>
        `).join('')
      : `<div class="form-hint">Aucune demande d'invitation en attente.</div>`;

    container.innerHTML = `
      <div class="panel-card">
        <h3>🛡 Tableau Administrateur</h3>
        <div class="form-hint" style="margin-bottom:8px;">
          Code d'invitation : <strong>${escapeHtml(state.activeRoom?.inviteCode || 'Room publique')}</strong>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          <button class="btn btn-sm" id="adminCopyLink">Copier le lien</button>
          <button class="btn btn-sm" id="adminAddGuest">Simuler demande</button>
          <button class="btn btn-danger btn-sm" id="adminFastEnd">Tester destruction (10s)</button>
        </div>
      </div>
      <div class="panel-card">
        <h3>Salle d'attente</h3>
        <div style="display:flex;flex-direction:column;gap:8px;">${waitingHtml}</div>
      </div>
      <div class="panel-card">
        <h3>Règles du salon</h3>
        <div class="form-hint">${escapeHtml(state.activeRoom?.rules || '')}</div>
      </div>
    `;

    $('adminCopyLink').onclick = copyInvite;
    $('adminAddGuest').onclick = () => {
      const name = MOCK_NAMES[Math.floor(Math.random() * MOCK_NAMES.length)];
      state.waitingGuests.push({
        id: 'wait-' + Math.random().toString(36).slice(2, 6),
        name,
        color: AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)]
      });
      renderAdminPanel();
      toast(`${name} demande à rejoindre la room.`);
    };
    $('adminFastEnd').onclick = () => {
      if (state.activeRoom) {
        if (state.wsConnected && state.ws?.readyState === WebSocket.OPEN) {
          state.ws.send(JSON.stringify({ type: 'admin_fast_end' }));
        }
        state.activeRoom.remainingSec = 10;
        toast('Fin programmée dans 10 secondes pour démonstration !', 'error');
      }
    };

    container.querySelectorAll('[data-approve]').forEach((b) => {
      b.onclick = () => {
        const guest = state.waitingGuests.find((w) => w.id === b.dataset.approve);
        if (!guest) return;
        state.waitingGuests = state.waitingGuests.filter((w) => w.id !== guest.id);
        state.participants.push({
          id: guest.id,
          name: guest.name,
          rawName: guest.name,
          color: guest.color,
          isSelf: false,
          isAdmin: false,
          camOn: false,
          micOn: true,
          mutedByAdmin: false,
          speaking: false
        });
        pushSystemMessage(`${guest.name} a été ajouté(e) par l'administrateur.`);
        renderTiles();
        renderMembers();
        renderAdminPanel();
      };
    });

    container.querySelectorAll('[data-reject]').forEach((b) => {
      b.onclick = () => {
        state.waitingGuests = state.waitingGuests.filter((w) => w.id !== b.dataset.reject);
        renderAdminPanel();
      };
    });
  }

  function kickParticipant(id) {
    const p = state.participants.find((u) => u.id === id);
    if (!p || p.isSelf) return;
    if (state.wsConnected && state.ws?.readyState === WebSocket.OPEN && !id.startsWith('sim-')) {
      state.ws.send(JSON.stringify({ type: 'admin_kick', targetId: id }));
      toast(`Demande d'exclusion envoyée pour ${p.name}.`, 'error');
      return;
    }
    state.participants = state.participants.filter((u) => u.id !== id);
    pushSystemMessage(`${p.name} a été retiré(e) de la room par l'administrateur (non-respect des règles).`, 'warn');
    broadcast({ type: 'kick', roomId: state.activeRoom.id, targetName: p.name });
    renderTiles();
    renderMembers();
    toast(`${p.name} a été exclu(e).`, 'error');
  }

  function toggleMuteByAdmin(id) {
    const p = state.participants.find((u) => u.id === id);
    if (!p) return;
    if (state.wsConnected && state.ws?.readyState === WebSocket.OPEN && !id.startsWith('sim-')) {
      state.ws.send(JSON.stringify({ type: 'admin_mute', targetId: id }));
      return;
    }
    p.mutedByAdmin = !p.mutedByAdmin;
    if (p.mutedByAdmin) {
      p.speaking = false;
      p.micOn = false;
    }
    pushSystemMessage(`Micro de ${p.name} ${p.mutedByAdmin ? 'coupé' : 'rétabli'} par l'administrateur.`);
    renderTiles();
    renderMembers();
  }

  function pushSystemMessage(text, kind = 'system') {
    state.messages.push({ kind, author: 'Système', time: nowClock(), text });
    renderChat();
  }

  function nowClock() {
    return new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  }

  function buildInviteDetails() {
    if (!state.activeRoom) return { code: '', url: '', text: '' };
    const code = state.activeRoom.inviteCode || '';
    const url = (location.protocol === 'http:' || location.protocol === 'https:')
      ? `${location.origin}${location.pathname}?room=${encodeURIComponent(state.activeRoom.id)}${code ? '&code=' + encodeURIComponent(code) : ''}`
      : `file:///${location.pathname.replace(/^\/+/, '')}`;
    const text = state.activeRoom.visibility === 'private'
      ? `Rejoins ma room privée "${state.activeRoom.name}" sur ciné-supporteur.com ! Code : ${code}${url.startsWith('http') ? '\n' + url : ''}`
      : `Rejoins ma room publique "${state.activeRoom.name}" sur ciné-supporteur.com !${url.startsWith('http') ? '\n' + url : ''}`;
    return { code, url, text };
  }

  function copyInvite() {
    if (!state.activeRoom) return;
    const { code, url, text } = buildInviteDetails();
    $('inviteCodeBig').textContent = code || 'PUBLIQUE';
    $('btnCopyCodeOnly').classList.toggle('hidden', !code);
    $('inviteLinkInput').value = url;
    $('btnShareWhatsApp').href = `https://wa.me/?text=${encodeURIComponent(text)}`;
    const subject = `Invitation ciné-supporteur.com — ${state.activeRoom.name}`;
    $('btnShareEmail').href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text + '\n\nEnvoyé par ' + state.user.name + ' (' + state.user.email + ')')}`;
    openModal('inviteModal');
  }

  function spawnFloatingEmoji(emoji) {
    const el = document.createElement('div');
    el.className = 'reaction-bubble';
    el.textContent = emoji;
    el.style.left = `${14 + Math.random() * 72}%`;
    $('floatingReactions').appendChild(el);
    setTimeout(() => el.remove(), 2200);
  }

  // Timers & Automatic Room Destruction
  function startRoomTimers() {
    clearInterval(state.roomTick);
    updateTimerDisplay();
    state.roomTick = setInterval(() => {
      if (!state.activeRoom) return;
      state.activeRoom.remainingSec -= 1;
      updateTimerDisplay();

      if (state.activeRoom.remainingSec <= 0) {
        clearInterval(state.roomTick);
        broadcast({ type: 'room_destroyed', roomId: state.activeRoom.id });
        triggerRoomDestruction(true);
      }
    }, 1000);
  }

  function updateTimerDisplay() {
    const rem = state.activeRoom ? Math.max(0, state.activeRoom.remainingSec) : 0;
    $('roomTimerText').textContent = formatTime(rem);
    $('roomTimerPill').classList.toggle('urgent', rem <= 20);
  }

  function triggerRoomDestruction(removeFromStore) {
    if (!state.activeRoom) return;
    const deadId = state.activeRoom.id;
    clearInterval(state.roomTick);
    if (removeFromStore) {
      state.rooms = state.rooms.filter((r) => r.id !== deadId);
      saveRooms();
      broadcast({ type: 'rooms_updated' });
      if (location.protocol === 'http:' || location.protocol === 'https:') {
        fetch('/api/rooms/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ roomId: deadId })
        }).catch(() => {});
      }
    }

    $('destroyOverlay').classList.remove('hidden');
    let count = 3;
    $('destroyCount').textContent = count;
    const iv = setInterval(() => {
      count -= 1;
      if (count <= 0) {
        clearInterval(iv);
        $('destroyOverlay').classList.add('hidden');
        leaveRoom();
        toast('La room a été détruite automatiquement à la fin du programme.', 'ok');
      } else {
        $('destroyCount').textContent = count;
      }
    }, 1000);
  }

  // Real Camera & Mic + Voice Activity Detection (Auto-Camera on Speech)
  async function ensureMediaStream(wantVideo, wantAudio) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Caméra/Micro non disponibles dans ce navigateur.');
    }
    if (state.localStream) {
      state.localStream.getTracks().forEach((t) => t.stop());
    }
    const stream = await navigator.mediaDevices.getUserMedia({ video: wantVideo, audio: wantAudio });
    state.localStream = stream;
    return stream;
  }

  function stopMedia() {
    if (state.vadTimer) clearInterval(state.vadTimer);
    if (state.localStream) {
      state.localStream.getTracks().forEach((t) => t.stop());
      state.localStream = null;
    }
    if (state.audioCtx) {
      state.audioCtx.close().catch(() => {});
      state.audioCtx = null;
    }
    state.micOn = false;
    state.camOn = false;
    updateMediaButtons();
  }

  function updateMediaButtons() {
    $('btnToggleMic').textContent = state.micOn ? '🎤 Micro ON' : '🎤 Micro OFF';
    $('btnToggleMic').classList.toggle('active-toggle', state.micOn);
    $('btnToggleCam').textContent = state.camOn ? '📷 Cam ON' : '📷 Cam OFF';
    $('btnToggleCam').classList.toggle('active-toggle', state.camOn);
  }

  async function toggleMic() {
    const self = state.participants.find((p) => p.isSelf);
    if (!self) return;
    if (state.micOn) {
      state.micOn = false;
      self.micOn = false;
      self.speaking = false;
      if (state.vadTimer) clearInterval(state.vadTimer);
      updateMediaButtons();
      renderTiles();
      return;
    }

    try {
      const stream = await ensureMediaStream(true, true);
      state.micOn = true;
      state.camOn = false; // Auto-activates when voice is detected
      self.micOn = true;
      self.camOn = false;
      setupVoiceActivityDetection(stream);
      toast('Micro actif : votre caméra s’activera automatiquement dès que vous parlez !', 'ok');
    } catch (err) {
      state.micOn = true;
      self.micOn = true;
      const reason = !window.isSecureContext
        ? 'Micro bloqué par le téléphone sur http:// non sécurisé — utilisez https:// (Render.com) pour le vrai micro.'
        : 'Micro simulé (autorisation micro refusée ou absente). Utilisez « Simuler parole ».';
      toast(reason, 'info');
    }
    updateMediaButtons();
    renderTiles();
  }

  async function toggleCam() {
    const self = state.participants.find((p) => p.isSelf);
    if (!self) return;
    if (state.camOn) {
      state.camOn = false;
      self.camOn = false;
      updateMediaButtons();
      renderTiles();
      return;
    }
    try {
      if (!state.localStream || state.localStream.getVideoTracks().length === 0) {
        const stream = await ensureMediaStream(true, state.micOn);
        if (state.micOn) setupVoiceActivityDetection(stream);
      }
      state.camOn = true;
      self.camOn = true;
    } catch (err) {
      state.camOn = true;
      self.camOn = true;
      const reason = !window.isSecureContext
        ? 'Caméra bloquée sur téléphone en http:// (securisé HTTPS requis — ex. Render.com). Avatar affiché en mode démo.'
        : (err?.name === 'NotAllowedError'
          ? 'Autorisation caméra refusée dans les réglages du navigateur.'
          : 'Caméra simulée active (aucune webcam détectée).');
      toast(reason, 'error');
    }
    updateMediaButtons();
    renderTiles();
  }

  function setupVoiceActivityDetection(stream) {
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      state.audioCtx = new AudioContext();
      const src = state.audioCtx.createMediaStreamSource(stream);
      const analyser = state.audioCtx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      if (state.vadTimer) clearInterval(state.vadTimer);
      state.vadTimer = setInterval(() => {
        if (!state.activeRoom || !state.micOn) return;
        analyser.getByteFrequencyData(data);
        const avg = data.reduce((sum, v) => sum + v, 0) / data.length;
        const self = state.participants.find((p) => p.isSelf);
        if (!self) return;
        const isTalking = avg > 24;
        if (isTalking !== self.speaking) {
          self.speaking = isTalking;
          if (isTalking) {
            self.camOn = true; // Rule: camera activates on speech
            state.camOn = true;
            updateMediaButtons();
          }
          renderTiles();
        }
      }, 220);
    } catch (_) {}
  }

  function simulateActiveSpeaker() {
    if (state.participants.length === 0) return;
    state.participants.forEach((p) => (p.speaking = false));
    const pool = state.participants.filter((p) => !p.mutedByAdmin);
    const chosen = pool[Math.floor(Math.random() * pool.length)];
    if (!chosen) return;
    chosen.speaking = true;
    chosen.camOn = true; // Auto-triggers camera!
    renderTiles();
    pushSystemMessage(`🎙 ${chosen.name} prend la parole — caméra déclenchée automatiquement.`);
    clearTimeout(state.speakSimTimer);
    state.speakSimTimer = setTimeout(() => {
      chosen.speaking = false;
      renderTiles();
    }, 4000);
  }

  // Animated Demo Broadcast Canvas (Match Stadium / Cinema Movie)
  function startDemoCanvas(content, room) {
    cancelAnimationFrame(state.canvasAnim);
    const canvas = $('demoCanvas');
    const ctx = canvas.getContext('2d');
    let t = 0;

    function draw() {
      if (!state.activeRoom || state.hasLocalVideo) return;
      if (state.isPlaying) t += 0.016;

      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      if (content.type === 'match') {
        // Stadium pitch background
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, '#072219');
        g.addColorStop(0.5, '#0c4f31');
        g.addColorStop(1, '#083a24');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);

        // Stripes
        ctx.fillStyle = 'rgba(255,255,255,0.035)';
        for (let i = 0; i < 12; i += 2) {
          ctx.fillRect((w / 12) * i, 0, w / 12, h);
        }

        // Pitch lines
        ctx.strokeStyle = 'rgba(255,255,255,0.35)';
        ctx.lineWidth = 4;
        ctx.strokeRect(80, 90, w - 160, h - 180);
        ctx.beginPath();
        ctx.moveTo(w / 2, 90);
        ctx.lineTo(w / 2, h - 90);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(w / 2, h / 2, 95, 0, Math.PI * 2);
        ctx.stroke();

        // Moving ball & player dots
        const ballX = w / 2 + Math.sin(t * 1.1) * 340;
        const ballY = h / 2 + Math.cos(t * 1.7) * 145;
        ctx.fillStyle = 'rgba(255,255,255,0.18)';
        ctx.beginPath();
        ctx.arc(ballX, ballY, 22, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.arc(ballX, ballY, 10, 0, Math.PI * 2);
        ctx.fill();

        for (let i = 0; i < 6; i++) {
          ctx.fillStyle = i < 3 ? '#ff3b5c' : '#38bdf8';
          const px = w / 2 + Math.sin(t * (0.6 + i * 0.14) + i) * (220 + i * 35);
          const py = h / 2 + Math.cos(t * (0.8 + i * 0.1) + i * 2) * 130;
          ctx.beginPath();
          ctx.arc(px, py, 13, 0, Math.PI * 2);
          ctx.fill();
        }

        // Scoreboard overlay
        ctx.fillStyle = 'rgba(7, 9, 14, 0.82)';
        ctx.fillRect(w / 2 - 210, 28, 420, 62);
        ctx.strokeStyle = 'rgba(255,255,255,0.22)';
        ctx.lineWidth = 2;
        ctx.strokeRect(w / 2 - 210, 28, 420, 62);
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 26px system-ui, sans-serif';
        ctx.textAlign = 'center';
        const s = content.score || { home: 'HOME', away: 'AWAY', homeScore: 1, awayScore: 0, minute: '45\'' };
        ctx.fillText(`${s.home}   ${s.homeScore}  -  ${s.awayScore}   ${s.away}`, w / 2, 68);

        ctx.fillStyle = '#fda4af';
        ctx.font = 'bold 16px system-ui, sans-serif';
        ctx.fillText(`EN DIRECT • ${PLATFORMS[room.platform].name} • ${s.minute}`, w / 2, h - 108);
      } else {
        // Cinema ambient film screen
        const g = ctx.createRadialGradient(w / 2 + Math.sin(t * 0.5) * 180, h / 2 + Math.cos(t * 0.4) * 80, 40, w / 2, h / 2, w * 0.72);
        g.addColorStop(0, '#f59e0b');
        g.addColorStop(0.45, '#7c2d12');
        g.addColorStop(1, '#090d16');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);

        // Letterbox cinema bars
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, w, 86);
        ctx.fillRect(0, h - 86, w, 86);

        // Floating stars / dust particles
        for (let i = 0; i < 36; i++) {
          const sx = ((i * 97 + t * (22 + (i % 7) * 5)) % w);
          const sy = 110 + ((i * 61) % (h - 220));
          ctx.fillStyle = 'rgba(255,244,214,0.35)';
          ctx.beginPath();
          ctx.arc(sx, sy, 1.5 + (i % 3), 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.fillStyle = '#fff';
        ctx.textAlign = 'center';
        ctx.font = 'bold 54px system-ui, sans-serif';
        ctx.fillText(content.title.toUpperCase(), w / 2, h / 2 - 12);
        ctx.fillStyle = '#fde68a';
        ctx.font = '600 22px system-ui, sans-serif';
        ctx.fillText(`${PLATFORMS[room.platform].name} • Diffusion synchronisée de démonstration`, w / 2, h / 2 + 34);
      }

      if (state.isPlaying) {
        state.videoProgress = (state.videoProgress + 0.04) % 100;
        $('seekBar').value = state.videoProgress;
      }

      state.canvasAnim = requestAnimationFrame(draw);
    }

    draw();
  }

  function syncVideoElementState() {
    $('btnPlayPause').textContent = state.isPlaying ? '⏸ Pause' : '▶ Lecture';
    if (state.hasLocalVideo) {
      const v = $('localVideoPlayer');
      if (state.isPlaying) v.play().catch(() => {});
      else v.pause();
      if (v.duration) v.currentTime = (state.videoProgress / 100) * v.duration;
    }
  }

  // Tabs
  function switchSideTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll('.side-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $('tabChat').classList.toggle('hidden', tab !== 'chat');
    $('tabMembers').classList.toggle('hidden', tab !== 'members');
    $('tabAdmin').classList.toggle('hidden', tab !== 'admin');
  }

  // Bind Events
  function bindEvents() {
    $('btnHomeBrand').onclick = () => (state.activeRoom ? leaveRoom() : window.scrollTo({ top: 0, behavior: 'smooth' }));
    $('navHome').onclick = () => (state.activeRoom ? leaveRoom() : window.scrollTo({ top: 0, behavior: 'smooth' }));
    $('navPublicRooms').onclick = () => {
      if (state.activeRoom) leaveRoom();
      $('sectionRooms').scrollIntoView({ behavior: 'smooth' });
    };
    $('navCatalog').onclick = () => {
      if (state.activeRoom) leaveRoom();
      $('sectionCatalog').scrollIntoView({ behavior: 'smooth' });
    };
    $('navInfo').onclick = () => openModal('infoModal');

    $('btnOpenCreate').onclick = () => openCreateModalWithContent(CATALOG[0].id);
    $('heroCreateBtn').onclick = () => openCreateModalWithContent(CATALOG[0].id);
    $('heroQuickMatch').onclick = () => {
      const r = state.rooms.find((x) => x.visibility === 'public' && getContent(x.contentId).type === 'match') || state.rooms[0];
      if (r) enterRoom(r, false);
    };
    $('heroQuickFilm').onclick = () => {
      const r = state.rooms.find((x) => x.visibility === 'public' && getContent(x.contentId).type === 'film') || state.rooms[1] || state.rooms[0];
      if (r) enterRoom(r, false);
    };

    $('btnJoinPrivate').onclick = async () => {
      const raw = $('joinCodeInput').value.trim();
      if (!raw) return toast('Entrez un code d’invitation.', 'error');

      // Extract clean code or roomId even if user pasted "Code : ABC123" or full URL
      let code = raw.toUpperCase();
      let roomIdFromInput = '';
      const codeMatch = raw.match(/(?:code\s*[:=]\s*|code=)([A-Z0-9_-]+)/i);
      const roomMatch = raw.match(/room=([A-Z0-9_-]+)/i);
      if (codeMatch) code = codeMatch[1].toUpperCase();
      if (roomMatch) roomIdFromInput = roomMatch[1].toUpperCase();
      code = code.replace(/[^A-Z0-9_-]/g, '');

      // 1. Check local rooms (match either inviteCode or room ID)
      let found = state.rooms.find(
        (r) => (code && (String(r.inviteCode || '').toUpperCase() === code || String(r.id || '').toUpperCase() === code))
          || (roomIdFromInput && String(r.id || '').toUpperCase() === roomIdFromInput)
      );

      // 2. If not found locally, check the live server (/api/rooms/verify-code)
      if (!found && (location.protocol === 'http:' || location.protocol === 'https:')) {
        try {
          const res = await fetch('/api/rooms/verify-code', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code, roomId: roomIdFromInput })
          });
          if (res.ok) {
            const data = await res.json();
            if (state.wsConnected && state.ws?.readyState === WebSocket.OPEN && data.roomId) {
              state.ws.send(JSON.stringify({ type: 'join_room', roomId: data.roomId, inviteCode: code }));
              return;
            }
            if (data.room) found = data.room;
          }
        } catch (_) {}
      }

      if (!found) {
        return toast(`Aucune room privée trouvée avec le code "${code || raw}". (Démo : LOVE26)`, 'error');
      }
      enterRoom(found, found.ownerId === state.user.id);
    };

    document.querySelectorAll('#roomFilterPills .pill').forEach((p) => {
      p.onclick = () => {
        document.querySelectorAll('#roomFilterPills .pill').forEach((x) => x.classList.remove('active'));
        p.classList.add('active');
        state.roomFilter = p.dataset.filter;
        renderRooms();
      };
    });

    document.querySelectorAll('#catalogFilterPills .pill').forEach((p) => {
      p.onclick = () => {
        document.querySelectorAll('#catalogFilterPills .pill').forEach((x) => x.classList.remove('active'));
        p.classList.add('active');
        state.catalogFilter = p.dataset.filter;
        renderCatalog();
      };
    });

    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.onclick = () => closeModal(btn.dataset.close);
    });
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.onclick = (e) => {
        if (e.target === bd) bd.classList.add('hidden');
      };
    });

    // Auth submit
    $('authForm').onsubmit = (e) => {
      e.preventDefault();
      const plats = Array.from(document.querySelectorAll('#authForm input[name="plat"]:checked')).map((c) => c.value);
      state.user.name = $('authName').value.trim() || 'Utilisateur';
      state.user.email = $('authEmail').value.trim();
      state.user.platforms = plats;
      saveUser();
      if (state.wsConnected && state.ws?.readyState === WebSocket.OPEN) {
        state.ws.send(JSON.stringify({ type: 'hello', name: state.user.name, color: state.user.color }));
      }
      renderAuthArea();
      updateCreatePlatformWarning();
      closeModal('authModal');
      toast(`Compte ${state.user.name} mis à jour !`, 'ok');
    };

    // Create room submit
    $('createPlatform').onchange = updateCreatePlatformWarning;
    $('createContent').onchange = () => {
      const c = getContent($('createContent').value);
      $('createPlatform').value = c.platform;
      updateCreatePlatformWarning();
    };
    $('createForm').onsubmit = (e) => {
      e.preventDefault();
      const plat = $('createPlatform').value;
      if (!state.user.platforms.includes(plat)) {
        toast(`Au moins l'administrateur doit avoir un compte ${PLATFORMS[plat].name}. Ajoutez-le dans votre profil !`, 'error');
        return;
      }
      const visibility = $('createVisibility').value;
      const roomPayload = {
        name: $('createName').value.trim(),
        contentId: $('createContent').value,
        platform: plat,
        visibility,
        maxParticipants: Number($('createMaxUsers').value) || 28,
        durationSec: Number($('createDuration').value) || 5400,
        rules: $('createRules').value.trim() || 'Respect mutuel.'
      };
      if (state.wsConnected && state.ws?.readyState === WebSocket.OPEN) {
        state.ws.send(JSON.stringify({ type: 'create_room', ...roomPayload }));
        closeModal('createModal');
        return;
      }
      const inviteCode = visibility === 'private'
        ? Math.random().toString(36).slice(2, 8).toUpperCase()
        : null;
      const newRoom = {
        id: 'RM-' + Math.random().toString(36).slice(2, 8).toUpperCase(),
        ...roomPayload,
        inviteCode,
        ownerId: state.user.id,
        ownerName: `${state.user.name} (Admin)`,
        ownerHasPlatform: true,
        currentParticipants: 1,
        remainingSec: roomPayload.durationSec,
        status: 'live'
      };
      state.rooms.unshift(newRoom);
      saveRooms();
      if (location.protocol === 'http:' || location.protocol === 'https:') {
        fetch('/api/rooms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(newRoom)
        }).catch(() => {});
      }
      broadcast({ type: 'rooms_updated' });
      renderRooms();
      closeModal('createModal');
      enterRoom(newRoom, true);
      toast(visibility === 'private'
        ? `Room privée créée ! Code d'invitation : ${inviteCode}`
        : 'Room publique créée et visible sur l’accueil !', 'ok');
    };

    // Room controls
    $('btnLeaveRoom').onclick = leaveRoom;
    $('btnCopyInvite').onclick = copyInvite;
    $('btnCopyCodeOnly').onclick = () => {
      const { code } = buildInviteDetails();
      if (!code) return;
      navigator.clipboard?.writeText(code).catch(() => {});
      toast(`Code copié : ${code}`, 'ok');
    };
    $('btnCopyInviteLink').onclick = () => {
      const { text } = buildInviteDetails();
      navigator.clipboard?.writeText(text).catch(() => {});
      $('inviteLinkInput').select();
      toast('Lien d’invitation copié !', 'ok');
    };
    $('btnEndRoomNow').onclick = () => {
      if (!state.activeRoom) return;
      if (state.wsConnected && state.ws?.readyState === WebSocket.OPEN) {
        state.ws.send(JSON.stringify({ type: 'admin_end_room' }));
        return;
      }
      broadcast({ type: 'room_destroyed', roomId: state.activeRoom.id });
      triggerRoomDestruction(true);
    };
    $('btnToggleDeviceMode').onclick = () => {
      state.deviceMode = state.deviceMode === 'desktop' ? 'mobile' : 'desktop';
      updateDeviceModeButton();
      renderTiles();
      toast(`Affichage basculé : max ${getMaxVisibleCams()} caméras.`);
    };

    $('btnPlayPause').onclick = () => {
      state.isPlaying = !state.isPlaying;
      syncVideoElementState();
      postToExtension({ type: 'cs_playback', isPlaying: state.isPlaying, progress: state.videoProgress });
      if (state.activeRoom) {
        broadcast({ type: 'playback', roomId: state.activeRoom.id, isPlaying: state.isPlaying, progress: state.videoProgress });
      }
    };

    $('btnMuteVideo').onclick = () => {
      state.videoMuted = !state.videoMuted;
      $('localVideoPlayer').muted = state.videoMuted;
      $('btnMuteVideo').textContent = state.videoMuted ? '🔇 Muet' : '🔊 Son vidéo';
    };

    $('seekBar').oninput = () => {
      state.videoProgress = Number($('seekBar').value);
      syncVideoElementState();
      postToExtension({ type: 'cs_seek', progress: state.videoProgress });
      if (state.activeRoom) {
        broadcast({ type: 'playback', roomId: state.activeRoom.id, isPlaying: state.isPlaying, progress: state.videoProgress });
      }
    };

    $('localVideoInput').onchange = (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const url = URL.createObjectURL(file);
      resetStreamLayers();
      state.streamMode = 'local';
      state.hasLocalVideo = true;
      const v = $('localVideoPlayer');
      v.classList.remove('hidden');
      v.src = url;
      v.muted = state.videoMuted;
      v.play().catch(() => {});
      updateSourceBadge(`Fichier : ${file.name}`);
      pushSystemMessage(`Vidéo locale chargée : "${file.name}".`);
      toast(`Lecture de "${file.name}" démarrée !`, 'ok');
    };

    // Streaming source controls
    $('btnOpenStreamSource').onclick = () => openModal('streamModal');
    $('btnScreenShare').onclick = startScreenShare;
    $('btnStreamScreenFromModal').onclick = () => {
      closeModal('streamModal');
      startScreenShare();
    };
    $('btnQuickSyncMode').onclick = () => applyStreamSource('sync');
    $('btnStreamSyncFromModal').onclick = () => {
      closeModal('streamModal');
      applyStreamSource('sync');
    };
    $('btnBackToDemo').onclick = () => applyStreamSource('demo');
    $('btnErrorBackDemo').onclick = () => applyStreamSource('demo');
    $('btnErrorRetryFile').onclick = () => $('localVideoInput').click();
    $('btnTriggerSync321').onclick = () => runSyncCountdown(true);

    document.querySelectorAll('[data-preset-url]').forEach((btn) => {
      btn.onclick = () => {
        const url = btn.dataset.presetUrl;
        $('streamUrlInput').value = url;
        closeModal('streamModal');
        if (extractYouTubeId(url)) {
          applyStreamSource('youtube', url, btn.textContent.trim(), true);
        } else {
          applyStreamSource('url', url, btn.textContent.trim(), true);
        }
      };
    });

    $('streamUrlForm').onsubmit = (e) => {
      e.preventDefault();
      const url = $('streamUrlInput').value.trim();
      if (!url) return;
      closeModal('streamModal');
      if (extractYouTubeId(url)) {
        applyStreamSource('youtube', url, 'YouTube', true);
        return;
      }
      const lower = url.toLowerCase();
      if (/(netflix\.com|primevideo\.com|amazon\.[^/]+\/gp\/video|beinsports\.com|skysports\.com|disneyplus\.com)/.test(lower)) {
        const label = lower.includes('netflix') ? 'Netflix'
          : lower.includes('disney') ? 'Disney+'
          : lower.includes('prime') || lower.includes('amazon') ? 'Amazon Prime'
          : lower.includes('bein') ? 'beIN Sports'
          : lower.includes('sky') ? 'Sky Sports'
          : 'Plateforme externe';
        applyStreamSource('sync', url, label, true);
        toast(`${label} protège ses vidéos par DRM : basculé automatiquement en Mode Synchro !`, 'info');
        return;
      }
      applyStreamSource('url', url, 'Flux direct', true);
    };

    $('btnToggleMic').onclick = toggleMic;
    $('btnToggleCam').onclick = toggleCam;
    $('btnSimSpeak').onclick = simulateActiveSpeaker;

    $('btnAddSimUser').onclick = () => {
      const i = state.participants.length;
      const name = MOCK_NAMES[i % MOCK_NAMES.length] + (i >= MOCK_NAMES.length ? ` ${i}` : '');
      state.participants.push({
        id: `sim-${Date.now()}-${i}`,
        name,
        rawName: name,
        color: AVATAR_COLORS[i % AVATAR_COLORS.length],
        isSelf: false,
        isAdmin: false,
        camOn: false,
        micOn: true,
        mutedByAdmin: false,
        speaking: false
      });
      renderTiles();
      renderMembers();
    };

    $('btnFillMany').onclick = () => {
      while (state.participants.length < 32) {
        const i = state.participants.length;
        const name = MOCK_NAMES[i % MOCK_NAMES.length] + (i >= MOCK_NAMES.length ? ` ${i}` : '');
        state.participants.push({
          id: `sim-fill-${i}`,
          name,
          rawName: name,
          color: AVATAR_COLORS[i % AVATAR_COLORS.length],
          isSelf: false,
          isAdmin: false,
          camOn: i < 10,
          micOn: true,
          mutedByAdmin: false,
          speaking: false
        });
      }
      renderTiles();
      renderMembers();
      toast('32 participants ajoutés ! Basculez PC (28 max) / Mobile (4 max) pour tester.', 'ok');
    };

    document.querySelectorAll('.side-tab').forEach((t) => {
      t.onclick = () => switchSideTab(t.dataset.tab);
    });

    document.querySelectorAll('.react-btn').forEach((b) => {
      b.onclick = () => {
        const emoji = b.dataset.emoji;
        spawnFloatingEmoji(emoji);
        if (state.activeRoom) broadcast({ type: 'reaction', roomId: state.activeRoom.id, emoji });
      };
    });

    $('chatForm').onsubmit = (e) => {
      e.preventDefault();
      const text = $('chatInput').value.trim();
      if (!text || !state.activeRoom) return;
      const entry = {
        kind: 'chat',
        author: state.user.name + (state.isAdmin ? ' (Admin)' : ''),
        time: nowClock(),
        text
      };
      if (state.wsConnected && state.ws?.readyState === WebSocket.OPEN) {
        // Server broadcasts chat back to all members including sender
        state.ws.send(JSON.stringify({ type: 'chat', roomId: state.activeRoom.id, text }));
      } else {
        state.messages.push(entry);
        renderChat();
        broadcast({ type: 'chat', roomId: state.activeRoom.id, entry });
      }
      $('chatInput').value = '';
    };
  }

  // Init
  renderAuthArea();
  populateCreateModal();
  renderRooms();
  renderCatalog();
  bindEvents();
  connectWebSocket();
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    fetchSharedHttpRooms();
    checkUrlInviteParam();
  }
})();
