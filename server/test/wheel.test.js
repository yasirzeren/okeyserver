'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet } = require('../src/wallet');
const { PostgresWallet } = require('../src/postgres_wallet');
const { PGlite } = require('@electric-sql/pglite');
const { Market } = require('../src/market');
const { Social } = require('../src/social');
const { Management } = require('../src/management');
const { AccountLifecycle } = require('../src/account_lifecycle');
const { WHEEL_DAILY_LIMIT, WHEEL_MAX_REWARD, SLICE_WEIGHTS, slicesForTier } = require('../src/wheel_catalog');

async function setup(pg) {
  let wallet, database;
  if (!pg) {
    wallet = new Wallet(':memory:');
  } else {
    database = new PGlite();
    let tail = Promise.resolve();
    wallet = new PostgresWallet({
      query: (sql, args) => database.query(sql, args),
      connect: async () => {
        const previous = tail;
        let release;
        tail = new Promise((resolve) => { release = resolve; });
        await previous;
        return { query: (sql, args) => database.query(sql, args), release };
      },
      end: () => database.close(),
    });
    wallet.db.exec = (sql) => database.exec(sql);
    await wallet.initialize();
  }
  const account = await wallet.register({
    email: 'wheel@example.test',
    name: 'WheelUser',
    password: 'wheel-pass-2026',
  });
  const social = new Social(wallet);
  await social.initialize();
  const management = new Management(
    wallet,
    { rooms: new Map(), ctx: () => null, leaveRoom() {} },
    { of: () => ({ sockets: new Map() }) },
    social.db,
  );
  const market = new Market(wallet, { units: {} });
  await market.initialize();
  const lifecycle = new AccountLifecycle(wallet, management);
  return {
    wallet,
    account,
    market,
    lifecycle,
    db: market.db,
    close: () => (database ? database.close() : wallet.db.close()),
  };
}

test('wheel tiers scale 3x per step (800->2400->7200->21600->64800) with 60/30/10 weights', () => {
  const t0 = slicesForTier(0);
  const t1 = slicesForTier(1);
  const t2 = slicesForTier(2);
  const t3 = slicesForTier(3);
  const t4 = slicesForTier(4);
  assert.deepEqual(t0, [100, 200, 300, 400, 500, 600, 700, 800]);
  assert.equal(t1[7], 2400);
  assert.equal(t2[7], 7200);
  assert.equal(t3[7], 21600);
  assert.equal(t4[7], 64800);
  assert.equal(WHEEL_MAX_REWARD, 64800);
  assert.equal(SLICE_WEIGHTS.slice(0, 4).reduce((s, w) => s + w, 0), 60);
  assert.equal(SLICE_WEIGHTS.slice(4, 6).reduce((s, w) => s + w, 0), 30);
  assert.equal(SLICE_WEIGHTS.slice(6, 8).reduce((s, w) => s + w, 0), 10);
  for (let i = 0; i < WHEEL_DAILY_LIMIT; i++) {
    for (const v of slicesForTier(i)) {
      assert.ok(v > 0 && v <= WHEEL_MAX_REWARD);
    }
  }
});

for (const pg of [false, true]) {
  test(`${pg ? 'PostgreSQL' : 'SQLite'} wheel: 1 free + 4 ad spins, idempotency, limit, and deletion`, async () => {
    const f = await setup(pg);
    const { market, lifecycle, account, db } = f;
    const { token, profile: { id } } = account;
    try {
      const initial = await market.catalog(token);
      assert.equal(initial.wheel.used, 0);
      assert.equal(initial.wheel.limit, 5);
      assert.equal(initial.wheel.freeAvailable, true);
      assert.equal(initial.wheel.maxReward, 64800);
      assert.deepEqual(initial.wheel.slices, slicesForTier(0));

      // First spin is free and idempotent for the same requestId.
      const freeReq = { mode: 'free', requestId: 'wheel_spin_free_0001' };
      const [r1, r2] = await Promise.all([
        market.spinWheel(token, freeReq),
        market.spinWheel(token, freeReq),
      ]);
      assert.equal(r1.ok, true);
      assert.equal(r2.ok, true);
      assert.equal([r1, r2].filter((r) => r.duplicate).length, 1);
      const freeReward = r1.spin.reward;
      assert.ok(freeReward > 0 && freeReward <= WHEEL_MAX_REWARD);
      let expectedBalance = 1000 + freeReward;
      assert.equal((await market.catalog(token)).balance, expectedBalance);

      // Second spin without ad fails.
      const rejected = await market.spinWheel(token, { mode: 'free', requestId: 'wheel_spin_free_0002' });
      assert.equal(rejected.ok, false);
      assert.equal(rejected.code, 'wheel_ad_required');

      // Spins 2..5 succeed with mode: 'ad'.
      for (let slot = 2; slot <= 5; slot++) {
        const res = await market.spinWheel(token, {
          mode: 'ad',
          requestId: `wheel_spin_ad_00000${slot}`,
        });
        assert.equal(res.ok, true);
        assert.equal(res.spin.slot, slot);
        assert.equal(res.spin.source, 'ad');
        assert.deepEqual(res.spin.slices, slicesForTier(slot - 1));
        expectedBalance += res.spin.reward;
        assert.equal(res.balance, expectedBalance);
      }

      // 6th spin fails with daily limit.
      const over = await market.spinWheel(token, { mode: 'ad', requestId: 'wheel_spin_ad_000006' });
      assert.equal(over.ok, false);
      assert.equal(over.code, 'wheel_daily_limit');

      // Deletion cleans up wheel tables.
      assert.equal((await lifecycle.remove(token, 'wheel-pass-2026', 'SİL')).ok, true);
      assert.equal(Number((await db.get('SELECT COUNT(*) AS n FROM market_wheel_spins WHERE account_id = ?', id)).n), 0);
      assert.equal(Number((await db.get('SELECT COUNT(*) AS n FROM market_wheel_daily WHERE account_id = ?', id)).n), 0);
    } finally {
      await f.close();
    }
  });
}
