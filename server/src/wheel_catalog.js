'use strict';
const { randomInt } = require('node:crypto');

const WHEEL_DAILY_LIMIT = 5;
const BASE_SLICES = Object.freeze([100, 200, 300, 400, 500, 600, 700, 800]);
// %60 ilk 4 dilim (100-400), %30 orta 2 dilim (500-600), %10 son 2 dilim (700-800).
const SLICE_WEIGHTS = Object.freeze([20, 17, 13, 10, 17, 13, 7, 3]);
const WHEEL_MAX_REWARD = BASE_SLICES[BASE_SLICES.length - 1] * Math.pow(3, WHEEL_DAILY_LIMIT - 1);
const TOTAL_WEIGHT = SLICE_WEIGHTS.reduce((sum, w) => sum + w, 0);

function slicesForTier(tierIndex) {
  const tier = Math.max(0, Math.min(WHEEL_DAILY_LIMIT - 1, Math.floor(Number(tierIndex) || 0)));
  const multiplier = Math.pow(3, tier);
  return BASE_SLICES.map((base) => base * multiplier);
}

function pickWheelSlice(tierIndex) {
  const slices = slicesForTier(tierIndex);
  let roll = randomInt(0, TOTAL_WEIGHT);
  let sliceIndex = 0;
  for (let i = 0; i < SLICE_WEIGHTS.length; i++) {
    roll -= SLICE_WEIGHTS[i];
    if (roll < 0) {
      sliceIndex = i;
      break;
    }
  }
  return {
    sliceIndex,
    reward: slices[sliceIndex],
    slices,
  };
}

module.exports = {
  WHEEL_DAILY_LIMIT,
  WHEEL_MAX_REWARD,
  BASE_SLICES,
  SLICE_WEIGHTS,
  slicesForTier,
  pickWheelSlice,
};
