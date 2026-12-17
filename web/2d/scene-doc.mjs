const ID_RE = /^[a-z][a-z0-9_-]*$/;
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const DOC_KEYS = new Set(["version", "prefabs", "nodes"]);
const PREFAB_KEYS = new Set([
  "prefab",
  "x",
  "y",
  "rotation",
  "scaleX",
  "scaleY",
  "width",
  "height",
  "visible",
  "opacity",
  "tags",
  "components",
  "children",
]);
const NODE_KEYS = new Set(["id", ...PREFAB_KEYS]);
const SCALAR_KEYS = [
  "x",
  "y",
  "rotation",
  "scaleX",
  "scaleY",
  "width",
  "height",
  "visible",
  "opacity",
];

const MAX_DEPTH = 32;
const MAX_PREFAB_CHAIN = 32;
const MAX_PREFABS = 1024;
const MAX_NODES = 4096;
const MAX_TAGS = 256;
const MAX_COMPONENTS = 256;
const MAX_JSON_DEPTH = 32;
const MAX_JSON_VALUES = 50000;

function isPlainObject(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertPlainObject(value, ctx) {
  if (!isPlainObject(value)) {
    throw new Error(`${ctx} must be a plain object`);
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new Error(`${ctx} must not contain symbol keys`);
  }
  const keys = Object.getOwnPropertyNames(value);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (UNSAFE_KEYS.has(key)) {
      throw new Error(`${ctx} contains unsafe key "${key}"`);
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || !desc.enumerable) {
      throw new Error(`${ctx} contains non-enumerable key "${key}"`);
    }
  }
  return keys;
}

function assertId(value, ctx) {
  if (typeof value !== "string" || !ID_RE.test(value)) {
    throw new Error(`${ctx} must match ${ID_RE}`);
  }
}

function assertFiniteNumber(value, ctx) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${ctx} must be a finite number`);
  }
  return value === 0 ? 0 : value;
}

function validateJsonValue(value, ctx, depth, seen, budget) {
  if (depth > MAX_JSON_DEPTH) {
    throw new Error(`${ctx} exceeds max JSON depth (${MAX_JSON_DEPTH})`);
  }
  if (++budget.jsonValues > MAX_JSON_VALUES) {
    throw new Error(`Scene exceeds max JSON value limit (${MAX_JSON_VALUES})`);
  }
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`${ctx} must be a finite number`);
    }
    return value === 0 ? 0 : value;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw new Error(`${ctx} contains a circular reference`);
    }
    seen.add(value);
    const out = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      if (!(i in value)) {
        throw new Error(`${ctx}[${i}] must not be a sparse array hole`);
      }
      out[i] = validateJsonValue(value[i], `${ctx}[${i}]`, depth + 1, seen, budget);
    }
    seen.delete(value);
    return out;
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) {
      throw new Error(`${ctx} contains a circular reference`);
    }
    const keys = assertPlainObject(value, ctx);
    seen.add(value);
    const out = {};
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      out[k] = validateJsonValue(value[k], `${ctx}.${k}`, depth + 1, seen, budget);
    }
    seen.delete(value);
    return out;
  }
  throw new Error(`${ctx} must be a valid JSON value`);
}

function cloneJsonValue(value, depth, budget) {
  if (depth > MAX_JSON_DEPTH) {
    throw new Error(`Component value exceeds max JSON depth (${MAX_JSON_DEPTH})`);
  }
  if (++budget.jsonValues > MAX_JSON_VALUES) {
    throw new Error(`Scene exceeds max JSON value limit (${MAX_JSON_VALUES})`);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      out[i] = cloneJsonValue(value[i], depth + 1, budget);
    }
    return out;
  }
  const out = {};
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    out[k] = cloneJsonValue(value[k], depth + 1, budget);
  }
  return out;
}

function mergeJsonObjects(base, override, depth, budget) {
  if (depth > MAX_JSON_DEPTH) {
    throw new Error(`Component value exceeds max JSON depth (${MAX_JSON_DEPTH})`);
  }
  const out = {};
  const baseKeys = Object.keys(base);
  for (let i = 0; i < baseKeys.length; i++) {
    const k = baseKeys[i];
    out[k] = cloneJsonValue(base[k], depth + 1, budget);
  }
  const ovKeys = Object.keys(override);
  for (let i = 0; i < ovKeys.length; i++) {
    const k = ovKeys[i];
    const ov = override[k];
    if (
      Object.prototype.hasOwnProperty.call(out, k) &&
      isPlainObject(out[k]) &&
      isPlainObject(ov)
    ) {
      out[k] = mergeJsonObjects(out[k], ov, depth + 1, budget);
    } else {
      out[k] = cloneJsonValue(ov, depth + 1, budget);
    }
  }
  return out;
}

function validateNodeOrPrefab(raw, isPrefab, ctx, depth, prefabsMap, budget) {
  if (depth > MAX_DEPTH) {
    throw new Error(`${ctx} exceeds max depth (${MAX_DEPTH})`);
  }
  if (!isPrefab && ++budget.inputNodes > MAX_NODES) {
    throw new Error(`Scene exceeds max node limit (${MAX_NODES})`);
  }
  const keys = assertPlainObject(raw, ctx);
  const allowed = isPrefab ? PREFAB_KEYS : NODE_KEYS;
  for (let i = 0; i < keys.length; i++) {
    if (!allowed.has(keys[i])) {
      throw new Error(`${ctx} has unknown field "${keys[i]}"`);
    }
  }

  let id = null;
  if (!isPrefab) {
    if (!Object.prototype.hasOwnProperty.call(raw, "id")) {
      throw new Error(`${ctx} is missing required field "id"`);
    }
    assertId(raw.id, `${ctx}.id`);
    id = raw.id;
  }

  let prefab = undefined;
  if (Object.prototype.hasOwnProperty.call(raw, "prefab")) {
    assertId(raw.prefab, `${ctx}.prefab`);
    if (UNSAFE_KEYS.has(raw.prefab) || !prefabsMap.has(raw.prefab)) {
      throw new Error(`${ctx}.prefab references missing prefab "${raw.prefab}"`);
    }
    prefab = raw.prefab;
  }

  const props = {};
  if (Object.prototype.hasOwnProperty.call(raw, "x")) {
    props.x = assertFiniteNumber(raw.x, `${ctx}.x`);
  }
  if (Object.prototype.hasOwnProperty.call(raw, "y")) {
    props.y = assertFiniteNumber(raw.y, `${ctx}.y`);
  }
  if (Object.prototype.hasOwnProperty.call(raw, "rotation")) {
    props.rotation = assertFiniteNumber(raw.rotation, `${ctx}.rotation`);
  }
  if (Object.prototype.hasOwnProperty.call(raw, "scaleX")) {
    props.scaleX = assertFiniteNumber(raw.scaleX, `${ctx}.scaleX`);
  }
  if (Object.prototype.hasOwnProperty.call(raw, "scaleY")) {
    props.scaleY = assertFiniteNumber(raw.scaleY, `${ctx}.scaleY`);
  }
  if (Object.prototype.hasOwnProperty.call(raw, "width")) {
    const w = assertFiniteNumber(raw.width, `${ctx}.width`);
    if (w < 0) throw new Error(`${ctx}.width must be >= 0`);
    props.width = w;
  }
  if (Object.prototype.hasOwnProperty.call(raw, "height")) {
    const h = assertFiniteNumber(raw.height, `${ctx}.height`);
    if (h < 0) throw new Error(`${ctx}.height must be >= 0`);
    props.height = h;
  }
  if (Object.prototype.hasOwnProperty.call(raw, "visible")) {
    if (typeof raw.visible !== "boolean") {
      throw new Error(`${ctx}.visible must be a boolean`);
    }
    props.visible = raw.visible;
  }
  if (Object.prototype.hasOwnProperty.call(raw, "opacity")) {
    const o = assertFiniteNumber(raw.opacity, `${ctx}.opacity`);
    if (o < 0 || o > 1) throw new Error(`${ctx}.opacity must be between 0 and 1`);
    props.opacity = o;
  }
  if (Object.prototype.hasOwnProperty.call(raw, "tags")) {
    if (!Array.isArray(raw.tags)) {
      throw new Error(`${ctx}.tags must be an array of strings`);
    }
    if (raw.tags.length > MAX_TAGS) {
      throw new Error(`${ctx}.tags exceeds max length (${MAX_TAGS})`);
    }
    const tags = new Array(raw.tags.length);
    for (let i = 0; i < raw.tags.length; i++) {
      if (!(i in raw.tags) || typeof raw.tags[i] !== "string") {
        throw new Error(`${ctx}.tags[${i}] must be a string`);
      }
      tags[i] = raw.tags[i];
    }
    props.tags = tags;
  }

  const components = {};
  if (Object.prototype.hasOwnProperty.call(raw, "components")) {
    const compNames = assertPlainObject(raw.components, `${ctx}.components`);
    if (compNames.length > MAX_COMPONENTS) {
      throw new Error(`${ctx}.components exceeds max count (${MAX_COMPONENTS})`);
    }
    const seen = new Set();
    for (let i = 0; i < compNames.length; i++) {
      const name = compNames[i];
      if (name.length === 0) {
        throw new Error(`${ctx}.components contains empty component name`);
      }
      const compVal = raw.components[name];
      if (!isPlainObject(compVal)) {
        throw new Error(`${ctx}.components.${name} must be a JSON object`);
      }
      components[name] = validateJsonValue(
        compVal,
        `${ctx}.components.${name}`,
        0,
        seen,
        budget
      );
    }
  }

  const children = [];
  if (Object.prototype.hasOwnProperty.call(raw, "children")) {
    if (!Array.isArray(raw.children)) {
      throw new Error(`${ctx}.children must be an array`);
    }
    const siblingIds = new Set();
    for (let i = 0; i < raw.children.length; i++) {
      if (!(i in raw.children)) {
        throw new Error(`${ctx}.children[${i}] must not be a sparse array hole`);
      }
      const child = validateNodeOrPrefab(
        raw.children[i],
        false,
        `${ctx}.children[${i}]`,
        depth + 1,
        prefabsMap,
        budget
      );
      if (siblingIds.has(child.id)) {
        throw new Error(`${ctx}.children contains duplicate sibling id "${child.id}"`);
      }
      siblingIds.add(child.id);
      children.push(child);
    }
  }

  return { id, prefab, props, components, children };
}

function mergeSpecs(base, override, depth, budget) {
  const props = {};
  for (let i = 0; i < SCALAR_KEYS.length; i++) {
    const k = SCALAR_KEYS[i];
    if (Object.prototype.hasOwnProperty.call(override.props, k)) {
      props[k] = override.props[k];
    } else if (Object.prototype.hasOwnProperty.call(base.props, k)) {
      props[k] = base.props[k];
    }
  }
  if (Object.prototype.hasOwnProperty.call(override.props, "tags")) {
    props.tags = override.props.tags.slice();
  } else if (Object.prototype.hasOwnProperty.call(base.props, "tags")) {
    props.tags = base.props.tags.slice();
  }

  const components = {};
  const baseCompKeys = Object.keys(base.components);
  for (let i = 0; i < baseCompKeys.length; i++) {
    const name = baseCompKeys[i];
    components[name] = cloneJsonValue(base.components[name], 0, budget);
  }
  const ovCompKeys = Object.keys(override.components);
  for (let i = 0; i < ovCompKeys.length; i++) {
    const name = ovCompKeys[i];
    if (Object.prototype.hasOwnProperty.call(components, name)) {
      components[name] = mergeJsonObjects(
        components[name],
        override.components[name],
        0,
        budget
      );
    } else {
      components[name] = cloneJsonValue(override.components[name], 0, budget);
    }
  }

  const children = [];
  const indexById = new Map();
  for (let i = 0; i < base.children.length; i++) {
    const entry = base.children[i];
    indexById.set(entry.id, children.length);
    children.push(entry);
  }
  for (let i = 0; i < override.children.length; i++) {
    const entry = override.children[i];
    if (indexById.has(entry.id)) {
      const idx = indexById.get(entry.id);
      children[idx] = {
        id: entry.id,
        spec: mergeSpecs(children[idx].spec, entry.spec, depth + 1, budget),
      };
    } else {
      indexById.set(entry.id, children.length);
      children.push(entry);
    }
  }

  let maxChildDepth = 0;
  let expandedSize = 1;
  for (let i = 0; i < children.length; i++) {
    const c = children[i].spec;
    const d = 1 + c.maxChildDepth;
    if (d > maxChildDepth) maxChildDepth = d;
    expandedSize += c.expandedSize;
    if (expandedSize > MAX_NODES) {
      throw new Error(`Expanded scene exceeds max node limit (${MAX_NODES})`);
    }
  }
  if (depth + maxChildDepth > MAX_DEPTH) {
    throw new Error(`Expanded scene exceeds max depth (${MAX_DEPTH})`);
  }

  return { props, components, children, maxChildDepth, expandedSize, chainDepth: 0 };
}

function resolveParsed(parsed, parsedPrefabs, resolvedPrefabs, visiting, treeDepth, budget) {
  if (treeDepth > MAX_DEPTH) {
    throw new Error(`Expanded scene exceeds max depth (${MAX_DEPTH})`);
  }

  const ownChildren = [];
  let maxChildDepth = 0;
  let expandedSize = 1;
  for (let i = 0; i < parsed.children.length; i++) {
    const childParsed = parsed.children[i];
    const childSpec = resolveParsed(
      childParsed,
      parsedPrefabs,
      resolvedPrefabs,
      visiting,
      treeDepth + 1,
      budget
    );
    const d = 1 + childSpec.maxChildDepth;
    if (d > maxChildDepth) maxChildDepth = d;
    expandedSize += childSpec.expandedSize;
    if (expandedSize > MAX_NODES) {
      throw new Error(`Expanded scene exceeds max node limit (${MAX_NODES})`);
    }
    ownChildren.push({ id: childParsed.id, spec: childSpec });
  }
  if (treeDepth + maxChildDepth > MAX_DEPTH) {
    throw new Error(`Expanded scene exceeds max depth (${MAX_DEPTH})`);
  }

  const ownSpec = {
    props: parsed.props,
    components: parsed.components,
    children: ownChildren,
    maxChildDepth,
    expandedSize,
    chainDepth: 0,
  };

  if (parsed.prefab === undefined) {
    return ownSpec;
  }

  const baseSpec = resolvePrefab(
    parsed.prefab,
    parsedPrefabs,
    resolvedPrefabs,
    visiting,
    budget
  );
  const chainDepth = 1 + baseSpec.chainDepth;
  if (chainDepth > MAX_PREFAB_CHAIN) {
    throw new Error(`Prefab inheritance chain exceeds max depth (${MAX_PREFAB_CHAIN})`);
  }
  if (treeDepth + baseSpec.maxChildDepth > MAX_DEPTH) {
    throw new Error(`Expanded scene exceeds max depth (${MAX_DEPTH})`);
  }

  const merged = mergeSpecs(baseSpec, ownSpec, treeDepth, budget);
  merged.chainDepth = chainDepth;
  return merged;
}

function resolvePrefab(name, parsedPrefabs, resolvedPrefabs, visiting, budget) {
  if (resolvedPrefabs.has(name)) {
    return resolvedPrefabs.get(name);
  }
  if (visiting.has(name)) {
    throw new Error(`Circular prefab reference involving "${name}"`);
  }
  visiting.add(name);
  const resolved = resolveParsed(
    parsedPrefabs.get(name),
    parsedPrefabs,
    resolvedPrefabs,
    visiting,
    0,
    budget
  );
  visiting.delete(name);
  resolvedPrefabs.set(name, resolved);
  return resolved;
}

function emitNode(id, spec, parentPath, depth, out, budget) {
  if (depth > MAX_DEPTH) {
    throw new Error(`Expanded scene exceeds max depth (${MAX_DEPTH})`);
  }
  if (out.length >= MAX_NODES) {
    throw new Error(`Expanded scene exceeds max node limit (${MAX_NODES})`);
  }
  const path = parentPath === null ? id : `${parentPath}/${id}`;
  const p = spec.props;
  const components = {};
  const compKeys = Object.keys(spec.components);
  for (let i = 0; i < compKeys.length; i++) {
    const name = compKeys[i];
    components[name] = cloneJsonValue(spec.components[name], 0, budget);
  }

  out.push({
    path,
    parent: parentPath,
    id,
    x: Object.prototype.hasOwnProperty.call(p, "x") ? p.x : 0,
    y: Object.prototype.hasOwnProperty.call(p, "y") ? p.y : 0,
    rotation: Object.prototype.hasOwnProperty.call(p, "rotation") ? p.rotation : 0,
    scaleX: Object.prototype.hasOwnProperty.call(p, "scaleX") ? p.scaleX : 1,
    scaleY: Object.prototype.hasOwnProperty.call(p, "scaleY") ? p.scaleY : 1,
    width: Object.prototype.hasOwnProperty.call(p, "width") ? p.width : 0,
    height: Object.prototype.hasOwnProperty.call(p, "height") ? p.height : 0,
    visible: Object.prototype.hasOwnProperty.call(p, "visible") ? p.visible : true,
    opacity: Object.prototype.hasOwnProperty.call(p, "opacity") ? p.opacity : 1,
    tags: Object.prototype.hasOwnProperty.call(p, "tags") ? p.tags.slice() : [],
    components,
  });

  for (let i = 0; i < spec.children.length; i++) {
    const child = spec.children[i];
    emitNode(child.id, child.spec, path, depth + 1, out, budget);
  }
}

export function expandScene(doc) {
  const docKeys = assertPlainObject(doc, "scene");
  for (let i = 0; i < docKeys.length; i++) {
    if (!DOC_KEYS.has(docKeys[i])) {
      throw new Error(`scene has unknown field "${docKeys[i]}"`);
    }
  }
  if (doc.version !== 1) {
    throw new Error("scene.version must be 1");
  }
  if (!Array.isArray(doc.nodes)) {
    throw new Error("scene.nodes must be an array");
  }

  const rawPrefabs = Object.prototype.hasOwnProperty.call(doc, "prefabs")
    ? doc.prefabs
    : {};
  const prefabNames = assertPlainObject(rawPrefabs, "scene.prefabs");
  if (prefabNames.length > MAX_PREFABS) {
    throw new Error(`scene.prefabs exceeds max count (${MAX_PREFABS})`);
  }

  const prefabsMap = new Map();
  for (let i = 0; i < prefabNames.length; i++) {
    const name = prefabNames[i];
    assertId(name, `scene.prefabs["${name}"]`);
    prefabsMap.set(name, rawPrefabs[name]);
  }

  const budget = { inputNodes: 0, jsonValues: 0 };

  const parsedPrefabs = new Map();
  for (const [name, raw] of prefabsMap) {
    parsedPrefabs.set(
      name,
      validateNodeOrPrefab(raw, true, `scene.prefabs.${name}`, 0, prefabsMap, budget)
    );
  }

  const parsedNodes = [];
  const rootIds = new Set();
  for (let i = 0; i < doc.nodes.length; i++) {
    if (!(i in doc.nodes)) {
      throw new Error(`scene.nodes[${i}] must not be a sparse array hole`);
    }
    const node = validateNodeOrPrefab(
      doc.nodes[i],
      false,
      `scene.nodes[${i}]`,
      0,
      prefabsMap,
      budget
    );
    if (rootIds.has(node.id)) {
      throw new Error(`scene.nodes contains duplicate sibling id "${node.id}"`);
    }
    rootIds.add(node.id);
    parsedNodes.push(node);
  }

  const resolvedPrefabs = new Map();
  const visiting = new Set();
  for (const name of parsedPrefabs.keys()) {
    resolvePrefab(name, parsedPrefabs, resolvedPrefabs, visiting, budget);
  }

  const out = [];
  for (let i = 0; i < parsedNodes.length; i++) {
    const node = parsedNodes[i];
    const spec = resolveParsed(node, parsedPrefabs, resolvedPrefabs, visiting, 0, budget);
    emitNode(node.id, spec, null, 0, out, budget);
  }

  return out;
}
