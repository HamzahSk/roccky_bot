import { positiveInt, reportError } from './runtime.js'

// One lazy pool, one connection attempt at a time, and a shared retry cooldown.
// Reads and upserts are idempotent; failed operations are not blindly replayed.
export class CloudDatabase {
   constructor({ mongoFactory, postgresFactory, now = Date.now } = {}) {
      Object.assign(this, { mongoFactory, postgresFactory, now })
      this.connected = false
      this.url = ''
      this.client = null
      this.pending = null
      this.retryAt = 0
      this.failures = 0
      this.closed = false
   }
   get configured() { return !!this.url }
   async connect(url = this.url) {
      if (!url || this.closed) return false
      if (this.url && url !== this.url) throw new Error('Restart to change cloud database URL')
      this.url = url
      if (this.connected) return true
      if (this.pending) return this.pending
      if (this.now() < this.retryAt) return false
      this.pending = this.open().finally(() => { this.pending = null })
      return this.pending
   }
   async open() {
      try {
         await this.release()
         if (/^mongodb(?:\+srv)?:\/\//.test(this.url)) {
            this.type = 'mongodb'
            const factory = this.mongoFactory || (async (url, options) => {
               const { MongoClient } = await import('mongodb')
               return new MongoClient(url, options)
            })
            this.client = await factory(this.url, {
               maxPoolSize: positiveInt(global.databasePoolSize, 2, 10), minPoolSize: 0,
               serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000, socketTimeoutMS: 10000,
               waitQueueTimeoutMS: 5000, timeoutMS: 10000
            })
            await this.client.connect()
            this.collection = this.client.db(global.databaseName || 'roccky').collection('roccky_data')
            // _id already has a unique index. A ping verifies connectivity without DDL.
            await this.client.db(global.databaseName || 'roccky').command({ ping: 1 })
         } else if (/^postgres(?:ql)?:\/\//.test(this.url)) {
            this.type = 'postgres'
            const factory = this.postgresFactory || (async options => {
               const { default: pg } = await import('pg')
               return new pg.Pool(options)
            })
            this.client = await factory({
               connectionString: this.url,
               ...(global.databaseSSL === undefined ? {} : { ssl: global.databaseSSL }),
               max: positiveInt(global.databasePoolSize, 2, 10), idleTimeoutMillis: 30000,
               connectionTimeoutMillis: 5000, query_timeout: 10000, statement_timeout: 10000
            })
            this.client.on('error', error => this.failed(error))
            await this.client.query('CREATE TABLE IF NOT EXISTS roccky_data (file_key TEXT PRIMARY KEY, json_data TEXT, updated_at BIGINT)')
            await this.client.query('ALTER TABLE roccky_data ADD COLUMN IF NOT EXISTS updated_at BIGINT')
            await this.client.query('ALTER TABLE roccky_data ADD COLUMN IF NOT EXISTS revision BIGINT')
         } else throw new Error('Unsupported cloud database scheme')
         this.connected = true
         this.failures = 0
         this.retryAt = 0
         console.log(`[Database] ${this.type} connected`)
         return true
      } catch (error) {
         this.failed(error)
         await this.release()
         return false
      }
   }
   failed(error) {
      this.connected = false
      this.retryAt = this.now() + Math.min(300000, 5000 * 2 ** Math.min(this.failures++, 6))
      reportError('Cloud database; local persistence retained, retry delayed', error)
   }
   async operation(run) {
      if (!this.connected) {
         const error = new Error('Cloud database unavailable')
         error.code = 'CLOUD_UNAVAILABLE'
         throw error
      }
      try { return await run() }
      catch (error) { this.failed(error); throw error }
   }
   read(key) {
      return this.readMeta(key).then(meta => meta?.json ?? null)
   }
   readMeta(key) {
      return this.operation(async () => {
         if (this.type === 'mongodb') {
            const doc = await this.collection.findOne({ _id: key })
            return doc ? { json: doc.json_data ?? null, revision: Number(doc.revision) || 0, updatedAt: doc.updated_at ?? null } : null
         }
         const row = (await this.client.query('SELECT json_data, revision, updated_at FROM roccky_data WHERE file_key = $1', [key])).rows[0]
         return row ? { json: row.json_data ?? null, revision: Number(row.revision) || 0, updatedAt: row.updated_at ?? null } : null
      })
   }
   // Compare-and-swap on revision when expectedRevision is known: returns
   // false instead of overwriting a newer snapshot from another writer.
   write(key, json, { revision = 0, expectedRevision = null } = {}) {
      return this.operation(async () => {
         const updatedAt = this.now()
         if (this.type === 'mongodb') {
            const set = { $set: { json_data: json, updated_at: updatedAt, revision } }
            if (expectedRevision === null) {
               await this.collection.updateOne({ _id: key }, set, { upsert: true })
               return true
            }
            const filter = expectedRevision === 0
               ? { _id: key, $or: [{ revision: 0 }, { revision: { $exists: false } }] }
               : { _id: key, revision: expectedRevision }
            const result = await this.collection.updateOne(filter, set)
            if (result.matchedCount > 0) return true
            if (expectedRevision !== 0) return false
            try {
               await this.collection.insertOne({ _id: key, json_data: json, updated_at: updatedAt, revision })
               return true
            } catch (error) {
               if (error?.code === 11000) return false
               throw error
            }
         }
         if (expectedRevision === null) {
            await this.client.query('INSERT INTO roccky_data (file_key, json_data, updated_at, revision) VALUES ($1, $2, $3, $4) ON CONFLICT (file_key) DO UPDATE SET json_data = EXCLUDED.json_data, updated_at = EXCLUDED.updated_at, revision = EXCLUDED.revision', [key, json, updatedAt, revision])
            return true
         }
         const updated = await this.client.query('UPDATE roccky_data SET json_data = $2, updated_at = $3, revision = $4 WHERE file_key = $1 AND COALESCE(revision, 0) = $5', [key, json, updatedAt, revision, expectedRevision])
         if (updated.rowCount > 0) return true
         if (expectedRevision !== 0) return false
         const inserted = await this.client.query('INSERT INTO roccky_data (file_key, json_data, updated_at, revision) VALUES ($1, $2, $3, $4) ON CONFLICT (file_key) DO NOTHING', [key, json, updatedAt, revision])
         return inserted.rowCount > 0
      })
   }
   async release() {
      const client = this.client
      this.client = this.collection = null
      if (client) {
         try { if (this.type === 'mongodb') await client.close(); else await client.end() }
         catch (error) { reportError('Cloud pool close', error) }
      }
   }
   async close() {
      this.closed = true
      if (this.pending) await this.pending
      this.connected = false
      await this.release()
   }
}

export const cloudDatabase = new CloudDatabase()
