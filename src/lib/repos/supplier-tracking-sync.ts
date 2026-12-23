import { syncBondreTracking } from '@/lib/repos/bondre-push'
import { syncPrintwayTracking } from '@/lib/repos/printway-push'
import { syncMerchizeTracking } from '@/lib/repos/merchize-push'
import { syncCatkissfishTracking } from '@/lib/repos/catkissfish-push'
import { syncLenfulTracking } from '@/lib/repos/lenful-push'
import { syncPrintpossTracking } from '@/lib/repos/printposs-push'
import { syncToadditTracking } from '@/lib/repos/toaddit-push'
import { syncPressifyTracking } from '@/lib/repos/pressify-push'
import { syncShineonTracking } from '@/lib/repos/shineon-push'
import { syncVnepacketTracking } from '@/lib/repos/vnepacket-tracking'

export type ApiTrackingResult = { name: string; pushes?: number; found?: number; shipments?: number; skipped?: string; error?: string }

const SYNCS = [
  { name: 'Bondre', run: syncBondreTracking },
  { name: 'Printway', run: syncPrintwayTracking },
  { name: 'Merchize', run: syncMerchizeTracking },
  { name: 'CatKissFish', run: syncCatkissfishTracking },
  { name: 'Lenful', run: syncLenfulTracking },
  { name: 'Printposs', run: syncPrintpossTracking },
  { name: 'Toaddit', run: syncToadditTracking },
  { name: 'Pressify', run: syncPressifyTracking },
  { name: 'ShineOn', run: syncShineonTracking },
  { name: 'VNEpacket (Gỗ 3D, In House)', run: () => syncVnepacketTracking() },
]

/** Every supplier whose tracking is read one order at a time. One failing does not stop the others. */
export async function syncApiSupplierTracking(): Promise<ApiTrackingResult[]> {
  const out: ApiTrackingResult[] = []
  for (const { name, run } of SYNCS) {
    try {
      out.push({ name, ...(await run()) })
    } catch (e: any) {
      out.push({ name, error: e?.message ?? String(e) })
    }
  }
  return out
}
