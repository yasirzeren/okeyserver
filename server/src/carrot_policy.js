'use strict';

const ROOM_COST = 4000;
const DAILY_CARROTS = 500;
const DAY_MS = 86400000;
const MIN_STAKE = 100;
const STAKE_STEP = 100;
const POT_RAKE_PERCENT = 10;

function minStakeForBalance(balance) {
  const safe = Math.max(0, Number.isFinite(Number(balance)) ? Math.floor(Number(balance)) : 0);
  return Math.max(MIN_STAKE, Math.floor((safe * 0.2) / STAKE_STEP) * STAKE_STEP);
}

function maxStakeForBalance(balance) {
  const safe = Math.max(0, Number.isFinite(Number(balance)) ? Math.floor(Number(balance)) : 0);
  return Math.floor(safe / STAKE_STEP) * STAKE_STEP;
}

function potPrize(stake) {
  return Math.floor((stake * 4 * (100 - POT_RAKE_PERCENT)) / 100);
}

// Türkiye uses UTC+3, so local noon is 09:00 UTC.
function latestRewardTime(now = Date.now()) {
  const noonUtc = 9 * 3600000;
  return Math.floor((now - noonUtc) / DAY_MS) * DAY_MS + noonUtc;
}

module.exports = {
  ROOM_COST,
  DAILY_CARROTS,
  DAY_MS,
  MIN_STAKE,
  STAKE_STEP,
  POT_RAKE_PERCENT,
  minStakeForBalance,
  maxStakeForBalance,
  potPrize,
  latestRewardTime,
};
