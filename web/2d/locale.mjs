// Tiny message catalog: exact locale → language base → fallback.
// Strings or plural maps; {name} substitution is plain text only.

function requireCatalog(catalog) {
  if (catalog == null || typeof catalog !== 'object' || Array.isArray(catalog))
    throw new TypeError('Expected catalog object')
  return catalog
}

function requireLocaleTag(value, label) {
  if (typeof value !== 'string' || !value) throw new TypeError('Expected ' + label + ' string')
  return value
}

function baseOf(locale) {
  const i = locale.indexOf('-')
  return i === -1 ? locale : locale.slice(0, i)
}

function own(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function substitute(template, params) {
  return String(template).replace(/\{([_$a-zA-Z][_$a-zA-Z0-9]*)\}/g, (match, name) => {
    if (!own(params, name)) return match
    const v = params[name]
    return v == null ? '' : String(v)
  })
}

function resolveEntry(catalog, locale, fallback, key) {
  const tags = [locale]
  const base = baseOf(locale)
  if (base !== locale) tags.push(base)
  if (fallback !== locale && fallback !== base) tags.push(fallback)
  for (const tag of tags) {
    const bag = catalog[tag]
    if (bag != null && typeof bag === 'object' && own(bag, key)) return {entry: bag[key], tag}
  }
  return null
}

export function createLocale(catalog, initial, fallback) {
  const messages = requireCatalog(catalog)
  let current = requireLocaleTag(initial, 'initial')
  const fb = requireLocaleTag(fallback, 'fallback')
  if (messages[fb] == null || typeof messages[fb] !== 'object')
    throw new TypeError('Expected fallback locale in catalog')

  const rules = new Map()

  function pluralRules(tag) {
    let r = rules.get(tag)
    if (!r) {
      r = new Intl.PluralRules(tag)
      rules.set(tag, r)
    }
    return r
  }

  function pickTemplate(entry, tag, params) {
    if (typeof entry === 'string') return entry
    if (entry == null || typeof entry !== 'object') return null
    const count = params.count
    const form = Number.isFinite(count) ? pluralRules(tag).select(count) : 'other'
    if (own(entry, form)) return entry[form]
    if (own(entry, 'other')) return entry.other
    return null
  }

  return {
    get locale() {
      return current
    },

    set(locale) {
      current = requireLocaleTag(locale, 'locale')
      return this
    },

    t(key, params = {}) {
      if (typeof key !== 'string' || !key) throw new TypeError('Expected key string')
      const p = params == null || typeof params !== 'object' ? {} : params
      const hit = resolveEntry(messages, current, fb, key)
      if (!hit) return key
      const template = pickTemplate(hit.entry, hit.tag, p)
      if (template == null) return key
      return substitute(template, p)
    },

    /** Keys present in fallback but not covered by exact locale or its language base. */
    missing(locale) {
      const tag = requireLocaleTag(locale, 'locale')
      const exact = messages[tag]
      const baseTag = baseOf(tag)
      const base = baseTag === tag ? null : messages[baseTag]
      const ref = messages[fb]
      const out = []
      for (const key of Object.keys(ref)) {
        if (exact != null && typeof exact === 'object' && own(exact, key)) continue
        if (base != null && typeof base === 'object' && own(base, key)) continue
        if (tag === fb || baseTag === fb) continue
        out.push(key)
      }
      return out
    },
  }
}
