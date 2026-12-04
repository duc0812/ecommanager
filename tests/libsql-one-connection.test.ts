import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'
import { createClient, type Client } from '@libsql/client'
import { withOneConnectionTransactions } from '@/lib/libsql-one-connection'
import { prisma } from '@/lib/db'
import { resolveDatabaseUrl } from '@/lib/database-url'

// Every libsql connection that runs a statement goes through Database.prototype.prepare; count the distinct ones.
const Database = createRequire(import.meta.url)('libsql') as { prototype: { prepare: (...args: unknown[]) => unknown } }
const originalPrepare = Database.prototype.prepare
function countConnections() {
  const seen = new WeakSet<object>()
  let count = 0
  Database.prototype.prepare = function (this: object, ...args: unknown[]) {
    if (!seen.has(this)) {
      seen.add(this)
      count++
    }
    return originalPrepare.apply(this, args)
  }
  return () => count
}
afterEach(() => {
  Database.prototype.prepare = originalPrepare
})

const urlOf = (file: string) => `file:${file.replace(/\\/g, '/')}`

describe('withOneConnectionTransactions', () => {
  let dir: string
  let url: string
  let client: Client
  let other: Client

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'libsql-one-conn-'))
    url = urlOf(path.join(dir, 'one.db'))
    client = withOneConnectionTransactions(createClient({ url }))
    other = createClient({ url })
    await client.execute('PRAGMA journal_mode=WAL')
    await client.execute('CREATE TABLE t (v TEXT)')
  })
  afterEach(() => {
    client.close()
    other.close()
    // libsql keeps the file open until the GC collects the statements prepared on it, so Windows may refuse for now.
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch {}
  })

  const values = async () => (await other.execute('SELECT v FROM t ORDER BY v')).rows.map(r => r.v)

  it('runs every transaction on the client connection instead of opening one per transaction', async () => {
    const connections = countConnections()
    for (let i = 0; i < 30; i++) {
      const tx = await client.transaction('deferred')
      await tx.execute({ sql: 'INSERT INTO t (v) VALUES (?)', args: [`row${i}`] })
      if (i % 3 === 0) await tx.rollback()
      else await tx.commit()
      await client.execute('SELECT count(*) FROM t')
    }
    expect(connections()).toBe(1)
    expect(await values()).toHaveLength(20)
  })

  it('keeps the transaction to itself until it commits, and rollback discards it', async () => {
    const tx = await client.transaction('write')
    await tx.execute({ sql: 'INSERT INTO t (v) VALUES (?)', args: ['a'] })
    expect(await values()).toEqual([])
    await tx.commit()
    expect(await values()).toEqual(['a'])

    const undone = await client.transaction('deferred')
    await undone.batch([{ sql: 'INSERT INTO t (v) VALUES (?)', args: ['b'] }, "INSERT INTO t (v) VALUES ('c')"])
    await undone.rollback()
    expect(await values()).toEqual(['a'])
  })

  it('refuses statements once the transaction is over, so none run outside it', async () => {
    const tx = await client.transaction('deferred')
    await tx.commit()
    expect(tx.closed).toBe(true)
    await expect(tx.execute("INSERT INTO t (v) VALUES ('late')")).rejects.toMatchObject({ code: 'TRANSACTION_CLOSED' })
    await expect(tx.commit()).rejects.toMatchObject({ code: 'TRANSACTION_CLOSED' })
    await tx.rollback()
    expect(await values()).toEqual([])
  })

  it('rolls back a failed commit, so the next statement on the shared connection is not inside it', async () => {
    await client.execute('PRAGMA foreign_keys=ON')
    await client.execute('CREATE TABLE p (id INTEGER PRIMARY KEY)')
    await client.execute('CREATE TABLE c (pid INTEGER REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED)')
    const tx = await client.transaction('deferred')
    await tx.execute('INSERT INTO c (pid) VALUES (1)')
    await tx.execute("INSERT INTO t (v) VALUES ('lost')")
    await expect(tx.commit()).rejects.toThrow(/FOREIGN KEY/i)
    expect(tx.closed).toBe(true)

    await client.execute("INSERT INTO t (v) VALUES ('after')")
    expect(await values()).toEqual(['after'])
  })

  it('treats a transaction SQLite rolled back by itself as closed, like the driver does', async () => {
    await client.execute("CREATE TRIGGER stop BEFORE INSERT ON t WHEN NEW.v = 'boom' BEGIN SELECT RAISE(ROLLBACK, 'boom'); END")
    const tx = await client.transaction('deferred')
    await tx.execute("INSERT INTO t (v) VALUES ('first')")
    await expect(tx.execute("INSERT INTO t (v) VALUES ('boom')")).rejects.toThrow(/boom/)
    expect(tx.closed).toBe(true)
    await expect(tx.execute("INSERT INTO t (v) VALUES ('outside')")).rejects.toMatchObject({ code: 'TRANSACTION_CLOSED' })
    await tx.rollback()

    await client.execute("INSERT INTO t (v) VALUES ('after')")
    expect(await values()).toEqual(['after'])
  })

  it('keeps a transaction open after an ordinary statement error inside it', async () => {
    await client.execute('CREATE UNIQUE INDEX t_v ON t (v)')
    const tx = await client.transaction('deferred')
    await tx.execute("INSERT INTO t (v) VALUES ('x')")
    await expect(tx.execute("INSERT INTO t (v) VALUES ('x')")).rejects.toThrow(/UNIQUE/)
    expect(tx.closed).toBe(false)
    await tx.execute("INSERT INTO t (v) VALUES ('y')")
    await tx.commit()
    expect(await values()).toEqual(['x', 'y'])
  })

  it('close() rolls back an open transaction', async () => {
    const tx = await client.transaction('deferred')
    await tx.execute("INSERT INTO t (v) VALUES ('gone')")
    tx.close()
    expect(tx.closed).toBe(true)
    await client.execute("INSERT INTO t (v) VALUES ('kept')")
    expect(await values()).toEqual(['kept'])
  })
})

describe('prisma (src/lib/db.ts)', () => {
  const KEY = 'test.libsql-one-connection'
  const cleanup = () => prisma.appSetting.deleteMany({ where: { key: { startsWith: KEY } } })
  beforeEach(cleanup)
  afterAll(cleanup)

  it('runs interactive and batch transactions on one connection', async () => {
    await prisma.appSetting.count()
    const connections = countConnections()
    for (let i = 0; i < 10; i++) {
      await prisma.$transaction(async tx => {
        await tx.appSetting.create({ data: { key: `${KEY}.${i}`, value: 'a' } })
        await tx.appSetting.update({ where: { key: `${KEY}.${i}` }, data: { value: 'b' } })
      })
      await prisma.$transaction([
        prisma.appSetting.update({ where: { key: `${KEY}.${i}` }, data: { value: 'c' } }),
        prisma.appSetting.count(),
      ])
    }
    expect(connections()).toBe(1)
    expect(await prisma.appSetting.count({ where: { key: { startsWith: KEY }, value: 'c' } })).toBe(10)
  })

  it('a failed interactive transaction leaves nothing behind and the connection outside a transaction', async () => {
    await expect(prisma.$transaction(async tx => {
      await tx.appSetting.create({ data: { key: `${KEY}.failed`, value: 'x' } })
      throw new Error('stop')
    })).rejects.toThrow('stop')
    expect(await prisma.appSetting.findUnique({ where: { key: `${KEY}.failed` } })).toBeNull()

    await prisma.appSetting.create({ data: { key: `${KEY}.after`, value: 'y' } })
    const other = createClient({ url: urlOf(resolveDatabaseUrl().slice('file:'.length)) })
    try {
      const seen = await other.execute({ sql: 'SELECT value FROM AppSetting WHERE key = ?', args: [`${KEY}.after`] })
      expect(seen.rows.map(r => r.value)).toEqual(['y'])
    } finally {
      other.close()
    }
  })

  it('never waits on a lock inside SQLite: the shared connection keeps busy_timeout 0, retryOnBusy waits instead', async () => {
    const rows = await prisma.$queryRawUnsafe<Array<{ timeout: number | bigint }>>('PRAGMA busy_timeout')
    expect(Number(rows[0].timeout)).toBe(0)
  })
})
