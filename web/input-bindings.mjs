// Physical controls are scoped to one player instance. Game logic sees only logical actions.
const defaults = {
  left: {keyboard: ['ArrowLeft', 'KeyA'], gamepad: ['Axis0-']},
  right: {keyboard: ['ArrowRight', 'KeyD'], gamepad: ['Axis0+']},
  up: {keyboard: ['ArrowUp', 'KeyW'], gamepad: ['Axis1-']},
  down: {keyboard: ['ArrowDown', 'KeyS'], gamepad: ['Axis1+']},
  interact: {keyboard: ['Space', 'KeyE'], gamepad: ['Button0']},
  restart: {keyboard: ['KeyR'], gamepad: []},
};
export const inputActions = Object.freeze(Object.keys(defaults));
const devices = ['keyboard', 'gamepad'];
export const availableControls = {
  keyboard: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(letter => 'Key' + letter)
    .concat([...'0123456789'].map(n => 'Digit' + n), ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space','Enter','ShiftLeft','ShiftRight']),
  gamepad: Array.from({length: 32}, (_, i) => 'Button' + i)
    .concat(Array.from({length: 8}, (_, i) => ['Axis' + i + '-', 'Axis' + i + '+']).flat()),
};

function checked(map) {
  const next = {};
  const used = {keyboard: new Set(), gamepad: new Set()};
  for (const name of inputActions) {
    next[name] = {};
    for (const device of devices) {
      const values = map?.[name]?.[device];
      if (!Array.isArray(values)) throw Error('Missing ' + name + ' ' + device + ' controls');
      for (const value of values) {
        if (!availableControls[device].includes(value)) throw Error('Unknown ' + device + ' control');
        if (used[device].has(value)) throw Error(value + ' is already assigned');
        used[device].add(value);
      }
      next[name][device] = values.slice();
    }
  }
  return next;
}

export function createPlayerInput(saveKey, storage) {
  const key = 'engine-sdk.input.v1.' + saveKey;
  let bindings = structuredClone(defaults);
  try {
    const saved = storage().getItem(key);
    if (saved) bindings = checked(JSON.parse(saved));
  } catch {}
  const keys = new Set(), direct = new Set(), pressed = new Set(), padHeld = new Set();
  const pulse = name => name === 'interact' || name === 'restart';
  function clear() {
    keys.clear(); direct.clear(); pressed.clear(); padHeld.clear();
  }
  function install(map) {
    const next = checked(map);
    storage().setItem(key, JSON.stringify(next));
    bindings = next;
    clear();
  }
  function padValue(control, pad) {
    if (control.startsWith('Button')) return Number(!!pad?.buttons[Number(control.slice(6))]?.pressed);
    const axis = (pad?.axes[Number(control.slice(4,-1))] || 0) * (control.endsWith('-') ? -1 : 1);
    return axis > 0.15 ? axis : 0;
  }
  return {
    getBindings: () => structuredClone(bindings),
    setBinding(name, device, values) {
      if (!inputActions.includes(name) || !devices.includes(device)) throw Error('Unknown action or device');
      const next = structuredClone(bindings);
      next[name][device] = values;
      install(next);
    },
    resetBindings: () => install(defaults),
    clear,
    key(code, down) {
      const name = inputActions.find(name => bindings[name].keyboard.includes(code));
      if (!name) return false;
      if (down) {
        if (!keys.has(code) && pulse(name)) pressed.add(name);
        keys.add(code);
      } else keys.delete(code);
      return true;
    },
    action(name, down) {
      if (down) {
        if (!direct.has(name) && pulse(name)) pressed.add(name);
        direct.add(name);
      } else direct.delete(name);
    },
    sample(pad) {
      let x = 0, z = 0;
      for (const name of inputActions) {
        const mapping = bindings[name];
        let analog = 0;
        for (const control of mapping.gamepad) analog = Math.max(analog, padValue(control, pad));
        if (pulse(name)) {
          if (analog > 0.5) {
            if (!padHeld.has(name)) pressed.add(name);
            padHeld.add(name);
          } else padHeld.delete(name);
        } else {
          const amount = direct.has(name) || mapping.keyboard.some(code => keys.has(code)) ? 1 : analog;
          if (name === 'left') x -= amount;
          if (name === 'right') x += amount;
          if (name === 'up') z -= amount;
          if (name === 'down') z += amount;
        }
      }
      const result = {x, z, interact: pressed.has('interact'), restart: pressed.has('restart')};
      pressed.clear();
      return result;
    },
  };
}

export function mountBindingEditor(parent, input) {
  const doc = parent.ownerDocument;
  const status = doc.createElement('small');
  status.setAttribute('role', 'status');
  const refresh = () => {
    const map = input.getBindings();
    parent.replaceChildren();
    for (const name of inputActions) {
      const row = doc.createElement('div');
      row.append(name);
      for (const device of devices) {
        const select = doc.createElement('select');
        select.setAttribute('aria-label', name + ' ' + device);
        const options = [[], ...availableControls[device].map(value => [value])];
        if (map[name][device].length > 1) options.unshift(map[name][device]);
        for (const values of options) {
          const option = doc.createElement('option');
          option.value = values.join(',');
          option.textContent = values.join(' / ') || 'Unbound';
          option.selected = option.value === map[name][device].join(',');
          select.append(option);
        }
        select.onchange = () => {
          try {
            input.setBinding(name, device, select.value ? select.value.split(',') : []);
            status.textContent = 'Controls saved';
          } catch (err) {
            select.value = map[name][device].join(',');
            status.textContent = err.message;
            return;
          }
          refresh();
          parent.querySelector('[aria-label="' + name + ' ' + device + '"]').focus();
        };
        row.append(select);
      }
      parent.append(row);
    }
    const reset = doc.createElement('button');
    reset.textContent = 'Restore default controls';
    reset.onclick = () => {
      try {input.resetBindings(); status.textContent = 'Default controls restored'; refresh(); parent.querySelector('button').focus();}
      catch (err) {status.textContent = err.message;}
    };
    parent.append(reset, status);
  };
  refresh();
}
