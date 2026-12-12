'use strict';
const crypto = require('crypto');
const { Game } = require('./game');
const bot = require('./bot');
const { offensive } = require('./community_safety');
const {
  ROOM_COST,
  MIN_STAKE,
  STAKE_STEP,
  POT_RAKE_PERCENT,
  DAY_MS,
  latestRewardTime,
  minStakeForBalance,
  maxStakeForBalance,
  potPrize,
} = require('./carrot_policy');
const { emojiById } = require('./emoji_catalog');

const INDICATOR_MS = 5000;
const TURN_MS = 30000; // her oyuncunun sıra süresi
const DISCONNECTED_MS = 4000; // bağlantısı kopan oyuncunun sırası
const NEXT_MS = 20000; // sonraki ele otomatik geçiş
const LOBBY_START_MS = 20000; // dört oyuncu gelince otomatik maç başlangıcı
const BOT_MS = 800;
const LOBBY_GRACE_MS = 30000; // lobide bağlantı kopunca bekleme
const IDLE_CLOSE_MS = 10 * 60 * 1000; // bağlı kimse yoksa oda kapanır
const MAX_ROOMS = 500;
const CHAT_MAX = 120;
const CHAT_GAP_MS = 700;
const BOT_NAMES = ['Nida', 'Mehmet', 'Ayşe', 'Ece', 'Kaan'];
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROUND_OPTIONS = [1, 2, 4, 8, 10, 12, 16, 18, 20];
const ONLINE_ROUND_OPTIONS = [1, 2, 4];

const ok = (message = '', extra = {}) => ({ ok: true, message, ...extra });
const fail = (message) => ({ ok: false, message });
const seatBalanceMessage = (stake, balance) =>
  `Bu masaya oturmak için ${stake} 🥕 gerekiyor. Bakiyen ${balance} 🥕.`;
const minStakeMessage = (minStake, balance) =>
  `Bakiyene (${balance} 🥕) göre minimum ${minStake} 🥕 değerindeki masalara girebilirsin.`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cleanText(s) {
  return String(s == null ? '' : s)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanName(s, max, fallback) {
  const t = cleanText(s).slice(0, max).trim();
  return t || fallback;
}

/** Kullanıcıdan gelen kuralları doğrular, geçersiz değerleri varsayılana çeker. */
function normalizeSettings(s, { onlineNonFriends = false } = {}) {
  const x = s && typeof s === 'object' ? s : {};
  const pick = (v, allowed, d) => (allowed.includes(v) ? v : d);
  const allowedRounds = onlineNonFriends ? ONLINE_ROUND_OPTIONS : ROUND_OPTIONS;
  const defaultRounds = onlineNonFriends ? 4 : 8;
  return {
    folding: x.folding === true,
    partnerFolding: x.partnerFolding !== false,
    assisted: x.assisted !== false,
    partners: x.partners === true,
    sidePenalty: x.sidePenalty === true,
    indicatorRule: x.indicatorRule !== false,
    pairThreshold: 5,
    wrongOpenPenalty: 101,
    sideTakePenalty: 101,
    workablePenalty: 101,
    totalRounds: pick(x.totalRounds, allowedRounds, defaultRounds),
    turnSeconds: pick(x.turnSeconds, [0, 15, 30, 60, 90], 30),
  };
}

const parseTile = (x) => (Number.isInteger(x) && x >= 0 && x < 106 ? x : null);

function parseGroups(x) {
  if (!Array.isArray(x) || x.length === 0 || x.length > 30) return null;
  const out = [];
  for (const g of x) {
    if (!Array.isArray(g) || g.length < 2 || g.length > 14) return null;
    const ids = g.map(parseTile);
    if (ids.some((id) => id === null)) return null;
    out.push(ids);
  }
  return out;
}

class Room {
  constructor(manager, code, name, settings) {
    this.manager = manager;
    this.io = manager.io;
    this.code = code;
    this.inviteKey = crypto.randomUUID();
    this.name = name;
    this.settings = settings;
    this.members = [null, null, null, null];
    this.hostSeat = 0;
    this.game = null;
    this.started = false;
    this.chat = [];
    this.v = 0;
    this.timer = null;
    this.lobbyTimer = null;
    this.lobbyStartDeadline = null;
    this.lobbyStartMessage = null;
    this.lobbyStartBlocked = false;
    this.lobbyRosterKey = '';
    this.lobbyReadyKey = '';
    this.scheduleKey = '';
    this.botBusy = false;
    this.closed = false;
    this.indicatorDeadline = null;
    this.turnDeadline = null;
    this.turnKey = '';
    this.turnStart = 0;
    this.turnBase = TURN_MS;
    this.nextReady = new Set();
    this.lastActive = Date.now();
  }

  touch() {
    this.lastActive = Date.now();
  }
  humans() {
    return this.members.filter((m) => m && !m.isBot);
  }
  connectedHumans() {
    return this.humans().filter((m) => m.connected);
  }
  clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.clearLobbyStart();
  }

  clearLobbyStart() {
    if (this.lobbyTimer) clearTimeout(this.lobbyTimer);
    this.lobbyTimer = null;
    this.lobbyStartDeadline = null;
  }

  lobbyFull() {
    return !this.closed && !this.started && !this.starting &&
      this.members.every((m) => m && !m.isBot && m.connected);
  }

  refreshLobbyStart() {
    const rosterKey = JSON.stringify([
      this.hostSeat, this.settings,
      this.members.map((m) => m && [m.accountId, m.token, m.connected]),
    ]);
    const readyKey = this.members.map((m) => !!m?.ready).join(',');
    if (rosterKey !== this.lobbyRosterKey) {
      this.clearLobbyStart();
      this.lobbyRosterKey = rosterKey;
      this.lobbyStartBlocked = false;
      this.lobbyStartMessage = null;
    }
    if (readyKey !== this.lobbyReadyKey) {
      this.lobbyReadyKey = readyKey;
      this.lobbyStartBlocked = false;
      this.lobbyStartMessage = null;
    }
    if (!this.lobbyFull() || this.lobbyStartBlocked) {
      this.clearLobbyStart();
      return;
    }
    this.lobbyStartDeadline ??= Date.now() + LOBBY_START_MS;
    if (this.lobbyTimer) clearTimeout(this.lobbyTimer);
    const deadline = this.lobbyStartDeadline;
    const delay = this.members.every((m) => m.ready)
      ? 0 : Math.max(0, this.lobbyStartDeadline - Date.now());
    this.lobbyTimer = setTimeout(() => {
      if (this.lobbyStartDeadline !== deadline || this.lobbyRosterKey !== rosterKey) return;
      return this.autoStartGame();
    }, delay);
    this.lobbyTimer.unref?.();
  }

  async autoStartGame() {
    this.lobbyTimer = null;
    if (!this.lobbyFull()) return;
    if (!this.members.every((m) => m.ready) && Date.now() < this.lobbyStartDeadline) {
      this.refreshLobbyStart();
      return;
    }
    try {
      const result = await this.startGame(this.members[this.hostSeat], true);
      if (result.ok) return;
      this.lobbyStartMessage = result.message;
    } catch (_) {
      this.lobbyStartMessage = 'Maç başlatılamadı. Hazır durumunu yeniden onayla.';
    }
    this.lobbyStartBlocked = true;
    this.clearLobbyStart();
    this.broadcastRoom();
  }

  emitTo(m, ev, data) {
    if (this.manager.safety && m?.accountId) {
      if (ev === 'chat' && this.manager.safety.isBlocked(m.accountId, data.senderAccountId)) return;
      if (ev === 'emoji_reaction' && this.manager.safety.isBlocked(m.accountId, this.members[data.fromSeat]?.accountId)) return;
      if (ev === 'chat_history') data = data.filter(entry => !this.manager.safety.isBlocked(m.accountId, entry.senderAccountId));
    }
    if (m && !m.isBot && m.connected && m.socketId) this.io.to(m.socketId).emit(ev, data);
  }

  roomInfo(m) {
    return {
      code: this.code,
      name: this.name,
      hostSeat: this.hostSeat,
      mySeat: m.seat,
      settings: this.settings,
      friendsRoom: !!this.friendsRoom,
      locked: Boolean(this.passwordDigest),
      roomFee: this.friendsRoom ? ROOM_COST : 0,
      carrotEntry: this.friendsRoom ? 0 : this.stake,
      carrotPrize: this.friendsRoom ? 0 : potPrize(this.stake),
      started: this.started && !m.inLobby,
      waitingForLobby: this.started && !!m.inLobby,
      quickPlay: !!this.quickPlay,
      serverTime: Date.now(),
      lobbyStartDeadline: this.lobbyStartDeadline,
      lobbyStartMessage: this.lobbyStartMessage,
      members: this.members
        .filter(Boolean)
        .map((x) => ({
          seat: x.seat,
          name: x.name,
          isBot: x.isBot,
          ready: x.ready,
          connected: x.isBot ? true : x.connected,
        })),
    };
  }

  broadcastRoom() {
    this.refreshLobbyStart();
    for (const m of this.humans()) this.emitTo(m, 'room', this.roomInfo(m));
  }

  pushChat(entry) {
    this.chat.push(entry);
    if (this.chat.length > 100) this.chat.shift();
    for (const m of this.humans()) this.emitTo(m, 'chat', entry);
  }

  sys(text) {
    this.pushChat({ author: null, text, time: Date.now() });
  }

  flushGame() {
    if (!this.game) return;
    for (const t of this.game.outbox.splice(0)) this.sys(t);
  }

  /** Bir oyuncuya özel durum: yalnızca kendi eli ve herkese açık bilgi. */
  stateFor(m) {
    const g = this.game;
    const view = g.viewFor(m.seat);
    view.v = this.v;
    view.serverTime = Date.now();
    view.mySeat = m.seat;
    view.indicatorDeadline = g.phase === 'indicator' ? this.indicatorDeadline : null;
    view.turnDeadline =
      g.phase === 'playing' ? this.turnDeadline : null;
    for (const p of view.players) {
      const mm = this.members[p.seat];
      p.accountId = mm.accountId ?? null;
      p.connected = mm.isBot ? true : mm.connected;
    }
    return view;
  }

  broadcastState() {
    if (!this.game) return;
    this.v++;
    for (const m of this.humans()) {
      if (!m.inLobby) this.emitTo(m, 'state', this.stateFor(m));
    }
  }

  afterChange() {
    if (this.closed) return;
    if (this.walletMatch && this.game?.matchOver()) {
      const totals = this.game.players.map((player) => player.score);
      const scores = this.settings.partners
        ? totals.map((score, seat) => score + totals[(seat + 2) % 4])
        : totals;
      const best = Math.min(...scores);
      this.manager.settleWallet(this.walletMatch,
        scores.flatMap((score, seat) => score === best ? [seat] : []));
      this.walletMatch = null;
    }
    this.flushGame();
    this.schedule(); // önce süre güncellensin, sonra istemcilere gitsin
    this.broadcastState();
  }

  // ------------------------------------------------------------------ lobi
  uniqueName(name) {
    const taken = new Set(this.members.filter(Boolean).map((m) => m.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; i < 10; i++) {
      const n = `${name.slice(0, 11)} ${i}`;
      if (!taken.has(n.toLowerCase())) return n;
    }
    return name;
  }

  addHuman(token, name, socketId, accountId = null) {
    const seat = this.members.findIndex((m) => m === null);
    if (seat < 0) return null;
    const m = {
      seat,
      token,
      accountId,
      // Account IDs distinguish seats; never alter the stored account name.
      name: accountId != null ? name : this.uniqueName(name),
      isBot: false,
      ready: false,
      connected: true,
      socketId,
      lastChat: 0,
      graceTimer: null,
    };
    this.members[seat] = m;
    return m;
  }

  async startGame(member, automatic = false) {
    if (this.started || this.starting) return fail('Oyun zaten başlatılıyor veya başladı.');
    if (member.seat !== this.hostSeat) return fail('Oyunu yalnızca oda sahibi başlatabilir.');
    const deadlineReached = automatic && this.lobbyStartDeadline != null &&
      Date.now() >= this.lobbyStartDeadline;
    const waiting = this.humans().filter((m) => m.seat !== this.hostSeat && !m.ready);
    if ((waiting.length || (automatic && !member.ready)) && !deadlineReached) {
      return fail('Tüm oyuncular hazır olmalı.');
    }
    if (this.connectedHumans().length !== 4) {
      return fail('Maçı başlatmak için dört oyuncu bağlı olmalı.');
    }
    const roster = [...this.members];
    let payment = null;
    // Eski istemcideki oda sahibinin Başlat eylemi de hazır onayıdır.
    if (!automatic) member.ready = true;
    this.starting = true;
    this.clearLobbyStart();
    if (!this.friendsRoom) {
      payment = crypto.randomUUID();
      let entry;
      try {
        entry = await this.manager.wallet.hold(
          payment,
          roster.map((m) => m.accountId),
          this.stake,
          { potRakePercent: POT_RAKE_PERCENT },
        );
      } catch (error) {
        if (!automatic) member.ready = false;
        this.manager.settleWallet(payment);
        this.starting = false;
        throw error;
      }
      if (!entry.ok) {
        this.starting = false;
        if (!automatic) member.ready = false;
        for (const poor of entry.insufficient ?? []) {
          const player = this.humans().find((m) => m.accountId === poor.id);
          if (!player) continue;
          this.emitTo(player, 'closed', { reason: seatBalanceMessage(this.stake, poor.balance) });
          this.manager.removeMember(this, player);
        }
        return fail(entry.message);
      }
    }
    this.starting = false;
    if (this.closed || this.hostSeat !== member.seat ||
        roster.some((m, i) => m !== this.members[i] || !m.connected ||
          (!deadlineReached && !m.ready))) {
      if (!automatic) member.ready = false;
      if (payment) this.manager.settleWallet(payment);
      return fail('Oyuncu durumu değişti. Ödeme iade ediliyor.');
    }
    if (!this.friendsRoom) this.walletMatch = payment;
    const used = new Set(this.members.filter(Boolean).map((m) => m.name.toLowerCase()));
    const names = BOT_NAMES.filter((n) => !used.has(n.toLowerCase()));
    let extra = 1;
    for (let seat = 0; seat < 4; seat++) {
      if (this.members[seat]) continue;
      this.members[seat] = {
        seat,
        token: null,
        name: names.shift() || `Bot ${extra++}`,
        isBot: true,
        ready: true,
        connected: true,
        socketId: null,
        lastChat: 0,
        graceTimer: null,
      };
    }
    this.started = true;
    this.game = new Game(
      this.settings,
      this.members.map((m) => ({ name: m.name, isBot: m.isBot }))
    );
    try {
      this.game.startRound();
    } catch (error) {
      if (!this.friendsRoom && this.walletMatch) this.manager.settleWallet(this.walletMatch);
      if (!this.friendsRoom) this.walletMatch = null;
      this.game = null;
      this.started = false;
      throw error;
    }
    if (this.friendsRoom && this.walletMatch) {
      this.manager.consumeRoomFee(this.walletMatch);
      this.walletMatch = null;
    }
    this.onRoundStarted();
    this.broadcastRoom();
    this.afterChange();
    return ok('Oyun başladı.');
  }

  onRoundStarted() {
    this.indicatorDeadline =
      this.game.phase === 'indicator' ? Date.now() + INDICATOR_MS : null;
    this.nextReady.clear();
    this.scheduleKey = '';
    this.turnKey = '';
  }

  startNextRound() {
    if (this.closed || !this.game || this.game.phase !== 'finished') return;
    if (this.game.matchOver()) return;
    this.game.startRound();
    this.onRoundStarted();
    this.afterChange();
  }

  readyNext(member) {
    const g = this.game;
    if (!g || g.phase !== 'finished') return fail('El henüz bitmedi.');
    if (g.matchOver()) return fail('Maç bitti.');
    this.nextReady.add(member.seat);
    const waiting = this.connectedHumans().filter((m) => !this.nextReady.has(m.seat));
    if (waiting.length === 0) this.startNextRound();
    return ok();
  }

  // --------------------------------------------------------- zamanlayıcılar
  schedule() {
    if (this.closed || !this.game) return;
    const g = this.game;
    if (this.connectedHumans().length === 0) {
      this.clearTimer();
      this.scheduleKey = 'paused';
      this.turnKey = '';
      return;
    }
    let key;
    let delay = 0;
    let action;

    if (g.phase === 'indicator') {
      key = `i:${g.round}`;
      if (key === this.scheduleKey && this.timer) return;
      if (!this.indicatorDeadline) this.indicatorDeadline = Date.now() + INDICATOR_MS;
      delay = Math.max(0, this.indicatorDeadline - Date.now());
      action = () => {
        if (g.phase !== 'indicator') return;
        g.confirmIndicator(); // süre doldu: gösterge otomatik yerleşir
        this.afterChange();
      };
    } else if (g.phase === 'playing') {
      const seat = g.current;
      const m = this.members[seat];
      const tk = `${g.round}:${g.turnNo}:${seat}:${m.connected}`;
      if (tk !== this.turnKey) {
        this.turnKey = tk;
        this.turnStart = Date.now();
        this.turnBase = m.connected || m.isBot ? this.settings.turnSeconds * 1000 : DISCONNECTED_MS;
      }
      if (!this.turnBase && !m.isBot) {
        this.turnDeadline = null;
        this.clearTimer();
        return;
      }
      this.turnDeadline = this.turnStart + (this.turnBase || TURN_MS) + g.turnAdjustMs;
      if (m.isBot) {
        if (this.botBusy) return;
        key = `b:${g.round}:${g.turnNo}`;
        if (key === this.scheduleKey && this.timer) return;
        action = () => this.runBot(seat);
      } else {
        key = `p:${tk}:${g.turnAdjustMs}`;
        if (key === this.scheduleKey && this.timer) return;
        delay = Math.max(0, this.turnDeadline - Date.now());
        action = () => this.autoPlay(seat);
      }
    } else {
      key = `f:${g.round}`;
      if (g.matchOver()) {
        this.clearTimer();
        this.scheduleKey = key;
        return;
      }
      if (key === this.scheduleKey && this.timer) return;
      delay = NEXT_MS;
      action = () => this.startNextRound();
    }

    this.clearTimer();
    this.scheduleKey = key;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.scheduleKey = '';
      action();
    }, delay);
    if (this.timer.unref) this.timer.unref();
  }

  /**
   * Süresi dolan veya bağlantısı kopan oyuncu için: gerekirse taşı geri bırak,
   * taş çek, perdesiz en düşük taşı at.
   */
  autoPlay(seat) {
    const g = this.game;
    if (this.closed || !g || g.phase !== 'playing' || g.current !== seat) return;
    const name = g.players[seat].name;
    if (g.canReturnSide(seat)) g.returnSide(seat);
    if (g.step === 'draw') g.draw(seat);
    if (g.phase === 'playing' && g.current === seat && g.step === 'play') {
      g.say(`${name} için süre doldu, taş otomatik atıldı.`);
      let r = g.discard(seat, bot.autoDiscard(g, seat));
      if (!r.ok) {
        // beklenmedik durum: oyun kilitlenmesin, elindeki başka bir taşı dene
        for (const id of [...g.players[seat].hand]) {
          r = g.discard(seat, id);
          if (r.ok) break;
        }
      }
    }
    this.afterChange();
  }

  async runBot(seat) {
    if (this.botBusy) return;
    this.botBusy = true;
    const g = this.game;
    const can = () =>
      !this.closed &&
      this.game === g &&
      g.phase === 'playing' &&
      g.current === seat &&
      this.connectedHumans().length > 0;
    try {
      await sleep(BOT_MS);
      if (!can()) return;
      if (g.step === 'draw') {
        if (bot.shouldTakeSide(g, seat)) g.takeSide(seat);
        else g.draw(seat);
        this.afterChange();
        if (!can()) return;
        await sleep(Math.floor(BOT_MS / 1.2));
        if (!can()) return;
      }
      const plan = bot.planOpen(g, seat);
      if (plan) {
        const r = g.openGroups(seat, plan);
        this.afterChange();
        if (r.ok) await sleep(BOT_MS);
        if (!can()) return;
      }
      while (can()) {
        const mv = bot.nextProcess(g, seat);
        if (!mv) break;
        const r = g.processTile(seat, mv.tile, mv.meldId);
        this.afterChange();
        if (!r.ok) break;
        await sleep(Math.floor(BOT_MS / 1.6));
      }
      if (!can()) return;
      if (g.canReturnSide(seat)) {
        // Kullanmadı: yandan aldığı taşı geri bırakıp desteden çeker.
        g.returnSide(seat);
        this.afterChange();
        if (!can()) return;
        await sleep(Math.floor(BOT_MS / 1.2));
        if (!can()) return;
        g.draw(seat);
        this.afterChange();
        if (!can()) return;
      }
      g.discard(seat, bot.chooseDiscard(g, seat));
      this.afterChange();
    } catch (e) {
      console.error('bot hatası', e);
    } finally {
      this.botBusy = false;
      this.scheduleKey = '';
      if (!this.closed) this.schedule();
    }
  }
}

class RoomManager {
  constructor(io, wallet = null) {
    this.io = io;
    this.wallet = wallet;
    this.walletSettlements = new Map();
    this.walletMaintenance = false;
    this.roomCreation = Promise.resolve();
    this.rooms = new Map();
    this.sessions = new Map(); // token -> {code, seat}
    this.sweeper = setInterval(() => this.sweep(), 60000);
    this.sweeper.unref();
    if (this.wallet?.grantDaily) this.scheduleDailyReward();
  }

  scheduleDailyReward() {
    const now = Date.now();
    const next = latestRewardTime(now) + DAY_MS;
    const timer = setTimeout(() => {
      void this.maintainWallet();
      this.scheduleDailyReward();
    }, next - now);
    timer.unref();
  }

  newToken() {
    return crypto.randomBytes(18).toString('hex');
  }

  newCode() {
    for (;;) {
      let c = '';
      for (let i = 0; i < 5; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
      if (!this.rooms.has(c)) return c;
    }
  }

  /** Soketin oda üyeliğini doğrular. Yalnızca aktif soket işlem yapabilir. */
  ctx(socket) {
    const token = socket.data && socket.data.token;
    if (!token) return null;
    const s = this.sessions.get(token);
    if (!s) return null;
    const room = this.rooms.get(s.code);
    if (!room) return null;
    const member = room.members[s.seat];
    if (!member || member.token !== token || member.socketId !== socket.id) return null;
    return { room, member };
  }

  settleWallet(id, winners = []) {
    if (this.walletSettlements.has(id)) return;
    const entry = { winners, running: false };
    this.walletSettlements.set(id, entry);
    this.tryWalletSettlement(id, entry);
  }

  consumeRoomFee(id) {
    if (!id || this.walletSettlements.has(id)) return;
    const entry = { winners: [], consumeFee: true, running: false };
    this.walletSettlements.set(id, entry);
    this.tryWalletSettlement(id, entry);
  }

  async tryWalletSettlement(id, entry) {
    if (entry.running) return;
    entry.running = true;
    try {
      if (entry.consumeFee && this.wallet?.consumeRoomFee) {
        await this.wallet.consumeRoomFee(id);
      } else {
        await this.wallet.settle(id, entry.winners);
      }
      this.walletSettlements.delete(id);
    } catch (error) {
      console.error('Wallet settlement:', error.code || error.name);
    } finally {
      entry.running = false;
    }
  }

  async maintainWallet() {
    if (this.walletMaintenance) return;
    this.walletMaintenance = true;
    try {
      const cutoff = latestRewardTime();
      if (this.wallet?.grantDaily && this.lastRewardCutoff !== cutoff) {
        await this.wallet.grantDaily();
        this.lastRewardCutoff = cutoff;
      }
      if (this.wallet?.maintain) {
        const active = [...this.rooms.values()].map((r) => r.walletMatch).filter(Boolean);
        await this.wallet.maintain([...active, ...this.walletSettlements.keys()]);
      }
      for (const [id, entry] of this.walletSettlements) await this.tryWalletSettlement(id, entry);
    } catch (error) {
      console.error('Wallet maintenance:', error.code || error.name);
    } finally {
      this.walletMaintenance = false;
    }
  }

  async accountFor(token) {
    const id = await this.wallet?.authenticate(token);
    if (id && this.safety) await this.safety.loadBlocks(id);
    return id ? this.wallet.profile(id) : null;
  }

  // ------------------------------------------------------------------ lobi
  listRooms() {
    return ok('', { rooms: [...this.rooms.values()]
      .filter((r) => !r.quickPlay && !r.started && !r.closed && r.connectedHumans().length > 0)
      .map((r) => ({ code: r.code, name: r.name,
        count: r.members.filter(Boolean).length,
        locked: Boolean(r.passwordDigest),
        friendsRoom: !!r.friendsRoom,
        assisted: r.settings.assisted, folding: r.settings.folding,
        totalRounds: r.settings.totalRounds,
        turnSeconds: r.settings.turnSeconds,
        stake: r.stake,
        carrotEntry: r.friendsRoom ? 0 : r.stake,
        carrotPrize: r.friendsRoom ? 0 : potPrize(r.stake) })) });
  }

  async createRoom(socket, d) {
    if (this.ctx(socket)) return fail('Zaten bir odadasın.');
    if (this.rooms.size >= MAX_ROOMS) return fail('Sunucu dolu, daha sonra tekrar dene.');
    const account = await this.accountFor(d.accountToken);
    if (socket.connected === false) return fail('Bağlantı koptu.');
    if (this.ctx(socket)) return fail('Zaten bir odadasın.');
    if (this.rooms.size >= MAX_ROOMS) return fail('Sunucu dolu, daha sonra tekrar dene.');
    if (!account) return fail('Online oynamak için hesabına giriş yap.');
    const friendsRoom = d.friendsRoom === true;
    const rawPassword = typeof d.password === 'string' ? d.password.trim() : '';
    if (!friendsRoom && rawPassword.length > 0) {
      return fail('Online oyna odalarında şifreli oda oluşturulamaz.');
    }
    if (friendsRoom && rawPassword.length > 0 && !this.validPassword(d.password)) {
      return fail('Oda şifresi 4–64 karakter olmalı.');
    }
    const roomName = cleanName(d.roomName, 24, 'Oda');
    if (offensive(roomName)) return fail('Oda adı topluluk kurallarına uygun değil.');
    if (friendsRoom) {
      return this.queueRoomCreation(() => {
        const room = new Room(this, this.newCode(), roomName, normalizeSettings(d.settings));
        room.friendsRoom = true;
        room.stake = 0;
        if (rawPassword.length > 0) {
          room.passwordKey = crypto.randomBytes(32);
          room.passwordDigest = this.passwordDigest(room, rawPassword);
        }
        return this.openFriendsRoom(socket, room, account);
      });
    }
    if (account.carrots < MIN_STAKE) {
      return fail(seatBalanceMessage(MIN_STAKE, account.carrots));
    }
    const minStake = minStakeForBalance(account.carrots);
    const maxStake = maxStakeForBalance(account.carrots);
    const stake = d.stake == null ? minStake : d.stake;
    if (!Number.isSafeInteger(stake) || stake < MIN_STAKE || stake % STAKE_STEP !== 0) {
      return fail(`En az ${MIN_STAKE} 🥕 ve ${STAKE_STEP}’ün katı bir tutar gir.`);
    }
    if (stake < minStake) {
      return fail(minStakeMessage(minStake, account.carrots));
    }
    if (stake > maxStake) {
      return fail(seatBalanceMessage(stake, account.carrots));
    }
    return this.queueRoomCreation(() => {
      const room = new Room(this, this.newCode(), roomName, normalizeSettings(d.settings, { onlineNonFriends: true }));
      room.friendsRoom = false;
      room.stake = stake;
      return this.openPaidRoom(socket, room, account);
    });
  }

  queueRoomCreation(action) {
    const task = this.roomCreation.then(action);
    this.roomCreation = task.catch(() => {});
    return task;
  }

  async openFriendsRoom(socket, room, account) {
    if (socket.connected === false || this.ctx(socket)) return fail('Bağlantı veya oda durumu değişti.');
    if (this.rooms.size >= MAX_ROOMS) return fail('Sunucu dolu, daha sonra tekrar dene.');
    const payment = crypto.randomUUID();
    const held = this.wallet?.holdRoomFee
      ? await this.wallet.holdRoomFee(payment, account.id)
      : { ok: true };
    if (!held.ok) return held;
    if (socket.connected === false || this.ctx(socket) || this.rooms.size >= MAX_ROOMS) {
      this.settleWallet(payment);
      return fail('Bağlantı veya oda durumu değişti.');
    }
    room.walletMatch = payment;
    return this.addToRoom(socket, room, account);
  }

  async openPaidRoom(socket, room, account) {
    if (socket.connected === false || this.ctx(socket)) return fail('Bağlantı veya oda durumu değişti.');
    if (this.rooms.size >= MAX_ROOMS) return fail('Sunucu dolu, daha sonra tekrar dene.');
    const balance = (await this.wallet.profile(account.id))?.carrots ?? 0;
    if (balance < room.stake) return fail(seatBalanceMessage(room.stake, balance));
    const minStake = minStakeForBalance(balance);
    if (room.stake < minStake) return fail(minStakeMessage(minStake, balance));
    if (socket.connected === false || this.ctx(socket)) return fail('Bağlantı veya oda durumu değişti.');
    return this.addToRoom(socket, room, account);
  }

  validPassword(password) {
    return typeof password === 'string' && password.trim().length >= 4 && password.length <= 64;
  }

  passwordDigest(room, password) {
    return crypto.createHmac('sha256', room.passwordKey).update(password).digest();
  }

  findQuickPlayMatch(account) {
    const minStake = minStakeForBalance(account.carrots);
    const candidates = [...this.rooms.values()].filter((r) =>
      !r.closed && !r.started && !r.starting &&
      !r.friendsRoom && !r.passwordDigest &&
      r.members.includes(null) && r.connectedHumans().length > 0 &&
      r.stake >= minStake && account.carrots >= r.stake &&
      !r.humans().some((m) => m.accountId === account.id));
    candidates.sort((a, b) => {
      const countDiff = b.members.filter(Boolean).length - a.members.filter(Boolean).length;
      if (countDiff !== 0) return countDiff;
      return a.stake - b.stake;
    });
    return candidates[0] || null;
  }

  async checkQuickPlay(socket, d) {
    const account = await this.accountFor(d?.accountToken);
    if (socket.connected === false) return fail('Bağlantı koptu.');
    if (this.ctx(socket)) return fail('Zaten bir odadasın.');
    if (!account) return fail('Hızlı Oyna için hesabına giriş yap.');
    if (account.carrots < MIN_STAKE) {
      return fail(seatBalanceMessage(MIN_STAKE, account.carrots));
    }
    const existing = [...this.rooms.values()].some((room) =>
      !room.closed && room.quickPlay && room.humans().some((m) => m.accountId === account.id));
    if (existing) return fail('Bu hesap zaten bir hızlı oyun odasında.');
    const room = this.findQuickPlayMatch(account);
    if (!room) return ok('', { found: false });
    return ok('', {
      found: true,
      room: {
        code: room.code,
        name: room.name,
        count: room.members.filter(Boolean).length,
        locked: false,
        friendsRoom: false,
        quickPlay: !!room.quickPlay,
        assisted: room.settings.assisted,
        folding: room.settings.folding,
        partners: room.settings.partners,
        totalRounds: room.settings.totalRounds,
        turnSeconds: room.settings.turnSeconds,
        stake: room.stake,
        carrotEntry: room.stake,
        carrotPrize: potPrize(room.stake),
      },
    });
  }

  async quickPlay(socket, d) {
    const account = await this.accountFor(d?.accountToken);
    if (socket.connected === false) return fail('Bağlantı koptu.');
    if (this.ctx(socket)) return fail('Zaten bir odadasın.');
    if (!account) return fail('Hızlı Oyna için hesabına giriş yap.');
    if (account.carrots < MIN_STAKE) {
      return fail(seatBalanceMessage(MIN_STAKE, account.carrots));
    }
    const minStake = minStakeForBalance(account.carrots);
    const targetCode = typeof d?.code === 'string' ? cleanText(d.code).toUpperCase() : '';
    return this.queueRoomCreation(() => {
      if (socket.connected === false || this.ctx(socket)) return fail('Bağlantı veya oda durumu değişti.');
      const quickRooms = [...this.rooms.values()].filter((room) => room.quickPlay && !room.closed);
      if (quickRooms.some((room) => room.humans().some((m) => m.accountId === account.id))) {
        return fail('Bu hesap zaten bir hızlı oyun odasında.');
      }
      if (targetCode) {
        const target = this.rooms.get(targetCode);
        if (!target || target.closed || target.started || target.starting ||
            target.friendsRoom || target.passwordDigest || !target.members.includes(null)) {
          return fail('Seçilen oda artık müsait değil.');
        }
        if (target.humans().some((m) => m.accountId === account.id)) {
          return fail('Bu hesap zaten odada.');
        }
        if (account.carrots < target.stake) {
          return fail(seatBalanceMessage(target.stake, account.carrots));
        }
        if (target.stake < minStake) {
          return fail(minStakeMessage(minStake, account.carrots));
        }
        return this.addToRoom(socket, target, account);
      }
      const room = quickRooms.find((r) => !r.started && !r.starting &&
        r.members.includes(null) && r.connectedHumans().length > 0 &&
        r.stake >= minStake && account.carrots >= r.stake);
      if (room) {
        return this.addToRoom(socket, room, account);
      }
      const created = new Room(this, this.newCode(), 'Hızlı Oyun', normalizeSettings({}, { onlineNonFriends: true }));
      created.quickPlay = true;
      created.friendsRoom = false;
      created.stake = minStake;
      return this.openPaidRoom(socket, created, account);
    });
  }

  addToRoom(socket, room, account) {
    const token = this.newToken();
    const name = account ? account.name : 'Sen';
    const member = room.addHuman(token, name, socket.id, account?.id ?? null);
    if (!member) return fail('Oda dolu.');
    if (!this.rooms.has(room.code)) {
      room.hostSeat = member.seat;
      this.rooms.set(room.code, room);
    }
    this.sessions.set(token, { code: room.code, seat: member.seat });
    socket.data.token = token;
    socket.data.accountId = member.accountId;
    room.touch();
    room.emitTo(member, 'chat_history', room.chat);
    room.broadcastRoom();
    return ok('Odaya girildi.', { token, code: room.code, seat: member.seat });
  }

  async listFriends(d) {
    if (!this.social) return fail('Arkadaş sistemi kullanılamıyor.');
    const result = await this.social.list(d.token);
    if (!result.ok) return result;
    const friends = new Set(result.friends.map((friend) => friend.id));
    result.invites = result.invites.flatMap((invite) => {
      const room = this.rooms.get(invite.code);
      if (!room || room.closed || room.started || room.starting ||
          room.inviteKey !== invite.roomKey || !friends.has(invite.sender) ||
          !room.humans().some((m) => m.accountId === invite.sender && m.connected)) return [];
      return [{ id: invite.id, name: invite.name, code: room.code,
        roomName: room.name, friendsRoom: !!room.friendsRoom,
        entry: room.friendsRoom ? 0 : room.stake }];
    });
    return result;
  }

  async inviteFriend(d) {
    if (!this.social) return fail('Arkadaş sistemi kullanılamıyor.');
    const sender = await this.wallet.authenticate(d.token);
    if (!sender) return fail('Hesabına giriş yap.');
    const room = this.rooms.get(cleanText(d.code).toUpperCase());
    if (!room || room.closed || room.quickPlay || room.started || room.starting ||
        !room.humans().some((m) => m.accountId === sender)) {
      return fail('Davet göndermek için açık bir odanın lobisinde olmalısın.');
    }
    if (!room.members.includes(null)) return fail('Odada boş koltuk yok.');
    const invited = await this.social.invite(sender, d.target, room);
    if (invited.ok && typeof this.io?.of === 'function') {
      const senderMember = room.humans().find((m) => m.accountId === sender);
      const payload = {
        senderName: senderMember?.name || 'Arkadaşın',
        code: room.code,
        roomName: room.name,
        friendsRoom: !!room.friendsRoom,
        entry: room.friendsRoom ? 0 : room.stake,
      };
      for (const peer of this.io.of('/').sockets?.values?.() ?? []) {
        if (peer.data?.accountId === d.target) peer.emit('friend_invite', payload);
      }
    }
    return invited;
  }

  async joinInvite(socket, d) {
    if (!this.social) return fail('Arkadaş sistemi kullanılamıyor.');
    const account = await this.accountFor(d.accountToken);
    if (!account) return fail('Hesabına giriş yap.');
    const invitation = await this.social.invitation(account.id, d.id);
    if (!invitation || !await this.social.friends(account.id, invitation.sender)) {
      return fail('Davetin süresi dolmuş veya davet artık geçerli değil.');
    }
    const room = this.rooms.get(invitation.room_code);
    if (!room || room.inviteKey !== invitation.room_key || room.closed ||
        room.started || room.starting || room.quickPlay ||
        !room.humans().some((m) => m.accountId === invitation.sender && m.connected)) {
      return fail('Davet edilen oda artık katılıma açık değil.');
    }
    if (socket.connected === false || this.ctx(socket)) return fail('Bağlantını ve mevcut odanı kontrol et.');
    if (room.humans().some((m) => m.accountId === account.id)) return fail('Bu hesap zaten odada.');
    if (!room.friendsRoom) {
      if (account.carrots < room.stake) return fail(seatBalanceMessage(room.stake, account.carrots));
      const minStake = minStakeForBalance(account.carrots);
      if (room.stake < minStake) return fail(minStakeMessage(minStake, account.carrots));
    }
    return this.addToRoom(socket, room, account);
  }

  async joinRoom(socket, d) {
    if (this.ctx(socket)) return fail('Zaten bir odadasın.');
    const code = cleanText(d.code).toUpperCase();
    const room = this.rooms.get(code);
    if (!room || room.quickPlay) return fail('Oda bulunamadı.');
    if (room.passwordDigest) {
      const pass = typeof d.password === 'string' ? d.password.trim() : '';
      if (!this.validPassword(pass) ||
          !crypto.timingSafeEqual(room.passwordDigest, this.passwordDigest(room, pass))) {
        return fail('Oda şifresi yanlış.');
      }
    }
    if (room.started) return fail('Oyun başlamış, odaya katılamazsın.');
    const account = await this.accountFor(d.accountToken);
    const accountId = account?.id ?? null;
    if (socket.connected === false) return fail('Bağlantı koptu.');
    if (this.ctx(socket)) return fail('Zaten bir odadasın.');
    if (room.closed || room.started || room.starting) return fail('Oda artık katılıma açık değil.');
    if (!account) return fail('Online oynamak için hesabına giriş yap.');
    if (!room.friendsRoom) {
      if (account.carrots < room.stake) return fail(seatBalanceMessage(room.stake, account.carrots));
      const minStake = minStakeForBalance(account.carrots);
      if (room.stake < minStake) return fail(minStakeMessage(minStake, account.carrots));
    }
    if (room.humans().some((m) => m.accountId === accountId)) {
      return fail('Bu hesap zaten odada.');
    }
    return this.addToRoom(socket, room, account);
  }

  async resume(socket, d) {
    const token = typeof d.token === 'string' ? d.token : '';
    const saved = this.sessions.get(token);
    const member = saved && this.rooms.get(saved.code)?.members[saved.seat];
    if (member?.accountId && (this.blockedAccounts?.has(member.accountId) || await this.social?.db.get("SELECT 1 FROM account_controls WHERE account_id = ? AND status <> 'active'", member.accountId))) return fail('Hesap engellendi.');
    const current = this.ctx(socket);
    if (current) {
      if (current.member.token !== token) return fail('Zaten bir odadas\u0131n.');
      return ok('Odaya d\u00f6n\u00fcld\u00fc.', { code: current.room.code, seat: current.member.seat });
    }
    const s = this.sessions.get(token);
    const room = s && this.rooms.get(s.code);
    const m = room && room.members[s.seat];
    if (!s || !room || !m || m.token !== token) {
      return fail('Oturum bulunamadı (oda kapanmış veya sunucu yeniden başlamış olabilir).');
    }
    const accountId = await this.wallet?.authenticate(d.accountToken);
    if (!accountId || accountId !== m.accountId) {
      return fail('Bu odaya dönmek için aynı hesaba giriş yap.');
    }
    if (this.safety) await this.safety.loadBlocks(accountId);
    if (socket.connected === false || room.closed || room.members[s.seat] !== m ||
        m.token !== token || this.ctx(socket)) {
      return fail('Oturum artık geçerli değil.');
    }
    if (m.graceTimer) {
      clearTimeout(m.graceTimer);
      m.graceTimer = null;
    }
    m.connected = true;
    m.socketId = socket.id;
    socket.data.token = token;
    room.touch();
    room.emitTo(m, 'room', room.roomInfo(m));
    room.emitTo(m, 'chat_history', room.chat);
    if (room.game && !m.inLobby) room.emitTo(m, 'state', room.stateFor(m));
    room.broadcastRoom();
    if (room.game) room.afterChange();
    return ok('Odaya dönüldü.', { code: room.code, seat: m.seat });
  }

  async selectSeat(socket, { seat }) {
    const context = this.ctx(socket);
    if (!context) return fail('Bir odada değilsin.');
    const { room, member } = context;
    if (room.started || room.starting) return fail('Koltuk seçimi kapandı.');
    if (!Number.isInteger(seat) || seat < 0 || seat >= room.members.length) {
      return fail('Geçerli bir koltuk seç.');
    }
    if (seat === member.seat) return ok();
    if (room.members[seat]) return fail('Bu koltuk dolu.');
    if (!room.friendsRoom) {
      const balance = (await this.wallet.profile(member.accountId))?.carrots ?? 0;
      if (balance < room.stake) return fail(seatBalanceMessage(room.stake, balance));
      const minStake = minStakeForBalance(balance);
      if (room.stake < minStake) return fail(minStakeMessage(minStake, balance));
    }
    if (this.ctx(socket)?.member !== member || room.started || room.starting ||
        room.members[seat]) return fail('Koltuk durumu değişti.');

    const oldSeat = member.seat;
    room.members[oldSeat] = null;
    room.members[seat] = member;
    member.seat = seat;
    if (room.hostSeat === oldSeat) room.hostSeat = seat;
    this.sessions.get(member.token).seat = seat;
    for (const player of room.humans()) player.ready = false;
    room.touch();
    room.broadcastRoom();
    return ok('Koltuk değişti.');
  }

  setReady(socket, d) {
    const c = this.ctx(socket);
    if (!c) return fail('Bir odada değilsin.');
    if (c.room.started || c.room.starting) return fail('Oyun başlatılıyor veya başladı.');
    c.member.ready = d.ready === true;
    c.room.touch();
    c.room.broadcastRoom();
    return ok();
  }

  updateSettings(socket, d) {
    const c = this.ctx(socket);
    if (!c) return fail('Bir odada değilsin.');
    if (c.member.seat !== c.room.hostSeat) {
      return fail('Kuralları yalnızca oda sahibi değiştirebilir.');
    }
    if (c.room.started || c.room.starting) return fail('Oyun başladıktan sonra kurallar değiştirilemez.');
    c.room.settings = normalizeSettings(d.settings, { onlineNonFriends: !c.room.friendsRoom });
    c.room.touch();
    c.room.broadcastRoom();
    return ok();
  }

  startGame(socket) {
    const c = this.ctx(socket);
    if (!c) return fail('Bir odada değilsin.');
    c.room.touch();
    return c.room.startGame(c.member);
  }

  returnLobby(socket) {
    const c = this.ctx(socket);
    if (!c) return fail('Bir odada değilsin.');
    const { room, member } = c;
    if (!room.started && !room.game) return ok();
    if (!room.game?.matchOver()) return fail('Maç henüz bitmedi.');
    member.inLobby = true;
    room.touch();
    if (!this.resetLobbyWhenReady(room)) room.broadcastRoom();
    return ok();
  }

  resetLobbyWhenReady(room) {
    if (!room.game?.matchOver() ||
        !room.connectedHumans().some((member) => member.inLobby) ||
        room.connectedHumans().some((member) => !member.inLobby)) return false;
    room.clearTimer();
    room.game = null;
    room.started = false;
    room.nextReady.clear();
    room.members = room.members.map((member) => {
      if (!member) return null;
      if (member.isBot || !member.connected) {
        if (member.token) this.sessions.delete(member.token);
        return null;
      }
      member.ready = false;
      member.inLobby = false;
      return member;
    });
    if (!room.members[room.hostSeat]) room.hostSeat = room.humans()[0].seat;
    room.broadcastRoom();
    return true;
  }

  leaveRoom(socket) {
    const c = this.ctx(socket);
    if (!c) return ok();
    const { room, member } = c;
    this.sessions.delete(member.token);
    socket.data.token = null;
    if (!room.started) {
      this.removeMember(room, member);
      return ok();
    }
    // Oyun sırasında ayrılırsa yerine bot geçer.
    if (member.graceTimer) clearTimeout(member.graceTimer);
    const name = member.name;
    member.isBot = true;
    member.token = null;
    member.connected = true;
    member.socketId = null;
    room.game.players[member.seat].isBot = true;
    room.game.say(`${name} masadan ayrıldı, yerine bot geçti.`);
    if (room.humans().length === 0) {
      this.closeRoom(room, 'Tüm oyuncular ayrıldı.');
      return ok();
    }
    if (room.hostSeat === member.seat) room.hostSeat = room.humans()[0].seat;
    if (!this.resetLobbyWhenReady(room)) {
      room.broadcastRoom();
      room.afterChange();
    }
    return ok();
  }

  removeMember(room, member) {
    if (room.started) return;
    if (member.graceTimer) clearTimeout(member.graceTimer);
    room.members[member.seat] = null;
    if (member.token) this.sessions.delete(member.token);
    if (room.humans().length === 0) {
      this.closeRoom(room, 'Oda boşaldı.');
      return;
    }
    if (room.hostSeat === member.seat) room.hostSeat = room.humans()[0].seat;
    room.broadcastRoom();
  }

  onDisconnect(socket) {
    const c = this.ctx(socket);
    if (!c) return;
    const { room, member } = c;
    member.connected = false;
    member.socketId = null;
    room.touch();
    if (!room.started) {
      member.graceTimer = setTimeout(() => {
        if (room.members[member.seat] === member && !member.connected) {
          this.removeMember(room, member);
        }
      }, LOBBY_GRACE_MS);
      if (member.graceTimer.unref) member.graceTimer.unref();
      room.broadcastRoom();
    } else if (!this.resetLobbyWhenReady(room)) {
      room.afterChange(); // diğer oyuncular bağlantı durumunu görür, sıra zamanlayıcısı güncellenir
    }
  }

  closeRoom(room, reason) {
    if (room.closed) return;
    if (room.walletMatch) {
      this.settleWallet(room.walletMatch);
      room.walletMatch = null;
    }
    room.closed = true;
    room.clearTimer();
    for (const m of room.humans()) {
      room.emitTo(m, 'closed', { reason });
      if (m.graceTimer) clearTimeout(m.graceTimer);
      if (m.token) this.sessions.delete(m.token);
    }
    this.rooms.delete(room.code);
  }

  sweep() {
    void this.maintainWallet();
    this.safety?.prune();
    const now = Date.now();
    for (const room of [...this.rooms.values()]) {
      if (room.connectedHumans().length === 0 && now - room.lastActive > IDLE_CLOSE_MS) {
        this.closeRoom(room, 'Oda uzun süre boş kaldığı için kapatıldı.');
      }
    }
  }

  // ------------------------------------------------------------------ sohbet
  async sendEmoji(socket, { emojiId, targetSeat } = {}) {
    const c = this.ctx(socket), emoji = emojiById(emojiId);
    if (!c) return fail('Bir odada değilsin.');
    const { room, member } = c;
    if (!emoji || !Number.isInteger(targetSeat) || targetSeat < 0 || targetSeat > 3 || !room.members[targetSeat]) return fail('Geçersiz emoji veya oyuncu.');
    const now = Date.now(), target = room.members[targetSeat];
    if (this.safety?.isBlocked(member.accountId, target.accountId)) return fail('Engellenen oyuncuyla emoji etkileşimi kapalı.');
    if (member.emojiSending || now - (member.lastEmoji ?? 0) < 3000) return fail('Emoji göndermek için 3 saniye bekle.');
    member.emojiSending = true;
    try {
      if (!await this.market?.canUse(member.accountId, emojiId)) return fail('Bu emoji sende yok veya süresi dolmuş.');
      const current = this.ctx(socket);
      if (!current || current.room !== room || current.member !== member || room.closed || room.members[targetSeat] !== target) return fail('Masa durumu değişti.');
      member.lastEmoji = Date.now();
      const reaction = { id: crypto.randomUUID(), emojiId, glyph: emoji.glyph, fromSeat: member.seat, targetSeat, time: member.lastEmoji };
      room.touch();
      for (const viewer of room.humans()) room.emitTo(viewer, 'emoji_reaction', reaction);
      return ok('Gönderildi.');
    } finally { member.emojiSending = false; }
  }

  chat(socket, d) {
    if (this.safety) return this.safety.chat(socket, d);
    return this.postChat(socket, d);
  }

  postChat(socket, d) {
    const c = this.ctx(socket);
    if (!c) return fail('Bir odada değilsin.');
    const text = cleanText(d.text);
    if (!text) return fail('Boş mesaj gönderilemez.');
    if (text.length > CHAT_MAX) return fail(`Mesaj en fazla ${CHAT_MAX} karakter olabilir.`);
    const now = Date.now();
    if (now - c.member.lastChat < CHAT_GAP_MS) return fail('Çok hızlı mesaj gönderiyorsun.');
    c.member.lastChat = now;
    c.room.touch();
    c.room.pushChat({ id: crypto.randomUUID(), senderAccountId: c.member.accountId ?? null,
      seat: c.member.seat, author: c.member.name, text, time: now });
    return ok('Gönderildi.');
  }

  // ----------------------------------------------------------------- hamleler
  act(socket, fn, broadcast = true) {
    const c = this.ctx(socket);
    if (!c) return fail('Bir odada değilsin.');
    const { room, member } = c;
    if (!room.game) return fail('Oyun henüz başlamadı.');
    room.touch();
    const res = fn(room.game, member.seat, room, member);
    if (broadcast) room.afterChange(); // ceza gibi durum değişiklikleri reddedilen hamlede de olabilir
    return res;
  }

  draw(socket) {
    return this.act(socket, (g, s) => g.draw(s));
  }

  takeSide(socket) {
    return this.act(socket, (g, s) => g.takeSide(s));
  }

  returnSide(socket) {
    return this.act(socket, (g, s) => g.returnSide(s));
  }

  previewOpen(socket, d) {
    const groups = parseGroups(d.groups);
    if (!groups) return fail('Geçersiz istek.');
    return this.act(socket, (g, s) => g.previewOpen(s, groups), false);
  }

  openGroups(socket, d) {
    const groups = parseGroups(d.groups);
    if (!groups) return fail('Geçersiz istek.');
    return this.act(socket, (g, s) => g.openGroups(s, groups));
  }

  processTile(socket, d) {
    const tile = parseTile(d.tile);
    if (tile === null || !Number.isInteger(d.meldId)) return fail('Geçersiz istek.');
    return this.act(socket, (g, s) => g.processTile(s, tile, d.meldId));
  }

  returnProcessedTile(socket, d) {
    const tile = parseTile(d.tile);
    if (tile === null) return fail('Geçersiz taş.');
    return this.act(socket, (g, s) => g.returnProcessedTile(s, tile));
  }

  autoProcess(socket) {
    return this.act(socket, (g, s) => g.autoProcess(s));
  }

  processPair(socket, d) {
    if (!Array.isArray(d.tiles) || d.tiles.length !== 2 || !Number.isInteger(d.target)) {
      return fail('Geçersiz istek.');
    }
    const a = parseTile(d.tiles[0]);
    const b = parseTile(d.tiles[1]);
    if (a === null || b === null) return fail('Geçersiz istek.');
    return this.act(socket, (g, s) => g.processPair(s, a, b, d.target));
  }

  swapOkey(socket, d) {
    const tile = parseTile(d.tile);
    if (tile === null || !Number.isInteger(d.meldId) || !Number.isInteger(d.index)) {
      return fail('Geçersiz istek.');
    }
    return this.act(socket, (g, s) => g.swapOkey(s, tile, d.meldId, d.index));
  }

  gatherOpen(socket) {
    return this.act(socket, (g, s) => g.gatherOpen(s));
  }

  gatherTiles(socket) {
    return this.act(socket, (g, s) => g.gatherTiles(s));
  }

  discard(socket, d) {
    const tile = parseTile(d.tile);
    if (tile === null) return fail('Geçersiz istek.');
    return this.act(socket, (g, s) => g.discard(s, tile));
  }

  showIndicator(socket, d) {
    const tile = parseTile(d.tile);
    if (tile === null) return fail('Geçersiz istek.');
    return this.act(socket, (g, s) => g.showIndicator(s, tile));
  }

  placeIndicator(socket) {
    return this.act(socket, (g, s) => {
      if (g.phase !== 'indicator') return fail('Gösterge aşaması bitti.');
      if (g.starter !== s) return fail('Göstergeyi yalnızca başlayan oyuncu yerleştirebilir.');
      g.confirmIndicator();
      return ok('Gösterge yerleştirildi.');
    });
  }

  readyNext(socket) {
    return this.act(socket, (g, s, room, member) => room.readyNext(member), false);
  }
}

module.exports = { RoomManager, normalizeSettings };
