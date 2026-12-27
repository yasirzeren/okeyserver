'use strict';

const DEFAULT_LATEST_BUILD = 10;
const DEFAULT_LATEST_VERSION = '1.0.7';
const DEFAULT_MIN_SUPPORTED_BUILD = 10;
const STORE_URL = 'https://play.google.com/store/apps/details?id=com.bunny101.game';
const DEFAULT_IOS_STORE_URL = 'https://apps.apple.com/app/id6846702958';

function parseBuild(value, fallback) {
  const num = Number(value);
  return Number.isInteger(num) && num >= 1 ? num : fallback;
}

function sanitizeIosStoreUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('play.google.com')) return '';
  if (
    trimmed.startsWith('https://apps.apple.com/') ||
    trimmed.startsWith('itms-apps://')
  ) {
    return trimmed;
  }
  return '';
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

  const payload = {
    ok: true,
    latestBuild,
    latestVersion,
    minSupportedBuild,
    storeUrl: STORE_URL,
  };

  const rawIosEnv = typeof env.BUNNY_IOS_STORE_URL === 'string'
    ? env.BUNNY_IOS_STORE_URL.trim()
    : '';
  const iosStoreUrl = rawIosEnv === 'disabled'
    ? ''
    : rawIosEnv
      ? sanitizeIosStoreUrl(rawIosEnv)
      : DEFAULT_IOS_STORE_URL;
  if (iosStoreUrl) {
    const iosLatestBuild = parseBuild(env.BUNNY_IOS_LATEST_BUILD, latestBuild);
    const iosMinSupportedBuild = Math.min(
      iosLatestBuild,
      parseBuild(env.BUNNY_IOS_MIN_SUPPORTED_BUILD, DEFAULT_MIN_SUPPORTED_BUILD),
    );
    const rawIosVersion = typeof env.BUNNY_IOS_LATEST_VERSION === 'string'
      ? env.BUNNY_IOS_LATEST_VERSION.trim()
      : '';
    payload.iosLatestBuild = iosLatestBuild;
    payload.iosLatestVersion = rawIosVersion || latestVersion;
    payload.iosMinSupportedBuild = iosMinSupportedBuild;
    payload.iosStoreUrl = iosStoreUrl;
  }

  return payload;
}

module.exports = { appVersionPayload, STORE_URL };
