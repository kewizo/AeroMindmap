const DB_NAME = 'aeromindmap'
const DB_VERSION = 3
const DOC_STORE = 'documents'
const FOLDER_STORE = 'folders'
const SETTINGS_STORE = 'settings'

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
