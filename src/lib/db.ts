import { PrismaClient } from '@/generated/prisma/client'
import { resolveDatabaseUrl } from '@/lib/database-url'
import { PrismaLibSqlOneConnection } from '@/lib/libsql-one-connection'
import { retryOnBusy } from '@/lib/sqlite-busy'

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient; prismaVersion?: string }
const SCHEMA_VERSION = 'v99-cs-resend-review'

function applySqlitePragmas(client: PrismaClient, url: string) {
  if (!url.startsWith('file:')) return
  // WAL removes reader/writer contention; it is stored in the file, so a database restored from an old backup gets it back.
  // No busy_timeout: libsql runs every statement on the JS thread, so SQLite waiting for a lock would freeze the whole
  // server. retryOnBusy waits between attempts instead. (Until 12/04/2026 the 5000 ms set here lasted only until the first
  // transaction took this connection away; now the connection stays, and the setting would too.)
  client.$queryRawUnsafe('PRAGMA journal_mode=WAL')
    .catch(err => console.error('[db] failed to apply SQLite pragmas', err))
}

function createPrisma(): PrismaClient {
  const url = resolveDatabaseUrl()
  // One libsql connection for everything, transactions included (see libsql-one-connection.ts).
  const adapter = new PrismaLibSqlOneConnection({ url })
  // No query returns the supplier API key unless it asks with `omit: { apiKey: false }`; nothing reads the column today.
  // The exported type below still lists the field, so a reader that forgets this gets undefined, not a compile error.
  const client = new PrismaClient({ adapter, omit: { supplier: { apiKey: true } } })
  const extended = client.$extends({
    query: {
      $allOperations: ({ args, query }) => retryOnBusy(() => query(args)),
    },
  }) as unknown as PrismaClient
  applySqlitePragmas(extended, url)
  return extended
}

// One client per process in every environment. Next.js bundles this module into
// several chunks (instrumentation, route groups), so a module-local singleton would
// open one libsql connection per copy.
const needsReset = !globalForPrisma.prisma || globalForPrisma.prismaVersion !== SCHEMA_VERSION
export const prisma: PrismaClient = needsReset ? createPrisma() : globalForPrisma.prisma!

globalForPrisma.prisma = prisma
globalForPrisma.prismaVersion = SCHEMA_VERSION
