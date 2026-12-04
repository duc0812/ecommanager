import { PrismaLibSql } from '@prisma/adapter-libsql'
import { LibsqlError, type Client, type Config, type InStatement, type ResultSet, type Transaction, type TransactionMode } from '@libsql/client'

/**
 * Runs a @libsql/client client's transactions on the client's own connection.
 *
 * @libsql/client 0.17's local client.transaction() gives the transaction the client's current connection and opens a new
 * one for the client. Nothing closes the one given away: Sqlite3Transaction.close() only rolls back, the Prisma adapter
 * never closes it, and even libsql's own close() only drops a reference while the statements prepared on it wait for the
 * GC. So every Prisma transaction, nested writes included, left an open SQLite connection until a major GC: about
 * 0.46 MB of native memory each with our schema, which V8 does not count and glibc keeps after it is freed, plus its file
 * handles. Prod on 12/04/2026: 101-117 such connections open at once, 302 handles on dev.db 80 minutes after a restart,
 * and a test with 1,000 transactions took RSS from 56 to 513 MB. On Windows the GC finalising them can also crash node.
 *
 * Here a transaction is BEGIN ... COMMIT/ROLLBACK on the one connection, as scripts/review-queue/store.mjs does. That is
 * safe for Prisma because its adapter holds its lock from startTransaction() until commit or rollback, so no other query
 * reaches the connection in between. @libsql/client 0.18 fixes the leak with a pool, but its execute() rolls back a
 * connection left inside a transaction, which would break the scripts that BEGIN through execute().
 */
export function withOneConnectionTransactions(client: Client): Client {
  const transaction = async (mode: TransactionMode = 'write'): Promise<Transaction> => {
    await client.execute(BEGIN[mode])
    return new OneConnectionTransaction(client)
  }
  return new Proxy(client, {
    get(target, prop) {
      if (prop === 'transaction') return transaction
      const value = Reflect.get(target, prop, target)
      // Sqlite3Client keeps its connection in #private fields, so its methods must run with the real client as `this`.
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/** Prisma's libsql adapter factory, with transactions on the client's one connection. */
export class PrismaLibSqlOneConnection extends PrismaLibSql {
  createClient(config: Config): Client {
    return withOneConnectionTransactions(super.createClient(config))
  }
}

// What @libsql/core's transactionModeToBegin() sends.
const BEGIN: Record<TransactionMode, string> = {
  write: 'BEGIN IMMEDIATE',
  read: 'BEGIN TRANSACTION READONLY',
  deferred: 'BEGIN DEFERRED',
}

const closedError = () => new LibsqlError('The transaction is closed', 'TRANSACTION_CLOSED')

class OneConnectionTransaction implements Transaction {
  private open = true

  constructor(private readonly client: Client) {}

  get closed() {
    return !this.open
  }

  async execute(stmt: InStatement): Promise<ResultSet> {
    if (!this.open) throw closedError()
    try {
      return await this.client.execute(stmt)
    } catch (e) {
      await this.closeIfSqliteEndedIt()
      throw e
    }
  }

  async batch(stmts: Array<InStatement>): Promise<Array<ResultSet>> {
    const results: ResultSet[] = []
    for (const stmt of stmts) results.push(await this.execute(stmt))
    return results
  }

  async executeMultiple(): Promise<void> {
    // Sqlite3Client.executeMultiple() rolls back whatever transaction its connection is in when it finishes.
    throw new LibsqlError('executeMultiple() is not supported inside a transaction', 'TRANSACTION_UNSUPPORTED')
  }

  async commit(): Promise<void> {
    if (!this.open) throw closedError()
    this.open = false
    try {
      await this.client.execute('COMMIT')
    } catch (e) {
      // A failed COMMIT can leave the transaction open (a deferred foreign key, SQLITE_BUSY, a full disk). Prisma does not
      // roll back after a failed commit, and on the shared connection every later query would run inside it.
      await this.client.execute('ROLLBACK').catch(() => {})
      throw e
    }
  }

  async rollback(): Promise<void> {
    if (!this.open) return
    this.open = false
    await this.client.execute('ROLLBACK')
  }

  close(): void {
    if (!this.open) return
    this.open = false
    this.client.execute('ROLLBACK').catch(() => {})
  }

  // Some errors make SQLite roll the whole transaction back by itself (RAISE(ROLLBACK), a full disk, an I/O error).
  // The driver then reported the transaction closed; without that, later statements would autocommit one by one.
  // BEGIN tells the two apart: it fails inside a transaction and starts an empty one outside it.
  private async closeIfSqliteEndedIt() {
    try {
      await this.client.execute('BEGIN DEFERRED')
    } catch {
      return
    }
    this.open = false
    await this.client.execute('ROLLBACK').catch(() => {})
  }
}
