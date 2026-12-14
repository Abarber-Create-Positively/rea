// Local storage for the inbox. Everything stays on this computer.
//
// Tables:
//   conversations  what LinkedIn says about each conversation (a cache)
//   people         the other participants (a cache)
//   messages       message history that has been opened (a cache)
//   local          what only this app knows: labels, notes, reminders, CRM state
//   kv             settings, the label list, snippets
//
// Two interchangeable implementations: IndexedDB in the browser, and a plain
// in-memory one for tests.

const TABLES = {
  conversations: "id",
  people: "key",
  messages: "id",
  local: "id",
  kv: "k",
};

export function createMemoryStore() {
  const tables = Object.fromEntries(
    Object.keys(TABLES).map((t) => [t, new Map()]),
  );
  const copy = (v) => (v === undefined ? undefined : structuredClone(v));
  return {
    async all(table) {
      return [...tables[table].values()].map(copy);
    },
    async get(table, key) {
      return copy(tables[table].get(key));
    },
    async put(table, values) {
      for (const v of [values].flat())
        tables[table].set(v[TABLES[table]], copy(v));
    },
    async del(table, key) {
      tables[table].delete(key);
    },
    async messagesFor(conversationId) {
      return [...tables.messages.values()]
        .filter((m) => m.conversationId === conversationId)
        .map(copy);
    },
    async clear() {
      for (const t of Object.values(tables)) t.clear();
    },
  };
}

const done = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

export async function openIndexedDbStore(name = "plover") {
  const open = indexedDB.open(name, 1);
  open.onupgradeneeded = () => {
    const db = open.result;
    for (const [table, keyPath] of Object.entries(TABLES)) {
      const os = db.createObjectStore(table, { keyPath });
      if (table === "messages")
        os.createIndex("conversationId", "conversationId");
    }
  };
  const db = await done(open);
  const tx = (tables, mode, work) =>
    new Promise((resolve, reject) => {
      const t = db.transaction(tables, mode);
      let result;
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () =>
        reject(t.error ?? new Error("Storage transaction aborted"));
      result = work(t);
    });
  return {
    async all(table) {
      return done(db.transaction(table).objectStore(table).getAll());
    },
    async get(table, key) {
      return done(db.transaction(table).objectStore(table).get(key));
    },
    async put(table, values) {
      const list = [values].flat();
      if (list.length === 0) return;
      await tx(table, "readwrite", (t) =>
        list.forEach((v) => t.objectStore(table).put(v)),
      );
    },
    async del(table, key) {
      await tx(table, "readwrite", (t) => t.objectStore(table).delete(key));
    },
    async messagesFor(conversationId) {
      return done(
        db
          .transaction("messages")
          .objectStore("messages")
          .index("conversationId")
          .getAll(conversationId),
      );
    },
    async clear() {
      const names = Object.keys(TABLES);
      await tx(names, "readwrite", (t) =>
        names.forEach((n) => t.objectStore(n).clear()),
      );
    },
  };
}
