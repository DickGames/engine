import {
  assetLinkTransaction,
  normalizeRel,
  relativeFromDoc,
  resolveFromDoc,
} from "./asset-link-transaction.mjs";
import { readProject } from "./project2d.mjs";

const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const MEDIA_EXT = /\.(png|jpe?g|webp|ogg|wav)$/i;
const PATH_KEYS = new Set(["src", "path", "texture", "sound", "image"]);

function requireMedia(name, label) {
  const path = normalizeRel(name);
  if (!MEDIA_EXT.test(path) || path.includes("\\") || /[:?#%]/.test(path))
    throw Error("Expected a project texture/sound path for " + label);
  return path;
}

function matchesRef(owner, value, source) {
  if (typeof value !== "string" || !MEDIA_EXT.test(value)) return false;
  if (normalizeRel(value) === source) return true;
  return resolveFromDoc(owner, value) === source;
}

function rewriteRef(owner, value, source, target) {
  if (normalizeRel(value) === source) return target;
  if (resolveFromDoc(owner, value) === source)
    return relativeFromDoc(owner, target);
  return value;
}

function isAtlasDoc(doc) {
  return object(doc) && Array.isArray(doc.frames);
}

function projectReferences(doc, source) {
  const hits = [];
  if (!object(doc?.assets)) return hits;
  for (const [id, path] of Object.entries(doc.assets)) {
    if (typeof path === "string" && normalizeRel(path) === source) hits.push(id);
  }
  return hits;
}

function rewriteProject(doc, source, target) {
  let changed = false;
  if (!object(doc?.assets)) return changed;
  for (const [id, path] of Object.entries(doc.assets)) {
    if (typeof path !== "string" || normalizeRel(path) !== source) continue;
    doc.assets[id] = target;
    changed = true;
  }
  return changed;
}

function visitPathFields(node, visit) {
  if (Array.isArray(node)) {
    for (const item of node) visitPathFields(item, visit);
    return;
  }
  if (!object(node)) return;
  for (const [key, value] of Object.entries(node)) {
    if (PATH_KEYS.has(key) && typeof value === "string") visit(node, key, value);
    else visitPathFields(value, visit);
  }
}

function sceneReferences(doc, owner, source) {
  const hits = [];
  visitPathFields(doc, (_node, _key, value) => {
    if (matchesRef(owner, value, source)) hits.push("path");
  });
  return hits;
}

function rewriteScene(doc, owner, source, target) {
  let changed = false;
  visitPathFields(doc, (holder, key, value) => {
    if (!matchesRef(owner, value, source)) return;
    holder[key] = rewriteRef(owner, value, source, target);
    changed = true;
  });
  return changed;
}

function atlasReferences(doc, source) {
  const hits = [];
  if (!isAtlasDoc(doc)) return hits;
  for (const frame of doc.frames) {
    if (object(frame) && typeof frame.path === "string" && normalizeRel(frame.path) === source)
      hits.push("frame");
  }
  if (Array.isArray(doc.pages)) {
    for (const page of doc.pages) {
      if (object(page) && typeof page.path === "string" && normalizeRel(page.path) === source)
        hits.push("page");
    }
  }
  return hits;
}

function rewriteAtlas(doc, source, target) {
  let changed = false;
  if (!isAtlasDoc(doc)) return changed;
  for (const frame of doc.frames) {
    if (!object(frame) || typeof frame.path !== "string") continue;
    if (normalizeRel(frame.path) !== source) continue;
    frame.path = target;
    changed = true;
  }
  if (Array.isArray(doc.pages)) {
    for (const page of doc.pages) {
      if (!object(page) || typeof page.path !== "string") continue;
      if (normalizeRel(page.path) !== source) continue;
      page.path = target;
      changed = true;
    }
  }
  return changed;
}

function listLinkDocumentsFromProject(project) {
  const paths = new Set(["project.2d.json"]);
  for (const rel of Object.values(project.scenes)) {
    if (typeof rel === "string" && rel) paths.add(normalizeRel(rel));
  }
  for (const rel of Object.values(project.assets)) {
    if (typeof rel === "string" && rel.endsWith(".json"))
      paths.add(normalizeRel(rel));
  }
  return [...paths].sort();
}

function referencesFor(path, doc, source) {
  if (path === "project.2d.json") return projectReferences(doc, source);
  if (path.endsWith(".json") && isAtlasDoc(doc)) return atlasReferences(doc, source);
  return object(doc) ? sceneReferences(doc, path, source) : [];
}

function rewriteDoc(path, doc, source, target) {
  if (path === "project.2d.json") return rewriteProject(doc, source, target);
  if (path.endsWith(".json") && isAtlasDoc(doc))
    return rewriteAtlas(doc, source, target);
  return rewriteScene(doc, path, source, target);
}

const mediaLinkDomain = {
  requirePath: requireMedia,
  missingMessage: (sourcePath) => "Missing texture/sound: " + sourcePath,
  async listDocuments(root) {
    const project = await readProject(root);
    return listLinkDocumentsFromProject(project);
  },
  referencesInDocument(path, doc, sourcePath) {
    return referencesFor(path, doc, sourcePath);
  },
  rewriteDocument(path, doc, sourcePath, targetPath) {
    return rewriteDoc(path, doc, sourcePath, targetPath);
  },
};

/**
 * Inspect or relocate a project texture/sound and documents that reference it.
 *
 * asset2dLinks(root, { op: "inspect"|"move", source, to?, expectedRevision?, dryRun? })
 *
 * Uses project.2d.json inventory (scenes + JSON assets). Updates project.assets
 * paths, scene media path fields (src/path/texture/sound/image), and atlas
 * frames/pages.path. Preserves unrelated strings. Supports revision CAS, dry-run,
 * bounds/symlink checks via projectPath, and commitFiles rollback.
 */
export async function asset2dLinks(root, args = {}) {
  return assetLinkTransaction(root, args, mediaLinkDomain);
}