/**
 * Closes the connection each libsql transaction opens, once the transaction is over. Test runs only.
 *
 * @libsql/client 0.17 hands every transaction its own native connection and never closes it (Sqlite3Transaction.close()
 * only rolls back), and @prisma/adapter-libsql leaves it there after commit or rollback. Every Prisma transaction, nested
 * writes included, so leaves an open libsql Database for the garbage collector (783 in the "Shopify refresh" block of
 * tests/design-task-sync alone), and on this Windows PC libsql 0.5.29's finalizer for such a connection can crash the
 * process with 0xC0000005: a plain script that opens 200 of them and calls gc() dies in 1 run of 4, the same script closing
 * them never does (12/04/2026). In vitest that killed the worker after the file's last test, reported as "Worker exited
 * unexpectedly" and an unhandled error with every test green.
 *
 * Sqlite3Client.transaction() runs BEGIN on its current connection before its first await, then drops it for the
 * transaction: the connection that prepared that BEGIN is the transaction's own. Vitest loads the adapter's ESM build and
 * a script may load the CommonJS one; each has its own client classes, both share the one native `libsql` module.
 */
import { createRequire } from 'module'
import * as esmClient from '@libsql/client/sqlite3'

type LibsqlDatabase = { open: boolean; inTransaction: boolean; close(): void; prepare(...args: unknown[]): unknown }
type Method = (this: object, ...args: unknown[]) => unknown
type ClientClasses = { Sqlite3Client: { prototype: object }; Sqlite3Transaction: { prototype: object } }

const require = createRequire(import.meta.url)
const Database = require('libsql') as { prototype: LibsqlDatabase }
const PATCHED = Symbol.for('ecom.test.libsqlTransactionClose')

let lastPrepared: LibsqlDatabase | null = null
const ownConnection = new WeakMap<object, LibsqlDatabase>()

const closeWhenOver = (tx: object) => {
  const db = ownConnection.get(tx)
  if (!db?.open || db.inTransaction) return
  ownConnection.delete(tx)
  db.close()
}

function patch(target: object, name: string, wrap: (original: Method) => Method) {
  const proto = target as Record<string | symbol, unknown>
  proto[name] = wrap(proto[name] as Method)
}

function closeTransactionConnections({ Sqlite3Client, Sqlite3Transaction }: ClientClasses) {
  const marks = Sqlite3Client.prototype as Record<symbol, unknown>
  if (marks[PATCHED]) return
  marks[PATCHED] = true
  patch(Sqlite3Client.prototype, 'transaction', transaction => async function (this: object, ...args: unknown[]) {
    lastPrepared = null
    const pending = transaction.apply(this, args) as Promise<object>
    const db = lastPrepared as LibsqlDatabase | null
    const tx = await pending
    if (db?.open && db.inTransaction) ownConnection.set(tx, db)
    return tx
  })
  for (const name of ['commit', 'rollback', 'close']) {
    patch(Sqlite3Transaction.prototype, name, original => function (this: object, ...args: unknown[]) {
      let result: unknown
      try {
        result = original.apply(this, args)
      } catch (e) {
        closeWhenOver(this)
        throw e
      }
      if (result instanceof Promise) return result.finally(() => closeWhenOver(this))
      closeWhenOver(this)
      return result
    })
  }
}

const dbMarks = Database.prototype as unknown as Record<symbol, unknown>
if (!dbMarks[PATCHED]) {
  dbMarks[PATCHED] = true
  patch(Database.prototype, 'prepare', prepare => function (this: object, ...args: unknown[]) {
    lastPrepared = this as LibsqlDatabase
    return prepare.apply(this, args)
  })
}
closeTransactionConnections(esmClient as unknown as ClientClasses)
closeTransactionConnections(require('@libsql/client/sqlite3') as ClientClasses)
