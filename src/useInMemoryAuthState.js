import {
  initAuthCreds,
  BufferJSON,
  proto
} from '@whiskeysockets/baileys'

const serialize   = (val) => JSON.stringify(val, BufferJSON.replacer)
const deserialize = (raw) => {
  if (raw === undefined || raw === null) return null
  try {
    return typeof raw === 'string'
      ? JSON.parse(raw, BufferJSON.reviver)
      : raw
  } catch {
    return null
  }
}

const KNOWN_TYPES = [
  'pre-key',
  'session',
  'sender-key',
  'sender-key-memory',
  'app-state-sync-key',
  'app-state-sync-version',
  'sender-message-key',
]

const IDX_APP_STATE_SYNC_KEY = KNOWN_TYPES.indexOf('app-state-sync-key')

export async function useInMemoryAuthState(session = 'default') {
  const typeIndex = Object.create(null)
  const typeMaps  = []

  for (let i = 0; i < KNOWN_TYPES.length; i++) {
    typeIndex[KNOWN_TYPES[i]] = i
    typeMaps[i] = new Map()
  }

  const syncCache = new Map()

  const state = {
    creds: initAuthCreds(),
    keys:  null,
  }

  const getOrCreateTypeMap = (type) => {
    let idx = typeIndex[type]
    if (idx === undefined) {
      idx = typeMaps.length
      typeIndex[type] = idx
      typeMaps.push(new Map())
    }
    return typeMaps[idx]
  }

  const keys = {
    get(type, ids) {
      const idx    = typeIndex[type]
      const result = Object.create(null)

      if (idx === undefined) {
        for (let i = 0; i < ids.length; i++) result[ids[i]] = null
        return result
      }

      const map    = typeMaps[idx]
      const isSync = idx === IDX_APP_STATE_SYNC_KEY

      for (let i = 0; i < ids.length; i++) {
        const id  = ids[i]
        const raw = map.get(id)

        if (raw === undefined) {
          result[id] = null
          continue
        }

        if (isSync) {
          let cached = syncCache.get(id)
          if (cached === undefined) {
            cached = proto.Message.AppStateSyncKeyData.fromObject(raw)
            syncCache.set(id, cached)
          }
          result[id] = cached
          continue
        }

        result[id] = raw
      }

      return result
    },

    set(data) {
      for (const type in data) {
        const map     = getOrCreateTypeMap(type)
        const isSync  = typeIndex[type] === IDX_APP_STATE_SYNC_KEY
        const entries = data[type]

        for (const id in entries) {
          const val = entries[id]
          if (val != null) {
            map.set(id, val)
            if (isSync) syncCache.delete(id)
          } else {
            map.delete(id)
            if (isSync) syncCache.delete(id)
          }
        }
      }
    },
  }

  state.keys = keys

  const _flushCreds = () => {
    saveTimer = null
  }

  let saveTimer = null

  const saveCreds = () => {
    if (saveTimer !== null) return
    saveTimer = setTimeout(_flushCreds, 500)
  }

  const clearState = () => {
    if (saveTimer !== null) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    for (let i = 0; i < typeMaps.length; i++) typeMaps[i].clear()
    syncCache.clear()
    state.creds = initAuthCreds()
  }

  const snapshot = () => {
    const outKeys = Object.create(null)
    for (const type in typeIndex) {
      const map = typeMaps[typeIndex[type]]
      if (map.size === 0) continue
      const obj = outKeys[type] = Object.create(null)
      for (const [id, val] of map) obj[id] = serialize(val)
    }
    return {
      creds: serialize(state.creds),
      keys:  outKeys,
    }
  }

  const restore = (snap) => {
    if (!snap) return
    if (snap.creds) state.creds = deserialize(snap.creds)
    if (!snap.keys) return
    for (const type in snap.keys) {
      const map     = getOrCreateTypeMap(type)
      const entries = snap.keys[type]
      for (const id in entries) map.set(id, deserialize(entries[id]))
    }
  }

  return { state, saveCreds, clearState, snapshot, restore }
}
