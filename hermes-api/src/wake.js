// Wake word matching for "Hermes". Ported from the nooma-agent page
// (app.js) so behavior stays identical, plus a "Hermes, stop" matcher.

const WAKE_VARIANTS = new Set([
  'hermes', "hermes'", "hermes's",
  'hermès', 'hermes,',
  'hermies', 'hermys',
  'herme', 'hermey',
]);

const PHONETIC_BLACKLIST = new Set([
  'harness', 'harnessed', 'harnesses', 'harnessing',
  'hermit', 'hermits', 'hermitage',
  'hers', 'her', 'here', "here's",
  'harm', 'harms', 'harmed', 'harming',
  'arms', 'arm', 'armed', 'arming',
]);

function looksPhoneticallyLikeHermes(word) {
  if (PHONETIC_BLACKLIST.has(word)) return false;
  if (word.length < 5 || word.length > 8) return false;
  if (!word.startsWith('her')) return false;
  if (!word.slice(3).includes('m')) return false;
  return true;
}

function words(text) {
  return text
    .toLowerCase()
    .replace(/[^\w'\sè]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function isWakeWord(word) {
  return WAKE_VARIANTS.has(word) || looksPhoneticallyLikeHermes(word);
}

export function isAddressedToHermes(text) {
  if (!text || text.length < 2) return false;
  return words(text).some(isWakeWord);
}

const STOP_PHRASES = [
  'stop', 'stop talking', 'stop please', 'please stop', "that's enough",
  'thats enough', 'never mind', 'nevermind', 'hold on', 'be quiet', 'quiet',
];

// True for "Hermes, stop" style commands: the words after the wake word are
// only a stop phrase.
export function isStopCommand(text) {
  const list = words(text);
  const i = list.findIndex(isWakeWord);
  if (i === -1) return false;
  const rest = list.slice(i + 1).join(' ');
  return STOP_PHRASES.includes(rest);
}
