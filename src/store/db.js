const DB_NAME = 'aeromindmap'
const DB_VERSION = 4
const DOC_STORE = 'documents'
const FOLDER_STORE = 'folders'
const SETTINGS_STORE = 'settings'
const VERSION_STORE = 'documentVersions'

let dbPromise = null

function openDb() {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB 不可用'))
      return
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(DOC_STORE)) {
        const store = db.createObjectStore(DOC_STORE, { keyPath: 'id' })
        store.createIndex('updatedAt', 'updatedAt')
      }
      if (!db.objectStoreNames.contains(FOLDER_STORE)) {
        const store = db.createObjectStore(FOLDER_STORE, { keyPath: 'id' })
        store.createIndex('parentId', 'parentId')
      }
      if (!db.objectStoreNames.contains(SETTINGS_STORE)) {
        db.createObjectStore(SETTINGS_STORE, { keyPath: 'key' })
      }
      if (!db.objectStoreNames.contains(VERSION_STORE)) {
        const store = db.createObjectStore(VERSION_STORE, { keyPath: 'id' })
        store.createIndex('docId', 'docId')
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('打开数据库失败'))
  })
  return dbPromise
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function store(name, mode = 'readonly') {
  const db = await openDb()
  return db.transaction(name, mode).objectStore(name)
}

export async function listDocuments() {
  const objectStore = await store(DOC_STORE)
  const all = await requestToPromise(objectStore.getAll())
  return all.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
}

export async function getDocument(id) {
  const objectStore = await store(DOC_STORE)
  return requestToPromise(objectStore.get(id))
}

export async function putDocument(doc) {
  const objectStore = await store(DOC_STORE, 'readwrite')
  await requestToPromise(objectStore.put(doc))
}

export async function deleteDocument(id) {
  const objectStore = await store(DOC_STORE, 'readwrite')
  await requestToPromise(objectStore.delete(id))
}

export async function listFolders() {
  const objectStore = await store(FOLDER_STORE)
  const all = await requestToPromise(objectStore.getAll())
  return all.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
}

export async function putFolder(folder) {
  const objectStore = await store(FOLDER_STORE, 'readwrite')
  await requestToPromise(objectStore.put(folder))
}

export async function deleteFolder(id) {
  const objectStore = await store(FOLDER_STORE, 'readwrite')
  await requestToPromise(objectStore.delete(id))
}

export async function getSettings() {
  const objectStore = await store(SETTINGS_STORE)
  const record = await requestToPromise(objectStore.get('app'))
  return record?.value || {}
}

export async function putSettings(value) {
  const objectStore = await store(SETTINGS_STORE, 'readwrite')
  await requestToPromise(objectStore.put({ key: 'app', value }))
}

export async function listVersions(docId) {
  const objectStore = await store(VERSION_STORE)
  const all = await requestToPromise(objectStore.getAll())
  return all
    .filter((item) => item.docId === docId)
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
}

export async function listAllVersions() {
  const objectStore = await store(VERSION_STORE)
  return requestToPromise(objectStore.getAll())
}

export async function getVersion(id) {
  const objectStore = await store(VERSION_STORE)
  return requestToPromise(objectStore.get(id))
}

export async function putVersion(version) {
  const objectStore = await store(VERSION_STORE, 'readwrite')
  await requestToPromise(objectStore.put(version))
}

export async function deleteVersion(id) {
  const objectStore = await store(VERSION_STORE, 'readwrite')
  await requestToPromise(objectStore.delete(id))
}

export async function deleteVersions(docId) {
  const all = await listAllVersions()
  const objectStore = await store(VERSION_STORE, 'readwrite')
  await Promise.all(
    all.filter((item) => item.docId === docId).map((item) => requestToPromise(objectStore.delete(item.id)))
  )
}

export async function clearVersions() {
  const objectStore = await store(VERSION_STORE, 'readwrite')
  return requestToPromise(objectStore.clear())
}
