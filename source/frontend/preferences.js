import { cache } from './cache.js';
import { request, requestJson } from './session.js';

const systemDark = matchMedia('(prefers-color-scheme: dark)');

export function applyTheme(theme) {
  document.documentElement.dataset.theme = theme === 'system' ? (systemDark.matches ? 'dark' : 'light') : theme;
}

export async function loadPreferences() {
  const { profile, appearance, avatar, voice } = await requestJson('settings?include=voice', undefined, AbortSignal.timeout(15000));
  if (voice) cache.put(['voice'], voice);
  const saved = structuredClone({ profile, appearance });
  const writes = new Map();
  applyTheme(appearance.theme);
  systemDark.addEventListener('change', () => applyTheme(appearance.theme));

  function update(section, key, value) {
    const target = section === 'profile' ? profile : appearance;
    target[key] = value;
    const previous = writes.get(key) ?? Promise.resolve();
    const task = previous.then(async () => {
      try {
        await request('settings', { [section]: { [key]: value } }, AbortSignal.timeout(15000));
        saved[section][key] = value;
        return true;
      } catch {
        if (writes.get(key) !== task) return false;
        target[key] = saved[section][key];
        return false;
      } finally {
        if (writes.get(key) === task) writes.delete(key);
      }
    });
    writes.set(key, task);
    return task;
  }

  function applyAvatar(version) {
    profile.avatar = version && `../api/avatar?v=${version}`;
    // Start the image request before the layout and app modules load.
    if (profile.avatar) new Image().src = profile.avatar;
  }

  async function setAvatar(value) {
    const result = await requestJson('avatar', { avatar: value }, AbortSignal.timeout(30000));
    applyAvatar(result.avatar);
  }
  applyAvatar(avatar);
  return { profile, appearance, update, setAvatar };
}

export async function encodeAvatar(file) {
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await image.decode();
    const size = Math.min(image.naturalWidth, image.naturalHeight);
    if (!size) return null;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = Math.min(size, 512);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, (image.naturalWidth - size) / 2, (image.naturalHeight - size) / 2,
      size, size, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/webp', 0.9);
    const prefix = 'data:image/webp;base64,';
    return url.startsWith(prefix) ? url.slice(prefix.length) : null;
  } finally { URL.revokeObjectURL(image.src); }
}
