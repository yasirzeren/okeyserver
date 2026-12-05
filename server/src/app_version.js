'use strict';

const DEFAULT_LATEST_BUILD = 3;
const DEFAULT_LATEST_VERSION = '1.0.2';
const DEFAULT_MIN_SUPPORTED_BUILD = 3;
const STORE_URL = 'https://play.google.com/store/apps/details?id=com.bunny101.game';

function parseBuild(value, fallback) {
  const num = Number(value);
  return Number.isInteger(num) && num >= 1 ? num : fallback;
}

function appVersionPayload(env = process.env) {
  const latestBuild = parseBuild(env.BUNNY_LATEST_BUILD, DEFAULT_LATEST_BUILD);
  const minSupportedBuild = Math.min(
    latestBuild,
    parseBuild(env.BUNNY_MIN_SUPPORTED_BUILD, DEFAULT_MIN_SUPPORTED_BUILD),
  );
  const rawVersion = typeof env.BUNNY_LATEST_VERSION === 'string'
    ? env.BUNNY_LATEST_VERSION.trim()
    : '';
  const latestVersion = rawVersion || DEFAULT_LATEST_VERSION;
  return {
    ok: true,
    latestBuild,
    latestVersion,
    minSupportedBuild,
    storeUrl: STORE_URL,
  };
}

module.exports = { appVersionPayload, STORE_URL };
