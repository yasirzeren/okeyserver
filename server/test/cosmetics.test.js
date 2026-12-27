'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Wallet } = require('../src/wallet');
const { PostgresWallet } = require('../src/postgres_wallet');
const { PGlite } = require('@electric-sql/pglite');
const { Market } = require('../src/market');
const { COSMETICS, COSMETIC_CATEGORIES } = require('../src/cosmetic_catalog');
const { Social } = require('../src/social');
const { Management } = require('../src/management');
const { AccountLifecycle } = require('../src/account_lifecycle');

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
  const admin = await wallet.register({
    email: 'admin-cosmetic@example.test',
    name: 'AdminUser',
    password: 'admin-pass-2026',
  });
  await wallet.setAdmin(admin.profile.id, true);
  const account = await wallet.register({
    email: 'cosmetic@example.test',
    name: 'CosmeticUser',
    password: 'cosmetic-pass-2026',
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
    admin,
    account,
    market,
    lifecycle,
    db: market.db,
    close: () => (database ? database.close() : wallet.db.close()),
  };
}

for (const pg of [false, true]) {
  test(`${pg ? 'PostgreSQL' : 'SQLite'} admin playerCode carrot grant and 6-category cosmetic market (default free + 300K-1.5M)`, async () => {
    const f = await setup(pg);
    const { wallet, market, lifecycle, admin, account, db } = f;
    const { token, profile: { id } } = account;
    try {
      // Price range guardrails: defaults are 0, paid items min 300.000, max 1.500.000.
      const defaultItems = COSMETICS.filter((c) => c.isDefault);
      const paidPrices = COSMETICS.filter((c) => !c.isDefault).map((c) => c.priceCarrots);
      assert.equal(defaultItems.length, 6);
      assert.equal(defaultItems.every((c) => c.priceCarrots === 0), true);
      assert.equal(Math.min(...paidPrices), 300000);
      assert.equal(Math.max(...paidPrices), 1500000);
      assert.deepEqual([...COSMETIC_CATEGORIES], ['theme', 'home', 'tile', 'rack', 'frame', 'finish']);

      // Admin can look up and grant carrots using 8-digit playerCode!
      const playerProfile = await wallet.profile(id);
      assert.match(playerProfile.playerCode, /^\d{8}$/);
      const foundByCode = await wallet.adminLookup(admin.token, playerProfile.playerCode);
      assert.equal(foundByCode.ok, true);
      assert.equal(foundByCode.target.id, id);
      assert.equal(foundByCode.target.playerCode, playerProfile.playerCode);

      const grantByCode = await wallet.adminAdjust(admin.token, {
        playerCode: playerProfile.playerCode,
        amount: 5250000,
        reason: 'Kozmetik testi',
        requestId: '1'.repeat(32),
      });
      assert.equal(grantByCode.ok, true);
      assert.equal(grantByCode.target.carrots, 5251000);

      const initial = await market.catalog(token);
      assert.equal(initial.ok, true);
      assert.equal(initial.cosmeticCatalog.length, COSMETICS.length);
      assert.deepEqual(initial.cosmeticInventory, []);
      assert.deepEqual(initial.equippedCosmetics, {
        theme: null,
        home: null,
        tile: null,
        rack: null,
        frame: null,
        finish: null,
      });

      // Cannot equip unowned cosmetic.
      assert.equal((await market.equipCosmetic(token, { category: 'theme', itemId: 'theme_rose' })).code, 'not_owned');

      // Concurrent duplicate requestId is idempotent and charges once.
      const buyReq = { itemId: 'theme_rose', requestId: 'cosmetic_req_theme_0001' };
      const results = await Promise.all([
        market.buyCosmetic(token, buyReq),
        market.buyCosmetic(token, buyReq),
      ]);
      assert.equal(results.every((r) => r.ok), true);
      assert.equal(results.filter((r) => r.duplicate).length, 1);

      const afterTheme = await market.catalog(token);
      assert.equal(afterTheme.balance, 4351000); // 5251000 - 900000
      assert.equal(afterTheme.equippedCosmetics.theme, 'theme_rose');

      // Duplicate purchase of already owned item fails.
      assert.equal((await market.buyCosmetic(token, { itemId: 'theme_rose', requestId: 'cosmetic_req_theme_0002' })).code, 'already_owned');
      // Default item is already owned and cannot be bought.
      assert.equal((await market.buyCosmetic(token, { itemId: 'theme_default', requestId: 'cosmetic_req_theme_def1' })).code, 'already_owned');

      // Buy home, tile, rack, frame, finish items.
      assert.equal((await market.buyCosmetic(token, { itemId: 'home_aegean', requestId: 'cosmetic_req_home_00001' })).ok, true); // -450000 -> 3901000
      assert.equal((await market.buyCosmetic(token, { itemId: 'tile_royal', requestId: 'cosmetic_req_tile_00001' })).ok, true); // -1500000 -> 2401000
      assert.equal((await market.buyCosmetic(token, { itemId: 'rack_marble', requestId: 'cosmetic_req_rack_00001' })).ok, true); // -750000 -> 1651000
      assert.equal((await market.buyCosmetic(token, { itemId: 'frame_bunny_crest', requestId: 'cosmetic_req_frame_0001' })).ok, true); // -1200000 -> 451000
      assert.equal((await market.buyCosmetic(token, { itemId: 'finish_confetti', requestId: 'cosmetic_req_finish_001' })).ok, true); // -375000 -> 76000

      const full = await market.catalog(token);
      assert.equal(full.balance, 76000);
      assert.deepEqual(full.equippedCosmetics, {
        theme: 'theme_rose',
        home: 'home_aegean',
        tile: 'tile_royal',
        rack: 'rack_marble',
        frame: 'frame_bunny_crest',
        finish: 'finish_confetti',
      });

      // Insufficient balance check (76000 < 300000).
      assert.equal((await market.buyCosmetic(token, { itemId: 'tile_porcelain', requestId: 'cosmetic_req_tile_00002' })).code, 'insufficient_balance');

      // Equip default theme item clears equipped override, then re-equip paid theme.
      const unequipped = await market.equipCosmetic(token, { category: 'theme', itemId: 'theme_default' });
      assert.equal(unequipped.ok, true);
      assert.equal(unequipped.equippedCosmetics.theme, null);

      const reequipped = await market.equipCosmetic(token, { category: 'theme', itemId: 'theme_rose' });
      assert.equal(reequipped.ok, true);
      assert.equal(reequipped.equippedCosmetics.theme, 'theme_rose');

      // Account deletion cleans up cosmetic tables.
      const deleted = await lifecycle.remove(token, 'cosmetic-pass-2026', 'SİL');
      assert.equal(deleted.ok, true);
      assert.equal(Number((await db.get('SELECT COUNT(*) AS n FROM market_cosmetic_inventory WHERE account_id = ?', id)).n), 0);
      assert.equal(Number((await db.get('SELECT COUNT(*) AS n FROM market_cosmetic_purchases WHERE account_id = ?', id)).n), 0);
      assert.equal(Number((await db.get('SELECT COUNT(*) AS n FROM market_cosmetic_equipped WHERE account_id = ?', id)).n), 0);
    } finally {
      await f.close();
    }
  });
}
