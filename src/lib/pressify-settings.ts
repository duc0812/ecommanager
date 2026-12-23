import { prisma } from '@/lib/db'
import { getStoreSetting, storeSettingRowKey } from '@/lib/store-settings'
import { getSettings } from '@/lib/token-store'
import { maskApiKey } from '@/lib/tracking/parcelpanel-config'
import { isPressifySupplier } from '@/lib/pressify'

export const pressifyKey = (storeId: string) => getStoreSetting(storeId, 'pressify.apiKey')

export async function pressifyStores() {
  const stores = await prisma.shopifyStore.findMany({
    select: { id: true, shop: true, project: { select: { name: true } } }, orderBy: { shop: 'asc' },
  })
  const row = (id: string) => storeSettingRowKey(id, 'pressify.apiKey')
  const keys = await getSettings(stores.map(s => row(s.id)))
  return stores.map(s => ({
    id: s.id, name: s.project?.name || s.shop, shop: s.shop, apiKeyMasked: maskApiKey(keys[row(s.id)]?.trim()),
  }))
}

export async function findPressifySupplier() {
  const suppliers = await prisma.supplier.findMany({
    where: { isActive: true }, select: { id: true, name: true, code: true, apiType: true },
  })
  return suppliers.find(isPressifySupplier) ?? null
}
