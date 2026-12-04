'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { Wallet } = require('../src/wallet');
const { RoomManager } = require('../src/rooms');

const credentials = (n) => ({
  email: `test${n}@example.test`,
  password: 'fixture-secret-23',
  name: `Oyuncu ${n}`,
});

test('account balance survives restart and pending entries are refunded once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bunny-wallet-'));
  const path = join(dir, 'wallet.sqlite');
  let wallet = new Wallet(path);
  try {
    const accounts = [0, 1, 2, 3].map((i) => wallet.register(credentials(i)));
    const ids = accounts.map((a) => a.profile.id);
    for (const account of accounts) assert.match(account.profile.playerCode, /^[1-9][0-9]{7}$/);
    assert.equal(new Set(accounts.map(a => a.profile.playerCode)).size, 4);
    assert.equal(wallet.register(credentials(0)).ok, false);
    assert.equal(wallet.login({ ...credentials(0), password: 'incorrect' }).ok, false);
    assert.equal(wallet.login(credentials(0)).profile.carrots, 1000);
    assert.equal(wallet.hold('m1', ids).ok, true);
    assert.equal(wallet.hold('m1', ids).ok, false);
    assert.equal(wallet.profile(ids[0]).carrots, 900);
    assert.equal(wallet.settle('m1', [0]), true);
    assert.equal(wallet.settle('m1', [0]), false);
    assert.equal(wallet.profile(ids[0]).carrots, 1300);
    assert.equal(wallet.hold('m2', ids).ok, true);
    wallet.db.close();
    wallet = new Wallet(path);
    assert.equal(wallet.account(accounts[0].token).profile.carrots, 1300);
    assert.equal(wallet.account(accounts[0].token).profile.playerCode, accounts[0].profile.playerCode);
    assert.equal(wallet.account(accounts[1].token).profile.carrots, 900);
    assert.equal(wallet.settle('m2'), false);
    wallet.logout(accounts[0].token);
    assert.equal(wallet.authenticate(accounts[0].token), null);
  } finally {
    wallet.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('online room validates dynamic stake, takes 10% commission and pays team winnings; friends room charges flat 4000 fee', async () => {
  const wallet = new Wallet(':memory:');
  const manager = new RoomManager({ to: () => ({ emit() {} }) }, wallet);
  try {
    const sockets = [0, 1, 2, 3].map((i) => ({ id: String(i), data: {} }));
    const users = sockets.map((_, i) => wallet.register(credentials(i)));
    const settings = { partners: true, indicatorRule: false, totalRounds: 1 };
    assert.equal((await manager.createRoom(sockets[0], { stake: 200 })).ok, false);
    const created = await manager.createRoom(sockets[0], {
      accountToken: users[0].token, settings,
    });
    const room = manager.rooms.get(created.code);
    assert.equal(room.stake, 200);
    assert.equal(wallet.profile(users[0].profile.id).carrots, 1000);
    assert.equal((await manager.joinRoom(sockets[1], { code: created.code, accountToken: users[0].token })).ok, false);
    wallet.credit(users[1].profile.id, 'test-poor', -896, 'Test');
    assert.match((await manager.joinRoom(sockets[1], { code: created.code, accountToken: users[1].token })).message, /200.*104/);
    wallet.credit(users[1].profile.id, 'test-restored', 896, 'Test');
    for (let i = 1; i < 4; i++) {
      assert.equal((await manager.joinRoom(sockets[i], { code: created.code, accountToken: users[i].token })).ok, true);
      manager.setReady(sockets[i], { ready: true });
    }
    const balances = () => users.map((u) => wallet.profile(u.profile.id).carrots);
    wallet.credit(users[1].profile.id, 'test-depleted', -896, 'Test');
    assert.equal((await manager.startGame(sockets[0])).ok, false);
    assert.deepEqual(balances(), [1000, 104, 1000, 1000]);
    assert.equal(room.members[1], null);
    wallet.credit(users[1].profile.id, 'test-refunded', 896, 'Test');
    assert.equal((await manager.joinRoom(sockets[1], { code: created.code, accountToken: users[1].token })).ok, true);
    manager.setReady(sockets[1], { ready: true });
    const starts = await Promise.all([manager.startGame(sockets[0]), manager.startGame(sockets[0])]);
    assert.equal(starts.filter((result) => result.ok).length, 1);
    assert.deepEqual(balances(), [800, 800, 800, 800]);
    room.game.phase = 'finished';
    [10, 50, 10, 50].forEach((score, seat) => { room.game.players[seat].score = score; });
    room.afterChange();
    room.afterChange();
    manager.closeRoom(room, 'Test completed.');
    // 4 * 200 = 800 pot, 10% rake => 720 prize split across 2 winning teammates (360 each).
    assert.deepEqual(balances(), [1160, 800, 1160, 800]);

    // 100,000 balance enforces 20,000 min and blocks >100,000 stake.
    const whale = wallet.register(credentials(99));
    wallet.credit(whale.profile.id, 'whale-grant', 99000, 'Grant');
    const wsock = { id: 'whale', data: {} };
    assert.equal((await manager.createRoom(wsock, { accountToken: whale.token, stake: 105000 })).ok, false);
    assert.equal((await manager.createRoom(wsock, { accountToken: whale.token, stake: 19900 })).ok, false);
    const wroom = await manager.createRoom(wsock, { accountToken: whale.token, stake: 20000 });
    assert.equal(wroom.ok, true);
    manager.closeRoom(manager.rooms.get(wroom.code), 'Test done');

    // Friends room charges flat 4,000 fee to host on create, refunds if closed unstarted, consumes on start.
    const host = users[0];
    assert.equal((await manager.createRoom({ id: 'poor-f', data: {} }, {
      accountToken: users[1].token, friendsRoom: true,
    })).ok, false);
    wallet.credit(host.profile.id, 'friends-host-fund', 4000, 'Grant'); // 1160 + 4000 = 5160
    const fs0 = { id: 'fs0', data: {} };
    const cancelled = await manager.createRoom(fs0, { accountToken: host.token, friendsRoom: true });
    assert.equal(cancelled.ok, true);
    assert.equal(wallet.profile(host.profile.id).carrots, 1160);
    manager.closeRoom(manager.rooms.get(cancelled.code), 'Host left before start');
    assert.equal(wallet.profile(host.profile.id).carrots, 5160);

    const friends = await manager.createRoom(fs0, { accountToken: host.token, friendsRoom: true, settings });
    assert.equal(friends.ok, true);
    assert.equal(wallet.profile(host.profile.id).carrots, 1160);
    const fRoom = manager.rooms.get(friends.code);
    for (let i = 1; i < 4; i++) {
      const s = { id: `f-guest-${i}`, data: {} };
      assert.equal((await manager.joinRoom(s, { code: friends.code, accountToken: users[i].token })).ok, true);
      manager.setReady(s, { ready: true });
    }
    assert.equal((await manager.startGame(fs0)).ok, true);
    await new Promise((r) => setTimeout(r, 10));
    fRoom.game.phase = 'finished';
    [10, 50, 10, 50].forEach((score, seat) => { fRoom.game.players[seat].score = score; });
    fRoom.afterChange();
    manager.closeRoom(fRoom, 'Friends match finished');
    assert.deepEqual(balances(), [1160, 800, 1160, 800]);
  } finally {
    for (const room of manager.rooms.values()) manager.closeRoom(room, 'Test completed.');
    clearInterval(manager.sweeper);
    wallet.db.close();
  }
});

test('admin adjustment requires a role, records the actor, and is applied once', async () => {
  const wallet = new Wallet(':memory:');
  try {
    const admin = wallet.register(credentials(0));
    const player = wallet.register(credentials(1));
    const change = { accountId: player.profile.id, amount: 500,
      reason: 'Turnuva hediyesi', requestId: 'a'.repeat(32) };
    assert.equal(wallet.adminLookup(player.token, credentials(0).email).ok, false);
    assert.equal(wallet.adminAdjust(admin.token, change).ok, false);
    assert.equal(wallet.setAdmin(admin.profile.id, true), true);
    assert.equal(wallet.account(admin.token).profile.isAdmin, true);
    assert.equal(wallet.adminLookup(admin.token, credentials(1).email).target.id, player.profile.id);
    assert.equal(wallet.adminAdjust(admin.token, change).target.carrots, 1500);
    assert.equal(wallet.adminAdjust(admin.token, change).target.carrots, 1500);
    assert.equal(wallet.adminAdjust(admin.token, { ...change, amount: 900 }).ok, false);
    assert.equal(wallet.adminAdjust(admin.token, { ...change, requestId: 'b'.repeat(32), amount: -2000 }).ok, false);
    assert.equal(wallet.adminAdjust(admin.token, { ...change, requestId: 'c'.repeat(32), amount: -100 }).target.carrots, 1400);
    const audit = wallet.db.prepare('SELECT admin_id, amount, reason FROM admin_adjustments ORDER BY rowid').all();
    assert.deepEqual(audit.map((row) => row.amount), [500, -100]);
    assert.equal(audit[0].admin_id, admin.profile.id);
    assert.equal(audit[0].reason, change.reason);
    assert.equal(wallet.db.prepare('SELECT amount FROM movements WHERE account_id = ? ORDER BY time DESC, rowid DESC LIMIT 1').get(player.profile.id).amount, -100);
    wallet.setAdmin(admin.profile.id, false);
    assert.equal(wallet.adminAdjust(admin.token, change).ok, false);
  } finally {
    wallet.db.close();
  }
});
test('daily reward is issued once per Turkish noon and expires unclaimed gifts without accumulation', async () => {
  const wallet = new Wallet(':memory:');
  try {
    const { token, profile: {id: a} } = wallet.register(credentials(21));
    const noon = Date.UTC(2026, 10, 14, 9);
    wallet.db.prepare("UPDATE movements SET time = ? WHERE ref = 'welcome'").run(noon - 1);
    wallet.grantDaily(noon - 1);
    assert.equal(wallet.profile(a).carrots, 1000);
    wallet.grantDaily(noon);
    wallet.grantDaily(noon + 1000);
    assert.equal(wallet.profile(a).carrots, 1000);
    assert.equal(wallet.account(token, noon + 1000).pendingDaily, 1);
    assert.equal(wallet.claimDaily(token, noon + 1000).profile.carrots, 1500);
    assert.equal(wallet.claimDaily(token, noon + 1000).profile.carrots, 1500);
    wallet.grantDaily(noon + 2 * 86400000);
    assert.equal(wallet.account(token, noon + 2 * 86400000).pendingDaily, 1);
    assert.equal(wallet.claimDaily(token, noon + 2 * 86400000).profile.carrots, 2000);
  } finally {
    wallet.db.close();
  }
});

test('carrot activity is private and limited to the latest five nonzero entries', () => {
  const wallet = new Wallet(':memory:');
  try {
    const a = wallet.register(credentials(61));
    const b = wallet.register(credentials(62));
    for (let i = 1; i <= 6; i++) {
      wallet.transaction(() => wallet.credit(a.profile.id, 'qa-' + i,
        i % 2 ? i * 10 : -i * 10, 'İşlem ' + i));
    }
    wallet.transaction(() => wallet.credit(b.profile.id, 'other', 900, 'Other player'));
    const activity = wallet.activity(a.token);
    assert.equal(activity.ok, true);
    assert.equal(activity.balance, 970);
    assert.deepEqual(activity.movements.map(m => m.amount), [-60, 50, -40, 30, -20]);
    assert.equal(activity.movements.some(m => m.reason === 'Other player'), false);
    assert.equal(wallet.activity('invalid').ok, false);
  } finally {
    wallet.db.close();
  }
});
