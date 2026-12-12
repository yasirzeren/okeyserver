'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { RoomManager, normalizeSettings } = require('../src/rooms');

// Sahte Socket.IO: gönderilen olayları kaydeder.
function fakeIo() {
  const sent = [];
  return {
    sent,
    to(id) {
      return { emit: (ev, data) => sent.push({ id, ev, data }) };
    },
  };
}
const sock = (id) => ({ id, data: {} });

function setup() {
  const io = fakeIo();
  const mgr = new RoomManager(io, {
    authenticate: async (token) => token || null,
    hold: async () => ({ ok: true }),
    settle: async () => true,
    profile: async (id) => ({ id, name: id === 'a' ? 'Ali' : id === 'b' ? 'Veli' : id, carrots: 1000 }),
  });
  return { io, mgr };
}

async function fillRoom(mgr, code) {
  const extras = [sock('extra-c'), sock('extra-d')];
  for (const extra of extras) {
    assert.equal((await mgr.joinRoom(extra, { code, accountToken: extra.id })).ok, true);
    mgr.setReady(extra, { ready: true });
  }
  return extras;
}

async function startedRoom(mgr, settings = { indicatorRule: false }) {
  const a = sock('a');
  const b = sock('b');
  const r = await mgr.createRoom(a, { accountToken: 'a', playerName: 'Ali', roomName: 'O', settings });
  const j = await mgr.joinRoom(b, { accountToken: 'b', playerName: 'Veli', code: r.code });
  mgr.setReady(b, { ready: true });
  const extras = await fillRoom(mgr, r.code);
  await mgr.startGame(a);
  return { a, b, r, j, extras, room: mgr.rooms.get(r.code) };
}

test('oda kurma ve kodla katılma', async () => {
  const { mgr } = setup();
  const a = sock('a');
  const r = await mgr.createRoom(a, { accountToken: 'a', playerName: 'Ali', roomName: 'Deneme', settings: {} });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.code.length, 5);
  const j = await mgr.joinRoom(sock('b'), { accountToken: 'b', playerName: 'Veli', code: r.code.toLowerCase() });
  assert.strictEqual(j.ok, true);
  assert.strictEqual(j.seat, 1);
  assert.strictEqual((await mgr.joinRoom(sock('c'), { accountToken: 'c', playerName: 'X', code: 'YOKYO' })).ok, false);
  clearInterval(mgr.sweeper);
});

test('account names override client names and remain exact when several accounts share a name', async (t) => {
  const { io, mgr } = setup();
  mgr.wallet.profile = async (id) => ({ id, name: 'Yasir', carrots: 1000 });
  t.after(() => {
    for (const room of mgr.rooms.values()) room.clearTimer();
    clearInterval(mgr.sweeper);
  });
  const host = sock('socket-a');
  const created = await mgr.createRoom(host, {
    accountToken: 'a', playerName: 'Counterfeit host',
    settings: { indicatorRule: false, turnSeconds: 0 },
  });
  assert.equal(created.ok, true);
  for (const id of ['b', 'c', 'd']) {
    const player = sock(`socket-${id}`);
    assert.equal((await mgr.joinRoom(player, {
      code: created.code, accountToken: id,
      playerName: `Counterfeit ${id}`,
    })).ok, true);
    mgr.setReady(player, { ready: true });
  }
  const room = mgr.rooms.get(created.code);
  assert.deepStrictEqual(room.members.map((m) => m.accountId), ['a', 'b', 'c', 'd']);
  assert.deepStrictEqual(room.members.map((m) => m.name), Array(4).fill('Yasir'));
  assert.equal((await mgr.startGame(host)).ok, true);
  assert.deepStrictEqual(room.game.players.map((p) => p.name), Array(4).fill('Yasir'));
  const state = io.sent.filter((event) => event.ev === 'state' && event.id === host.id).pop().data;
  assert.deepStrictEqual(state.players.map((p) => p.name), Array(4).fill('Yasir'));
});

test('internal guest fallback ignores a supplied name while public rooms still require an account', async (t) => {
  const { mgr } = setup();
  t.after(() => {
    for (const room of mgr.rooms.values()) room.clearTimer();
    clearInterval(mgr.sweeper);
  });
  const created = await mgr.createRoom(sock('a'), {
    accountToken: 'a', settings: {},
  });
  const room = mgr.rooms.get(created.code);
  assert.equal((await mgr.joinRoom(sock('anonymous'), {
    code: created.code, playerName: 'Counterfeit guest',
  })).ok, false);
  const fallback = mgr.addToRoom(sock('internal-guest'), room, null, 'Counterfeit guest');
  assert.equal(fallback.ok, true);
  assert.equal(room.members[fallback.seat].name, 'Sen');
});

test('kuralları yalnızca oda sahibi değiştirir', async () => {
  const { mgr } = setup();
  const a = sock('a');
  const b = sock('b');
  const r = await mgr.createRoom(a, { accountToken: 'a', playerName: 'Ali', roomName: 'O', settings: {} });
  await mgr.joinRoom(b, { accountToken: 'b', playerName: 'Veli', code: r.code });
  assert.strictEqual(mgr.updateSettings(b, { settings: { folding: true } }).ok, false);
  assert.strictEqual(
    mgr.updateSettings(a, { settings: { folding: true, totalRounds: 4, partnerFolding: false } }).ok,
    true
  );
  const s = mgr.rooms.get(r.code).settings;
  assert.strictEqual(s.folding, true);
  assert.strictEqual(s.totalRounds, 4);
  assert.strictEqual(s.partnerFolding, false);
  clearInterval(mgr.sweeper);
});

test('oyunu yalnızca oda sahibi ve herkes hazırken başlatır, sonra kural değişmez', async () => {
  const { mgr } = setup();
  const a = sock('a');
  const b = sock('b');
  const r = await mgr.createRoom(a, { accountToken: 'a', playerName: 'Ali', roomName: 'O', settings: { indicatorRule: false } });
  await mgr.joinRoom(b, { accountToken: 'b', playerName: 'Veli', code: r.code });
  assert.strictEqual((await mgr.startGame(b)).ok, false);
  assert.strictEqual((await mgr.startGame(a)).ok, false);
  mgr.setReady(b, { ready: true });
  await fillRoom(mgr, r.code);
  assert.strictEqual((await mgr.startGame(a)).ok, true);
  const room = mgr.rooms.get(r.code);
  assert.strictEqual(room.members.every(Boolean), true);
  assert.strictEqual(room.members.filter((m) => m.isBot).length, 0);
  assert.strictEqual(mgr.updateSettings(a, { settings: { folding: true } }).ok, false);
  assert.strictEqual((await mgr.joinRoom(sock('c'), { accountToken: 'c', playerName: 'Z', code: r.code })).ok, false);
  room.clearTimer();
  clearInterval(mgr.sweeper);
});

test('durum senkronu: her oyuncu yalnızca kendi elini alır, süre bilgisi gelir', async () => {
  const { io, mgr } = setup();
  const { room } = await startedRoom(mgr);
  const states = io.sent.filter((e) => e.ev === 'state');
  const sa = states.filter((e) => e.id === 'a').pop().data;
  const sb = states.filter((e) => e.id === 'b').pop().data;
  assert.strictEqual(sa.mySeat, 0);
  assert.strictEqual(sb.mySeat, 1);
  assert.deepStrictEqual(sa.myHand, room.game.players[0].hand);
  assert.deepStrictEqual(sb.myHand, room.game.players[1].hand);
  assert.notDeepStrictEqual(sa.myHand, sb.myHand);
  assert.strictEqual(sa.players.every((p) => p.hand === undefined), true);
  assert.ok(sa.turnDeadline > sa.serverTime);
  assert.strictEqual(room.turnBase, 30000);
  assert.strictEqual(sa.canGatherOpen, false);
  assert.strictEqual(sa.canGatherTiles, false);
  room.clearTimer();
  clearInterval(mgr.sweeper);
});

test('gösterge sunumu sahibinden doğrulanır ve odadaki oyunculara bildirilir', async () => {
  const { io, mgr } = setup();
  const { a, b, room } = await startedRoom(mgr, { indicatorRule: true });
  const g = room.game;
  const indicator = 5;
  const heldTile = 18;
  g.pendingIndicator = indicator;
  g.players[0].hand = [heldTile];
  g.players[1].hand = [];

  assert.strictEqual(mgr.showIndicator(b, { tile: heldTile }).ok, false);
  assert.strictEqual(mgr.showIndicator(a, { tile: 106 }).ok, false);
  assert.strictEqual(mgr.showIndicator(a, { tile: heldTile }).ok, true);
  assert.strictEqual(g.indicatorShownBy, 0);
  assert.deepStrictEqual(g.players[0].hand, [heldTile]);
  assert.strictEqual(g.phase, 'indicator');

  const states = io.sent.filter((e) => e.ev === 'state');
  const stateA = states.filter((e) => e.id === 'a').pop().data;
  const stateB = states.filter((e) => e.id === 'b').pop().data;
  assert.strictEqual(stateA.indicatorShownBy, 0);
  assert.strictEqual(stateB.indicatorShownBy, 0);
  assert.strictEqual(stateB.players[0].hand, undefined);
  room.clearTimer();
  clearInterval(mgr.sweeper);
});

test('sırası gelmeyen oyuncunun hamlesi sunucuda reddedilir', async () => {
  const { mgr } = setup();
  const { a, b, room } = await startedRoom(mgr);
  assert.strictEqual(room.game.current, 0);
  assert.strictEqual(mgr.draw(b).ok, false);
  const tile = room.game.players[1].hand[0];
  assert.strictEqual(mgr.discard(b, { tile }).ok, false);
  assert.strictEqual(mgr.discard(a, { tile: 999 }).ok, false);
  assert.strictEqual(mgr.returnSide(b).ok, false);
  assert.strictEqual(mgr.gatherOpen(b).ok, false);
  assert.strictEqual(mgr.gatherTiles(b).ok, false);
  assert.strictEqual(mgr.autoProcess(b).ok, false);
  room.clearTimer();
  clearInterval(mgr.sweeper);
});

test('geçersiz istekler reddedilir (çift işleme, okey alma)', async () => {
  const { mgr } = setup();
  const { a, room } = await startedRoom(mgr);
  assert.strictEqual(mgr.processPair(a, { tiles: [1], target: 1 }).ok, false);
  assert.strictEqual(mgr.processPair(a, { tiles: [1, 999], target: 1 }).ok, false);
  assert.strictEqual(mgr.swapOkey(a, { tile: 'x', meldId: 1, index: 0 }).ok, false);
  assert.strictEqual(mgr.processPair(a, { tiles: [1, 2], target: 1 }).ok, false); // açmamış
  room.clearTimer();
  clearInterval(mgr.sweeper);
});

test('süre dolunca otomatik atış yapılır ve sıra ilerler', async () => {
  const { mgr } = setup();
  const { room } = await startedRoom(mgr);
  const g = room.game;
  assert.strictEqual(g.current, 0);
  const before = g.players[0].hand.length;
  room.autoPlay(0);
  assert.strictEqual(g.players[0].hand.length, before - 1);
  assert.strictEqual(g.discards[0].length, 1);
  assert.notStrictEqual(g.current, 0);
  room.clearTimer();
  clearInterval(mgr.sweeper);
});

test('bağlantı kopması ve yeniden bağlanma aynı koltuğa döner', async () => {
  const { mgr } = setup();
  const { b, j, room } = await startedRoom(mgr);
  mgr.onDisconnect(b);
  assert.strictEqual(room.members[1].connected, false);
  assert.strictEqual(mgr.draw(b).ok, false);
  const res = await mgr.resume(sock('b2'), { token: j.token, accountToken: 'b' });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.seat, 1);
  assert.strictEqual(room.members[1].connected, true);
  assert.strictEqual((await mgr.resume(sock('x'), { token: 'sahte' })).ok, false);
  room.clearTimer();
  clearInterval(mgr.sweeper);
});

test('resume cannot switch an active socket to another room', async () => {
  const { mgr } = setup();
  const a = sock('a');
  const b = sock('b');
  const first = await mgr.createRoom(a, { accountToken: 'a', playerName: 'Ali', roomName: 'Bir', settings: {} });
  const second = await mgr.createRoom(b, { accountToken: 'b', playerName: 'Veli', roomName: 'Iki', settings: {} });

  const res = await mgr.resume(a, { token: second.token });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(mgr.ctx(a).room.code, first.code);
  assert.strictEqual(mgr.ctx(b).room.code, second.code);
  clearInterval(mgr.sweeper);
});

test('oyun sırasında ayrılan oyuncunun yerine bot geçer', async () => {
  const { mgr } = setup();
  const { b, room } = await startedRoom(mgr);
  mgr.leaveRoom(b);
  assert.strictEqual(room.members[1].isBot, true);
  assert.strictEqual(room.game.players[1].isBot, true);
  room.clearTimer();
  clearInterval(mgr.sweeper);
});

test('sohbet: boş, uzun ve hızlı mesajlar reddedilir', async () => {
  const { io, mgr } = setup();
  const a = sock('a');
  await mgr.createRoom(a, { accountToken: 'a', playerName: 'Ali', roomName: 'O', settings: {} });
  assert.strictEqual(mgr.chat(a, { text: '   ' }).ok, false);
  assert.strictEqual(mgr.chat(a, { text: 'x'.repeat(121) }).ok, false);
  assert.strictEqual(mgr.chat(a, { text: 'merhaba' }).ok, true);
  assert.strictEqual(mgr.chat(a, { text: 'tekrar' }).ok, false);
  const msg = io.sent.filter((e) => e.ev === 'chat').pop().data;
  assert.strictEqual(msg.author, 'Ali');
  assert.strictEqual(msg.text, 'merhaba');
  clearInterval(mgr.sweeper);
});

test('ayarlar sabit ceza ve çift kurallarını korur', async () => {
  const s = normalizeSettings({
    pairThreshold: 6,
    wrongOpenPenalty: 0,
    sideTakePenalty: 202,
    workablePenalty: 0,
    folding: 'evet',
    totalRounds: 7,
  });
  assert.strictEqual(s.pairThreshold, 5);
  assert.strictEqual(s.wrongOpenPenalty, 101);
  assert.strictEqual(s.sideTakePenalty, 101);
  assert.strictEqual(s.folding, false);
  assert.strictEqual(s.assisted, true);
  assert.strictEqual(s.partnerFolding, true);
  assert.strictEqual(s.totalRounds, 8);
  assert.strictEqual(s.sideTakePenalty, 101);
  assert.strictEqual(s.workablePenalty, 101);
  assert.strictEqual(normalizeSettings({ totalRounds: 20 }).totalRounds, 20);
  assert.strictEqual(normalizeSettings({ partnerFolding: false }).partnerFolding, false);
  assert.strictEqual(normalizeSettings({
    pairThreshold: 4,
    wrongOpenPenalty: 202,
    sideTakePenalty: 202,
    workablePenalty: 202,
  }).workablePenalty, 101);
});
test('public directory exposes waiting room metadata including friends rooms without private state', async () => {
  const { mgr } = setup();
  mgr.wallet.holdRoomFee = async () => ({ ok: true });
  const a = sock('directory-a');
  const f = sock('directory-f');
  const created = await mgr.createRoom(a, { accountToken: 'a', playerName: 'Ali', roomName: 'Public', settings: {} });
  const friendRoom = await mgr.createRoom(f, { accountToken: 'f', friendsRoom: true, roomName: 'Friends', settings: {} });
  const listed = mgr.listRooms();
  assert.strictEqual(listed.ok, true);
  assert.strictEqual(listed.rooms.length, 2);
  assert.deepStrictEqual(
    Object.keys(listed.rooms[0]).sort(),
    ['assisted', 'carrotEntry', 'carrotPrize', 'code', 'count', 'folding', 'friendsRoom', 'locked', 'name', 'stake', 'totalRounds', 'turnSeconds'],
  );
  const pub = listed.rooms.find((r) => r.code === created.code);
  const fr = listed.rooms.find((r) => r.code === friendRoom.code);
  assert.strictEqual(pub.friendsRoom, false);
  assert.strictEqual(pub.locked, false);
  assert.strictEqual(fr.friendsRoom, true);
  assert.strictEqual(fr.carrotEntry, 0);
  assert.strictEqual(fr.locked, false);
  assert.strictEqual(pub.count, 1);
  assert.equal((await mgr.startGame(a)).ok, false);
  assert.strictEqual(mgr.listRooms().rooms.length, 2);
  mgr.closeRoom(mgr.rooms.get(created.code), 'test');
  mgr.closeRoom(mgr.rooms.get(friendRoom.code), 'test');
  clearInterval(mgr.sweeper);
});

test('bot süresi ve bot sonrası oyuncunun süresi ilk durum paketinde görünür', async () => {
  const { io, mgr } = setup();
  const { room } = await startedRoom(mgr);
  try {
    room.game.current = 2;
    room.game.turnNo++;
    room.afterChange();
    const botView = io.sent.filter((e) => e.id === 'a' && e.ev === 'state').pop().data;
    assert.ok(botView.turnDeadline - botView.serverTime >= 29000);
    room.botBusy = true;
    room.turnStart -= 20000;
    room.turnDeadline -= 20000;
    room.game.current = 0;
    room.game.turnNo++;
    room.afterChange();
    const humanView = io.sent.filter((e) => e.id === 'a' && e.ev === 'state').pop().data;
    assert.strictEqual(humanView.current, 0);
    assert.ok(humanView.turnDeadline - humanView.serverTime >= 29000);
  } finally {
    room.clearTimer();
    clearInterval(mgr.sweeper);
  }
});
test('online rooms forbid passwords while friends rooms allow optional passwords and stranger fill-in', async (t) => {
  const { mgr, io } = setup();
  mgr.wallet.holdRoomFee = async () => ({ ok: true });
  t.after(() => clearInterval(mgr.sweeper));
  const onlineHost = sock('online-host');
  assert.equal((await mgr.createRoom(onlineHost, { accountToken: 'online', password: 'secret-room' })).ok, false);

  const lockedHost = sock('locked-host');
  const locked = await mgr.createRoom(lockedHost, {
    accountToken: 'locked', friendsRoom: true, password: 'secret-room',
  });
  assert.equal(locked.ok, true);
  assert.equal((await mgr.joinRoom(sock('wrong'), {
    accountToken: 'wrong', code: locked.code, password: 'incorrect',
  })).ok, false);
  assert.equal((await mgr.joinRoom(sock('missing'), {
    accountToken: 'missing', code: locked.code,
  })).ok, false);
  assert.equal((await mgr.joinRoom(sock('right'), {
    accountToken: 'right', code: locked.code, password: 'secret-room',
  })).ok, true);
  assert.ok(!JSON.stringify(io.sent).includes('secret-room'));

  const openHost = sock('open-host');
  const open = await mgr.createRoom(openHost, { accountToken: 'open', friendsRoom: true });
  assert.equal(open.ok, true);
  const directory = mgr.listRooms().rooms;
  assert.equal(directory.find((r) => r.code === locked.code).locked, true);
  assert.equal(directory.find((r) => r.code === open.code).locked, false);
  assert.equal((await mgr.joinRoom(sock('stranger'), {
    accountToken: 'stranger', code: open.code,
  })).ok, true);
});

test('quick play checks dynamic balance limits and atomically assigns available seats', async (t) => {
  const { mgr } = setup();
  t.after(() => clearInterval(mgr.sweeper));
  mgr.wallet.profile = async (token) => token && ({
    id: token,
    name: token,
    carrots: token === 'poor' ? 90 : token === 'whale' ? 100000 : 1000,
  });
  const manual = await mgr.createRoom(sock('manual'), { accountToken: 'manual' });
  assert.equal((await mgr.quickPlay(sock('guest'), {})).ok, false);
  assert.equal((await mgr.quickPlay(sock('poor'), { accountToken: 'poor' })).ok, false);
  const matches = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((id) =>
    mgr.quickPlay(sock(id), { accountToken: id })));
  assert.ok(matches.every((result) => result.ok));
  assert.ok(matches.slice(0, 4).every((result) => result.code === matches[0].code));
  assert.equal(new Set(matches.slice(0, 4).map((result) => result.seat)).size, 4);
  assert.notEqual(matches[0].code, manual.code);
  assert.notEqual(matches[4].code, matches[0].code);
  // A 100,000-balance player cannot sit at a 200-stake room; opens at min 20,000 instead.
  const whaleMatch = await mgr.quickPlay(sock('whale'), { accountToken: 'whale' });
  assert.equal(whaleMatch.ok, true);
  assert.notEqual(whaleMatch.code, matches[4].code);
  assert.equal(mgr.rooms.get(whaleMatch.code).stake, 20000);
  assert.equal((await mgr.quickPlay(sock('e-other'), { accountToken: 'e' })).ok, false);
  assert.equal((await mgr.joinRoom(sock('direct'), { code: matches[0].code })).ok, false);
  assert.deepEqual(mgr.listRooms().rooms.map((room) => room.code), [manual.code]);
});

test('players return to the same lobby without dismissing others’ results', async (t) => {
  const { mgr } = setup();
  const { a, b, extras, room } = await startedRoom(mgr, { indicatorRule: false, totalRounds: 1 });
  t.after(() => { room.clearTimer(); clearInterval(mgr.sweeper); });
  assert.equal(mgr.returnLobby(a).ok, false);
  room.game.phase = 'finished';
  assert.equal(mgr.returnLobby(a).ok, true);
  assert.equal(room.roomInfo(room.members[0]).waitingForLobby, true);
  assert.equal(room.roomInfo(room.members[1]).started, true);
  assert.equal(mgr.returnLobby(b).ok, true);
  for (const extra of extras) assert.equal(mgr.returnLobby(extra).ok, true);
  assert.equal(room.started, false);
  assert.equal(room.game, null);
  assert.equal(room.humans().length, 4);
  assert.ok(room.humans().every((member) => !member.ready && !member.inLobby));
  for (const player of [b, ...extras]) assert.equal(mgr.setReady(player, { ready: true }).ok, true);
  assert.equal((await mgr.startGame(a)).ok, true);
});

test('online odada hesap zorunludur ve dönüş aynı hesabı gerektirir', async (t) => {
  const { mgr } = setup();
  t.after(() => clearInterval(mgr.sweeper));
  const host = sock('host');
  const guest = sock('guest');
  assert.match((await mgr.createRoom(host, {})).message, /hesabına giriş/);
  const created = await mgr.createRoom(host, { accountToken: 'host' });
  assert.equal(created.ok, true);
  const join = { code: created.code };
  assert.match((await mgr.joinRoom(guest, join)).message, /hesabına giriş/);
  const entered = await mgr.joinRoom(guest, { ...join, accountToken: 'guest' });
  assert.equal(entered.ok, true);
  assert.equal((await mgr.resume(sock('wrong'), {
    token: entered.token, accountToken: 'other-account',
  })).ok, false);
  assert.equal((await mgr.resume(sock('new-connection'), {
    token: entered.token, accountToken: 'guest',
  })).ok, true);
});

test('quick play check finds budget-appropriate open rooms and joins selected code', async (t) => {
  const { mgr } = setup();
  t.after(() => clearInterval(mgr.sweeper));
  mgr.wallet.profile = async (token) => token && ({
    id: token,
    name: token,
    carrots: token === 'whale' ? 100000 : 1000,
  });
  // Arkadaş odası veya bütçeye uymayan oda eşleşmez
  await mgr.createRoom(sock('friend-host'), { accountToken: 'friend-host', friendsRoom: true, password: 'secret' });
  const whaleCheck = await mgr.checkQuickPlay(sock('whale'), { accountToken: 'whale' });
  assert.equal(whaleCheck.ok, true);
  assert.equal(whaleCheck.found, false);

  const manual = await mgr.createRoom(sock('manual'), { accountToken: 'manual', roomName: 'Masa 1' });
  assert.equal(manual.ok, true);
  const check = await mgr.checkQuickPlay(sock('joiner'), { accountToken: 'joiner' });
  assert.equal(check.ok, true);
  assert.equal(check.found, true);
  assert.equal(check.room.code, manual.code);
  assert.equal(check.room.name, 'Masa 1');
  assert.equal(check.room.count, 1);

  const joined = await mgr.quickPlay(sock('joiner'), { accountToken: 'joiner', code: check.room.code });
  assert.equal(joined.ok, true);
  assert.equal(joined.code, manual.code);
  assert.equal(mgr.rooms.get(manual.code).humans().length, 2);
});

test('online non-friends rooms cap totalRounds at 4 while friends rooms allow up to 20', async (t) => {
  const { mgr } = setup();
  t.after(() => clearInterval(mgr.sweeper));
  const host = sock('online-host');
  const created = await mgr.createRoom(host, {
    accountToken: 'online-host',
    friendsRoom: false,
    settings: { totalRounds: 16 },
  });
  assert.equal(created.ok, true);
  assert.equal(mgr.rooms.get(created.code).settings.totalRounds, 4);
  assert.equal(mgr.updateSettings(host, { settings: { totalRounds: 12 } }).ok, true);
  assert.equal(mgr.rooms.get(created.code).settings.totalRounds, 4);
  assert.equal(mgr.updateSettings(host, { settings: { totalRounds: 2 } }).ok, true);
  assert.equal(mgr.rooms.get(created.code).settings.totalRounds, 2);

  const quick = await mgr.quickPlay(sock('qp'), { accountToken: 'qp' });
  assert.equal(quick.ok, true);
  assert.equal(mgr.rooms.get(quick.code).settings.totalRounds, 4);

  const friendHost = sock('friend-host');
  const friendRoom = await mgr.createRoom(friendHost, {
    accountToken: 'friend-host',
    friendsRoom: true,
    settings: { totalRounds: 16 },
  });
  assert.equal(friendRoom.ok, true);
  assert.equal(mgr.rooms.get(friendRoom.code).settings.totalRounds, 16);
});
