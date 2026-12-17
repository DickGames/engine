// Optional GPU elapsed-time queries via EXT_disjoint_timer_query_webgl2.
// Never blocks; pending work is bounded and discarded when the GPU is disjoint.

const EXT = 'EXT_disjoint_timer_query_webgl2'
const MAX_PENDING = 8

function noopTimer() {
  return {
    supported: false,
    begin() {},
    end() {},
    poll() {
      return []
    },
    dispose() {},
  }
}

export function createGpuTimer(gl) {
  if (gl == null || typeof gl.getExtension !== 'function') return noopTimer()
  const ext = gl.getExtension(EXT)
  if (!ext) return noopTimer()

  const pending = []
  let active = null
  let disposed = false

  function deleteQuery(query) {
    try {
      gl.deleteQuery(query)
    } catch {
      /* ignore */
    }
  }

  function discardPending() {
    for (const item of pending) deleteQuery(item.query)
    pending.length = 0
  }

  function discardActive() {
    if (!active) return
    try {
      gl.endQuery(ext.TIME_ELAPSED_EXT)
    } catch {
      /* ignore */
    }
    deleteQuery(active.query)
    active = null
  }

  function lostOrDisjoint() {
    if (typeof gl.isContextLost === 'function' && gl.isContextLost()) return true
    return !!gl.getParameter(ext.GPU_DISJOINT_EXT)
  }

  return {
    supported: true,

    begin(label) {
      if (disposed) return
      if (typeof label !== 'string' || !label) return
      if (active || pending.length >= MAX_PENDING) return
      if (lostOrDisjoint()) {
        discardPending()
        return
      }
      if (gl.getQuery(ext.TIME_ELAPSED_EXT, gl.CURRENT_QUERY)) return
      const query = gl.createQuery()
      if (!query) return
      gl.beginQuery(ext.TIME_ELAPSED_EXT, query)
      active = {query, label}
    },

    end() {
      if (disposed || !active) return
      gl.endQuery(ext.TIME_ELAPSED_EXT)
      pending.push(active)
      active = null
    },

    poll() {
      if (disposed) return []
      if (lostOrDisjoint()) {
        discardActive()
        discardPending()
        return []
      }
      const completed = []
      while (pending.length) {
        const item = pending[0]
        if (!gl.getQueryParameter(item.query, gl.QUERY_RESULT_AVAILABLE)) break
        pending.shift()
        const ns = gl.getQueryParameter(item.query, gl.QUERY_RESULT)
        deleteQuery(item.query)
        if (Number.isFinite(ns) && ns >= 0) completed.push({label: item.label, ns})
      }
      return completed
    },

    dispose() {
      if (disposed) return
      disposed = true
      discardActive()
      discardPending()
    },
  }
}

export default createGpuTimer
