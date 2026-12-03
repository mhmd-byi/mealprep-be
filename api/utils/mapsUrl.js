const MAPS_URL_MAX = 500;
const INVALID_MESSAGE = 'Please paste a Google Maps or Apple Maps link to your location.';

const GOOGLE_HOST = /^(www\.)?google\.[a-z]{2,3}(\.[a-z]{2})?$/;
const GOOGLE_MAPS_HOST = /^maps\.google\.[a-z]{2,3}(\.[a-z]{2})?$/;
const BARE_LINK = /^[\w-]+(\.[\w-]+)+\/\S*$/i;

const isMapsLink = (url) => {
  const host = url.hostname.toLowerCase();
  const path = url.pathname.toLowerCase();
  if (host === 'maps.app.goo.gl') return path.length > 1;
  if (host === 'goo.gl') return path.startsWith('/maps');
  if (GOOGLE_MAPS_HOST.test(host)) return true;
  if (GOOGLE_HOST.test(host)) return path.startsWith('/maps');
  return host === 'maps.apple.com' || host === 'maps.apple';
};

const extractLink = (text) => {
  const found = text.match(/https?:\/\/\S+/i);
  if (found) return found[0];
  return BARE_LINK.test(text) ? `https://${text}` : text;
};

const cleanMapsUrl = (value) => {
  if (value == null) return { value: '' };
  if (typeof value !== 'string') return { error: INVALID_MESSAGE };
  const trimmed = value.trim();
  if (!trimmed) return { value: '' };

  let url;
  try {
    url = new URL(extractLink(trimmed));
  } catch {
    return { error: INVALID_MESSAGE };
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !isMapsLink(url)) {
    return { error: INVALID_MESSAGE };
  }
  url.protocol = 'https:';
  const normalized = url.toString();
  if (normalized.length > MAPS_URL_MAX) {
    return { error: 'That link is too long. Please use the Share link from Google Maps or Apple Maps.' };
  }
  return { value: normalized };
};

module.exports = { cleanMapsUrl };
