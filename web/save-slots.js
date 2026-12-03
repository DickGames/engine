// One record per key: Web Storage atomically replaces an entry, even across tabs.
// A quota error leaves the previous record intact.
export function openSaveSlots(game, storage) {
  const prefix = 'engine-sdk.slots.v1:' + encodeURIComponent(game) + ':';
  const valid = slot => typeof slot === 'string' && /^[a-z0-9_-]{1,64}$/.test(slot);
  const key = slot => {
    if (!valid(slot)) throw Error('Use 1–64 lowercase letters, digits, dashes or underscores for a slot');
    return prefix + slot;
  };
  return {
    write(slot, text) { storage().setItem(key(slot), text); },
    read(slot) {
      const text = storage().getItem(key(slot));
      if (text === null) throw Error('No save in slot ' + slot);
      return text;
    },
    remove(slot) { storage().removeItem(key(slot)); },
    list() {
      const db = storage(), slots = [];
      for (let i = 0; i < db.length; i++) {
        const k = db.key(i);
        if (k?.startsWith(prefix) && valid(k.slice(prefix.length))) slots.push(k.slice(prefix.length));
      }
      return slots.sort();
    }
  };
}

function validateScene(path) {
  if (typeof path !== 'string' || /[\\:?#\u0000-\u001f\u007f]/.test(path)
      || path.split('/').some(s => !s || s === '.' || s === '..'))
    throw Error('Save scene must be a project-relative path');
  return path;
}

export function relativeScene(url, root) {
  if(url.origin !== root.origin || !url.pathname.startsWith(root.pathname) || url.search || url.hash)
    throw Error('Can only save a scene inside the game project');
  return validateScene(url.pathname.slice(root.pathname.length).split('/').map(part => {
    const name = decodeURIComponent(part);
    if(name.includes('/')) throw Error('Encoded slash in scene name');
    return name;
  }).join('/'));
}

export function sceneFromSave(text, game, root) {
  const d = JSON.parse(text);
  if (d?.format !== 1 || d.game !== game) throw Error('Unknown save format or game');
  const path = validateScene(d.scene).split('/').map(encodeURIComponent).join('/');
  return new URL(path, root);
}
