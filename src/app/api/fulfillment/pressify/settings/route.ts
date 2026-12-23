import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin, requireSuperadmin } from '@/lib/api-auth'
import { prisma } from '@/lib/db'
import { setStoreSetting } from '@/lib/store-settings'
import { findPressifySupplier, pressifyStores } from '@/lib/pressify-settings'
import { testKey, PressifyError } from '@/lib/pressify'

async function view(canEdit: boolean) {
  const [stores, supplier] = await Promise.all([pressifyStores(), findPressifySupplier()])
  return NextResponse.json({
    canEdit, supplierId: supplier?.id ?? null,
    stores: stores.map(({ apiKeyMasked, ...store }) => ({ ...store, hasApiKey: !!apiKeyMasked, ...(canEdit ? { apiKeyMasked } : {}) })),
  })
}

export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req)
  if ('error' in auth) return auth.error
  return view(auth.user.role === 'SUPERADMIN')
}

export async function PUT(req: NextRequest) {
  const auth = await requireSuperadmin(req)
  if ('error' in auth) return auth.error
  const body = await req.json().catch(() => null)
  const storeId = body?.storeId
  if (typeof storeId !== 'string' || !storeId || !await prisma.shopifyStore.count({ where: { id: storeId } })) {
    return NextResponse.json({ error: 'Chọn store Shopify hợp lệ' }, { status: 400 })
  }
  const key = typeof body.apiKey === 'string' ? body.apiKey.trim() : body.apiKey
  if (key !== null && (typeof key !== 'string' || !/^[!-~]{1,500}$/.test(key))) {
    return NextResponse.json({ error: 'Nhập Store API key của Pressify' }, { status: 400 })
  }
  if (key) {
    try {
      await testKey(key)
    } catch (e) {
      return NextResponse.json({ error: e instanceof PressifyError ? e.message : 'Không kiểm tra được khóa Pressify' }, { status: 502 })
    }
  }
  await setStoreSetting(storeId, 'pressify.apiKey', key)
  return view(true)
}
