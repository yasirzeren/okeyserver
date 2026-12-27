'use strict';
const { randomBytes, randomInt, randomUUID, createHash, createHmac, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const { PostgresDatabase } = require('./wallet_database');
const { ENTRY_CARROTS } = require('./wallet');
const { offensive } = require('./community_safety');

const derive = promisify(scrypt);
const hashToken = (token) => createHash('sha256').update(token).digest('hex');
const validToken = (token) => typeof token === 'string' && /^[0-9a-f]{64}$/.test(token);
const { ROOM_COST, DAILY_CARROTS, DAY_MS, POT_RAKE_PERCENT, latestRewardTime } = require('./carrot_policy');
const fail = (message) => ({ ok: false, message });
const resetDigest = (secret, email, code) =>
  createHmac('sha256', secret).update(email + '\0' + code).digest('hex');
const TOKEN_LIFETIME = 30 * DAY_MS;
const MATCH_LEASE = 5 * 60 * 1000;

class PostgresWallet {
  constructor(pool) { this.db = new PostgresDatabase(pool); }

  async initialize() {
    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
        salt TEXT NOT NULL, password TEXT NOT NULL,
        carrots BIGINT NOT NULL DEFAULT 0 CHECK(carrots >= 0)
      );
      CREATE TABLE IF NOT EXISTS player_codes (
        account_id TEXT PRIMARY KEY REFERENCES accounts(id),
        code TEXT NOT NULL UNIQUE CHECK(length(code) = 8)
      );
      CREATE TABLE IF NOT EXISTS sessions (
        hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), expires BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS password_resets (
        account_id TEXT PRIMARY KEY REFERENCES accounts(id), digest TEXT NOT NULL,
        issued BIGINT NOT NULL, expires BIGINT NOT NULL, attempts INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS matches (
        id TEXT PRIMARY KEY, account_ids JSONB NOT NULL, status TEXT NOT NULL, expires BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS admins (account_id TEXT PRIMARY KEY REFERENCES accounts(id));
      CREATE TABLE IF NOT EXISTS admin_adjustments (
        admin_id TEXT NOT NULL REFERENCES accounts(id), request_id TEXT NOT NULL,
        account_id TEXT NOT NULL REFERENCES accounts(id), amount BIGINT NOT NULL,
        reason TEXT NOT NULL, time BIGINT NOT NULL, PRIMARY KEY(admin_id, request_id)
      );
      CREATE TABLE IF NOT EXISTS daily_reward_state (
        id INTEGER PRIMARY KEY, last_cutoff BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS movements (
        account_id TEXT NOT NULL REFERENCES accounts(id), ref TEXT NOT NULL,
        amount BIGINT NOT NULL, reason TEXT NOT NULL, time BIGINT NOT NULL,
        sequence BIGSERIAL, PRIMARY KEY(account_id, ref)
      );
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'accounts'
            AND column_name = 'carrots' AND data_type = 'integer'
        ) THEN
          ALTER TABLE accounts ALTER COLUMN carrots TYPE BIGINT;
          ALTER TABLE movements ALTER COLUMN amount TYPE BIGINT;
          ALTER TABLE admin_adjustments ALTER COLUMN amount TYPE BIGINT;
        END IF;
      END $$;
      CREATE INDEX IF NOT EXISTS movements_history ON movements(account_id, time DESC, sequence DESC);
      CREATE INDEX IF NOT EXISTS held_matches ON matches(expires) WHERE status = 'held';
    `);
    await this.db.exec(require('./management_schema').replace('bunny_manager_email_hash(email)', "encode(sha256(convert_to(email, 'UTF8')), 'hex')"));
    await this.db.exec(require('./market_schema'));
    await this.db.exec(require('./community_schema'));
    await this.db.exec('ALTER TABLE accounts ADD COLUMN IF NOT EXISTS apple_sub TEXT UNIQUE');
  }

  async credit(db, id, ref, amount, reason) {
    const inserted = await db.run(
      'INSERT INTO movements (account_id, ref, amount, reason, time) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
      id, ref, amount, reason, Date.now());
    if (inserted) await db.run('UPDATE accounts SET carrots = carrots + ? WHERE id = ?', amount, id);
  }

  async profile(id, db = this.db, lock = false) {
    const row = await db.get('SELECT id, name, carrots, apple_sub FROM accounts WHERE id = ?' + (lock ? db.lock : ''), id);
    if (!row) return row;
    let code = await db.get('SELECT code FROM player_codes WHERE account_id = ?', id);
    for (let attempt = 0; !code && attempt < 20; attempt++) {
      await db.run('INSERT INTO player_codes VALUES (?, ?) ON CONFLICT DO NOTHING',
        id, String(randomInt(10000000, 100000000)));
      code = await db.get('SELECT code FROM player_codes WHERE account_id = ?', id);
    }
    if (!code) throw new Error('Could not assign player code');
    return {
      id: row.id,
      name: row.name,
      carrots: Number(row.carrots),
      hasAppleLink: Boolean(row.apple_sub),
      playerCode: code.code,
    };
  }
  async isManager(id) {
    return id != null && !!(await this.db.get('SELECT 1 FROM managers WHERE account_id = ?', id));
  }
  async isAdmin(id) {
    return await this.isManager(id) || (id != null && !!(await this.db.get('SELECT 1 FROM admins WHERE account_id = ?', id)));
  }
  async setAdmin(id, enabled) {
    if (!await this.profile(id)) return false;
    if (enabled) await this.db.run('INSERT INTO admins VALUES (?) ON CONFLICT DO NOTHING', id);
    else await this.db.run('DELETE FROM admins WHERE account_id = ?', id);
    return true;
  }

  async authenticate(token) {
    if (!validToken(token)) return null;
    const now = Date.now();
    const hash = hashToken(token);
    const session = await this.db.get(
      `SELECT account_id, expires FROM sessions s WHERE hash = ? AND expires > ? AND NOT EXISTS(SELECT 1 FROM account_controls c WHERE c.account_id = s.account_id AND c.status <> 'active')`, hash, now);
    if (session && Number(session.expires) < now + 7 * DAY_MS) {
      await this.db.run('UPDATE sessions SET expires = ? WHERE hash = ? AND expires > ?',
        now + TOKEN_LIFETIME, hash, now);
    }
    return session?.account_id ?? null;
  }

  async session(db, id) {
    if (await db.get("SELECT 1 FROM account_controls WHERE account_id = ? AND status <> 'active'", id)) return fail('Hesap kullanılamıyor.');
    const token = randomBytes(32).toString('hex');
    await db.run('DELETE FROM sessions WHERE expires <= ?', Date.now());
    await db.run('INSERT INTO sessions VALUES (?, ?, ?)', hashToken(token), id, Date.now() + TOKEN_LIFETIME);
    const profile = await this.profile(id, db);
    const isManager = !!(await db.get('SELECT 1 FROM managers WHERE account_id = ?', id));
    const isAdmin = isManager || !!(await db.get('SELECT 1 FROM admins WHERE account_id = ?', id));
    return { ok: true, token, profile: { ...profile, isAdmin, isManager } };
  }

  async register({ email, password, name }) {
    email = typeof email === 'string' ? email.trim().toLowerCase() : '';
    name = typeof name === 'string' ? name.trim() : '';
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('Geçerli bir e-posta gir.');
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) return fail('Şifre 8–128 karakter olmalı.');
    if (!name || name.length > 14 || /[\u0000-\u001f\u007f]/.test(name)) return fail('Oyuncu adı 1–14 karakter olmalı.');
    if (offensive(name)) return fail('Uygun bir oyuncu adı seç.');
    const id = randomUUID();
    const salt = randomBytes(16).toString('hex');
    const hash = (await derive(password, salt, 64)).toString('hex');
    return this.db.transaction(async (db) => {
      const inserted = await db.run(
        'INSERT INTO accounts (id,email,name,salt,password) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING',
        id, email, name, salt, hash);
      if (!inserted) return fail('Bu e-posta ile hesap oluşturulamadı.');
      await this.credit(db, id, 'welcome', 1000, 'Başlangıç hediyesi');
      return this.session(db, id);
    });
  }

  async login({ email, password }) {
    if (typeof email !== 'string' || email.length > 254 || typeof password !== 'string' || password.length > 128) {
      return fail('E-posta veya şifre hatalı.');
    }
    const row = await this.db.get('SELECT * FROM accounts WHERE email = ?', email.trim().toLowerCase());
    const hash = await derive(password, row?.salt ?? '00000000000000000000000000000000', 64);
    if (!row || !timingSafeEqual(hash, Buffer.from(row.password, 'hex'))) return fail('E-posta veya şifre hatalı.');
    return this.db.transaction(async (db) => {
      const current = await db.get('SELECT password, salt FROM accounts WHERE id = ?' + db.lock, row.id);
      if (current?.password !== row.password || current?.salt !== row.salt) {
        return fail('E-posta veya şifre hatalı.');
      }
      return this.session(db, row.id);
    });
  }

  async loginWithApple({ appleSub, email, name }) {
    const sub = typeof appleSub === 'string' ? appleSub.trim() : '';
    if (!sub) return fail('Geçersiz Apple kullanıcı kimliği.');
    const cleanEmail = typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim().toLowerCase())
      ? email.trim().toLowerCase()
      : null;
    let cleanName = typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f]/g, '').trim() : '';
    if (cleanName.length > 14) cleanName = cleanName.slice(0, 14).trim();
    if (!cleanName || offensive(cleanName)) cleanName = `Oyuncu${randomInt(1000, 9999)}`;

    return this.db.transaction(async (db) => {
      const existingBySub = await db.get('SELECT id FROM accounts WHERE apple_sub = ?' + db.lock, sub);
      if (existingBySub) return this.session(db, existingBySub.id);

      if (cleanEmail) {
        const existingByEmail = await db.get('SELECT id, apple_sub FROM accounts WHERE email = ?' + db.lock, cleanEmail);
        if (existingByEmail) {
          if (existingByEmail.apple_sub && existingByEmail.apple_sub !== sub) {
            return fail('Bu e-posta başka bir Apple hesabına bağlı.');
          }
          await db.run('UPDATE accounts SET apple_sub = ? WHERE id = ?', sub, existingByEmail.id);
          return this.session(db, existingByEmail.id);
        }
      }

      const id = randomUUID();
      const safeEmail = cleanEmail || `apple_${createHash('sha256').update(sub).digest('hex').slice(0, 16)}@privaterelay.appleid.com`;
      const salt = randomBytes(16).toString('hex');
      const password = randomBytes(32).toString('hex');
      const hash = (await derive(password, salt, 64)).toString('hex');
      await db.run(
        'INSERT INTO accounts (id, email, name, salt, password, apple_sub) VALUES (?, ?, ?, ?, ?, ?)',
        id, safeEmail, cleanName, salt, hash, sub,
      );
      await this.credit(db, id, 'welcome', 1000, 'Başlangıç hediyesi');
      return this.session(db, id);
    });
  }

  async sendResetCode({ email }, { secret, send }) {
    email = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return fail('Geçerli bir e-posta gir.');
    }
    const code = String(randomInt(1000000)).padStart(6, '0');
    const digest = resetDigest(secret, email, code);
    const now = Date.now();
    const accountId = await this.db.transaction(async (db) => {
      const account = await db.get('SELECT id FROM accounts WHERE email = ?' + db.lock, email);
      if (!account) return null;
      const current = await db.get('SELECT issued FROM password_resets WHERE account_id = ?', account.id);
      if (current && Number(current.issued) > now - 60000) return null;
      await db.run(`
        INSERT INTO password_resets (account_id, digest, issued, expires, attempts)
        VALUES (?, ?, ?, ?, 0)
        ON CONFLICT (account_id) DO UPDATE SET digest = EXCLUDED.digest,
          issued = EXCLUDED.issued, expires = EXCLUDED.expires, attempts = 0
      `, account.id, digest, now, now + 10 * 60000);
      return account.id;
    });
    if (accountId) {
      void Promise.resolve().then(() => send(email, code)).catch(() => {
        console.error('Password reset email delivery failed.');
      });
    }
    return { ok: true, message: 'Bu e-posta bir hesaba bağlıysa sıfırlama kodu gönderilir.' };
  }

  async resetPassword({ email, code, password }, secret) {
    email = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const invalid = fail('Kod yanlış, kullanılmış veya süresi dolmuş.');
    if (email.length > 254 || typeof code !== 'string' || !/^\d{6}$/.test(code)) return invalid;
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      return fail('Şifre 8–128 karakter olmalı.');
    }
    return this.db.transaction(async (db) => {
      const account = await db.get('SELECT id FROM accounts WHERE email = ?' + db.lock, email);
      if (!account) return invalid;
      const reset = await db.get('SELECT digest, expires, attempts FROM password_resets WHERE account_id = ?', account.id);
      if (!reset || reset.attempts >= 5 || Number(reset.expires) <= Date.now()) return invalid;
      const expected = resetDigest(secret, email, code);
      if (!timingSafeEqual(Buffer.from(reset.digest, 'hex'), Buffer.from(expected, 'hex'))) {
        await db.run('UPDATE password_resets SET attempts = attempts + 1 WHERE account_id = ?', account.id);
        return invalid;
      }
      const salt = randomBytes(16).toString('hex');
      const hash = (await derive(password, salt, 64)).toString('hex');
      await db.run('UPDATE accounts SET salt = ?, password = ? WHERE id = ?', salt, hash, account.id);
      await db.run('UPDATE password_resets SET attempts = 5 WHERE account_id = ?', account.id);
      await db.run('DELETE FROM sessions WHERE account_id = ?', account.id);
      return { ok: true, message: 'Şifren değiştirildi. Yeni şifrenle giriş yap.' };
    });
  }

  async logout(token) {
    if (validToken(token)) await this.db.run('DELETE FROM sessions WHERE hash = ?', hashToken(token));
    return { ok: true };
  }

  async account(token, now = Date.now()) {
    const id = await this.authenticate(token);
    if (!id) return fail('Oturum açman gerekiyor.');
    const cutoff = latestRewardTime(now);
    await this.grantDaily(now);
    const row = await this.db.get(`
      SELECT a.id, a.name, a.carrots, a.email, a.apple_sub, pc.code AS player_code,
        EXISTS(SELECT 1 FROM managers m WHERE m.account_id = a.id) AS is_manager,
        EXISTS(SELECT 1 FROM admins ad WHERE ad.account_id = a.id) AS is_carrot_admin,
        (SELECT COUNT(*) FROM movements mv WHERE mv.account_id = a.id AND mv.ref = ? AND mv.amount = 0) AS pending_daily
      FROM accounts a LEFT JOIN player_codes pc ON pc.account_id = a.id WHERE a.id = ?`, 'daily:' + cutoff, id);
    if (!row) return fail('Oturum açman gerekiyor.');
    const profile = row.player_code
      ? { id: row.id, name: row.name, carrots: Number(row.carrots), hasAppleLink: Boolean(row.apple_sub), playerCode: row.player_code }
      : await this.profile(id);
    return { ok: true, profile: { ...profile, email: row.email,
      isAdmin: row.is_manager || row.is_carrot_admin, isManager: row.is_manager },
      pendingDaily: Number(row.pending_daily), dailyCutoff: cutoff };
  }
  async activity(token) {
    const id = await this.authenticate(token);
    if (!id) return fail('Oturum açman gerekiyor.');
    return this.db.transaction(async (db) => {
      const profile = await this.profile(id, db, true);
      const movements = await db.all(
        'SELECT amount,reason,time FROM movements WHERE account_id = ? AND amount <> 0 ORDER BY time DESC,sequence DESC LIMIT 5', id);
      return { ok: true, balance: profile.carrots,
        movements: movements.map((m) => ({ ...m, amount: Number(m.amount), time: Number(m.time) })) };
    });
  }

  async adminLookup(token, query) {
    if (!await this.isAdmin(await this.authenticate(token))) return fail('Yönetici yetkisi gerekli.');
    if (typeof query !== 'string' || !query.trim() || query.length > 254) {
      return fail('E-posta veya oyuncu kimliği gir.');
    }
    const trimmed = query.trim();
    const row = await this.db.get(`
      SELECT a.id, a.name, a.email, a.carrots, p.code AS "playerCode"
      FROM accounts a
      LEFT JOIN player_codes p ON p.account_id = a.id
      WHERE a.email = ? OR p.code = ?
    `, trimmed.toLowerCase(), trimmed);
    if (!row) return fail('Oyuncu bulunamadı.');
    const full = await this.profile(row.id);
    return {
      ok: true,
      target: {
        id: row.id,
        name: row.name,
        email: row.email,
        carrots: Number(row.carrots),
        playerCode: row.playerCode || full?.playerCode || null,
      },
    };
  }

  async adminAdjust(token, { accountId, playerCode, amount, reason, requestId }) {
    const admin = await this.authenticate(token);
    if (!await this.isAdmin(admin)) return fail('Yönetici yetkisi gerekli.');
    const rawCode = typeof playerCode === 'string' && playerCode.trim()
      ? playerCode.trim()
      : (typeof accountId === 'string' && /^\d{8}$/.test(accountId.trim()) ? accountId.trim() : null);
    let resolvedId = typeof accountId === 'string' && accountId.length === 36 ? accountId : null;
    if (!resolvedId && rawCode && /^\d{8}$/.test(rawCode)) {
      resolvedId = (await this.db.get('SELECT account_id FROM player_codes WHERE code = ?', rawCode))?.account_id ?? null;
      if (!resolvedId) return fail('Oyuncu bulunamadı.');
    }
    if (typeof resolvedId !== 'string' || resolvedId.length !== 36 ||
        !Number.isSafeInteger(amount) || amount === 0 ||
        typeof reason !== 'string' || !reason.trim() || reason.length > 180 ||
        typeof requestId !== 'string' || !/^[0-9a-f]{32}$/.test(requestId)) {
      return fail('Geçerli bir miktar ve gerekçe gir.');
    }
    reason = reason.trim();
    return this.db.transaction(async (db) => {
      // A request may wait for a pool connection after its first role check.
      // Serialize with management actions, then require the current session and
      // role again so queued requests cannot outlive revoked admin access.
      await db.get('SELECT id FROM management_state WHERE id = 1 FOR UPDATE');
      const authorized = await db.get(`
        SELECT 1 FROM sessions s WHERE s.hash = ? AND s.account_id = ? AND s.expires > ?
          AND (EXISTS(SELECT 1 FROM admins WHERE account_id = s.account_id)
            OR EXISTS(SELECT 1 FROM managers WHERE account_id = s.account_id))
          AND NOT EXISTS(SELECT 1 FROM account_controls c
            WHERE c.account_id = s.account_id AND c.status <> 'active')`,
      hashToken(token), admin, Date.now());
      if (!authorized) return fail('Yönetici yetkisi gerekli.');
      const target = await this.profile(resolvedId, db, true);
      if (!target || await db.get("SELECT 1 FROM account_controls WHERE account_id = ? AND status = 'deleted'", resolvedId)) return fail('Oyuncu bulunamadı.');
      const previous = await db.get(
        'SELECT account_id,amount,reason FROM admin_adjustments WHERE admin_id = ? AND request_id = ?', admin, requestId);
      if (previous) {
        return previous.account_id === resolvedId && Number(previous.amount) === amount && previous.reason === reason
          ? { ok: true, target } : fail('Bu işlem kimliği daha önce kullanıldı.');
      }
      if (target.carrots + amount < 0 || !Number.isSafeInteger(target.carrots + amount)) {
        return fail('Bu değişiklik geçerli bir bakiye bırakmıyor.');
      }
      await db.run('INSERT INTO admin_adjustments VALUES (?,?,?,?,?,?)', admin, requestId, resolvedId, amount, reason, Date.now());
      await this.credit(db, resolvedId, `admin:${admin}:${requestId}`, amount, `Yönetici: ${reason}`);
      return { ok: true, target: await this.profile(resolvedId, db) };
    });
  }

  async claimDaily(token, now = Date.now()) {
    const id = await this.authenticate(token);
    if (!id) return fail('Oturum açman gerekiyor.');
    await this.grantDaily(now);
    await this.db.transaction(async (db) => {
      await this.profile(id, db, true);
      const count = await db.run(
        'UPDATE movements SET amount = ?, time = ? WHERE account_id = ? AND ref = ? AND amount = 0',
        DAILY_CARROTS, now, id, 'daily:' + latestRewardTime(now));
      if (count) await db.run('UPDATE accounts SET carrots = carrots + ? WHERE id = ?', DAILY_CARROTS, id);
    });
    return this.account(token, now);
  }

  async grantDaily(now = Date.now()) {
    const latest = latestRewardTime(now);
    const state = await this.db.get('SELECT last_cutoff FROM daily_reward_state WHERE id = 1');
    if (state && Number(state.last_cutoff) >= latest) return;
    return this.db.transaction(async (db) => {
      await db.run('INSERT INTO daily_reward_state VALUES (1, ?) ON CONFLICT DO NOTHING', latest - DAY_MS);
      const previous = Number((await db.get('SELECT last_cutoff FROM daily_reward_state WHERE id = 1' + db.lock)).last_cutoff);
      if (previous >= latest) return;
      await db.run("DELETE FROM movements WHERE ref LIKE 'daily:%' AND amount = 0 AND time < ?", latest);
      await db.run(
        "INSERT INTO movements (account_id, ref, amount, reason, time) SELECT account_id, ?, 0, 'Günlük havuç hediyesi', ? FROM movements WHERE ref = 'welcome' AND time <= ? ON CONFLICT DO NOTHING",
        'daily:' + latest, latest, latest);
      await db.run('UPDATE daily_reward_state SET last_cutoff = ? WHERE id = 1', latest);
    });
  }
  async holdRoomFee(matchId, payerId) {
    if (!payerId) return fail('Arkadaş odası açmak için hesabına giriş yap.');
    return this.db.transaction(async (db) => {
      const profile = await this.profile(payerId, db, true);
      const balance = profile?.carrots ?? 0;
      if (balance < ROOM_COST) {
        return {
          ...fail(`Arkadaş odası açmak için ${ROOM_COST} 🥕 gerekiyor. Bakiyen ${balance} 🥕.`),
          insufficient: [{ id: payerId, balance }],
        };
      }
      const inserted = await db.run(
        "INSERT INTO matches VALUES (?, ?, 'held', ?) ON CONFLICT DO NOTHING",
        matchId,
        JSON.stringify({ payer: payerId, fee: ROOM_COST, mode: 'room_fee' }),
        Date.now() + MATCH_LEASE,
      );
      if (!inserted) return fail('Oda zaten açıldı.');
      await this.credit(db, payerId, `entry:${matchId}`, -ROOM_COST, 'Arkadaş odası açma ücreti');
      return { ok: true };
    });
  }

  async consumeRoomFee(matchId) {
    return this.db.transaction(async (db) => {
      const match = await db.get('SELECT * FROM matches WHERE id = ?' + db.lock, matchId);
      if (match?.status !== 'held') return false;
      const entry = match.account_ids;
      if (entry?.mode !== 'room_fee') return false;
      await db.run("UPDATE matches SET status = 'paid' WHERE id = ?", matchId);
      return true;
    });
  }

  async hold(matchId, ids, stake = null, { potRakePercent = POT_RAKE_PERCENT } = {}) {
    if (ids.length !== 4 || ids.some((id) => !id) || new Set(ids).size !== 4) {
      return fail('Havuçlu maç için dört farklı hesap gerekli.');
    }
    return this.db.transaction(async (db) => {
      const rake = Number.isInteger(potRakePercent) && potRakePercent >= 0 && potRakePercent < 100
        ? potRakePercent
        : 0;
      const cost = stake === null ? ENTRY_CARROTS : (rake > 0 ? stake : stake + stake / 20);
      const sorted = [...ids].sort();
      const insufficient = [];
      // Lock the same ordered roster in one query; no profile/code lookups are needed for a debit.
      const locked = await db.all('SELECT id, carrots FROM accounts WHERE id IN (?, ?, ?, ?) ORDER BY id' + db.lock, ...sorted);
      const balances = new Map(locked.map(row => [row.id, Number(row.carrots)]));
      for (const id of sorted) {
        const balance = balances.get(id) ?? 0;
        if (balance < cost) insufficient.push({ id, balance });
      }
      if (insufficient.length) return { ...fail('Bazı oyuncuların havucu yetersiz.'), insufficient };
      const payload = stake === null
        ? ids
        : rake > 0
          ? { stake, players: ids, potRakePercent: rake }
          : { stake, players: ids };
      const inserted = await db.run(
        "INSERT INTO matches VALUES (?, ?, 'held', ?) ON CONFLICT DO NOTHING",
        matchId, JSON.stringify(payload), Date.now() + MATCH_LEASE);
      if (!inserted) return fail('Maç zaten başlatıldı.');
      for (const id of sorted) await this.credit(db, id, `entry:${matchId}`, -cost, 'Masa giriş ücreti');
      return { ok: true };
    });
  }

  async settle(matchId, winners = [], expiredOnly = false) {
    return this.db.transaction(async (db) => {
      const match = await db.get('SELECT * FROM matches WHERE id = ?' + db.lock, matchId);
      if (match?.status !== 'held' || (expiredOnly && Number(match.expires) > Date.now())) return false;
      const entry = match.account_ids;
      if (!Array.isArray(entry) && entry?.mode === 'room_fee') {
        const fee = Number.isInteger(entry.fee) ? entry.fee : ROOM_COST;
        const refund = winners.length === 0;
        if (refund && entry.payer) {
          await this.credit(db, entry.payer, `refund:${matchId}`, fee, 'İptal edilen arkadaş odası iadesi');
        }
        await db.run('UPDATE matches SET status = ? WHERE id = ?', refund ? 'refunded' : 'paid', matchId);
        return true;
      }
      const wager = !Array.isArray(entry) && Number.isInteger(entry.stake);
      const potRakePercent = wager && Number.isInteger(entry.potRakePercent) ? entry.potRakePercent : 0;
      const sponsored = !Array.isArray(entry) && !wager;
      const ids = sponsored || wager ? entry.players : entry;
      const payers = sponsored ? [entry.payer] : ids;
      const cost = sponsored ? ROOM_COST : wager ? (potRakePercent > 0 ? entry.stake : entry.stake + entry.stake / 20) : ENTRY_CARROTS;
      const recipients = ids.filter((id, seat) => id && winners.includes(seat)).sort();
      const refund = !recipients.length && (!sponsored || !winners.length);
      if (refund) {
        for (const id of [...payers].sort()) await this.credit(db, id, `refund:${matchId}`, cost, 'İptal edilen maçın iadesi');
      } else if (recipients.length) {
        const grossPot = payers.length * (wager ? entry.stake : cost);
        const pot = potRakePercent > 0 ? Math.floor((grossPot * (100 - potRakePercent)) / 100) : grossPot;
        const share = Math.floor(pot / recipients.length);
        for (const [i, id] of recipients.entries()) {
          await this.credit(db, id, `win:${matchId}`, share + (i < pot % recipients.length ? 1 : 0), 'Maç ödülü');
        }
      }
      await db.run('UPDATE matches SET status = ? WHERE id = ?', refund ? 'refunded' : 'paid', matchId);
      return true;
    });
  }

  async maintain(activeIds) {
    if (activeIds.length) {
      await this.db.run("UPDATE matches SET expires = ? WHERE status = 'held' AND id = ANY(?::text[])",
        Date.now() + MATCH_LEASE, activeIds);
    }
    const expired = await this.db.all("SELECT id FROM matches WHERE status = 'held' AND expires <= ?", Date.now());
    for (const { id } of expired) await this.settle(id, [], true);
  }
}

module.exports = { PostgresWallet };
