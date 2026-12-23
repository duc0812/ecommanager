import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireAdmin, requireSuperadmin } from '@/lib/api-auth'
import { catalog, PressifyError } from '@/lib/pressify'
import { findPressifySupplier } from '@/lib/pressify-settings'
import { productsWithSuggestions } from '@/lib/repos/suppliers'

export async function GET(req: NextRequest) {
  const auth = await requireAdmin(req)
  if ('error' in auth) return auth.error
  const supplier = await findPressifySupplier()
  if (!supplier) return NextResponse.json({ error: 'Chưa có xưởng Pressify hoạt động' }, { status: 404 })
  try {
    const supplierSkus = (await catalog()).map(v => ({
      skuName: String(v.variant_id), skuCode: v.sku,
      productName: [v.product_name, v.color, v.size, v.sku].filter(Boolean).join(' · '),
    }))
    return NextResponse.json({ supplierSkus, products: await productsWithSuggestions(supplier.id, supplierSkus) })
  } catch (e) {
    return NextResponse.json({ error: e instanceof PressifyError ? e.message : 'Không đọc được catalog Pressify' }, { status: 502 })
  }
}

// Public catalog prices are internal fields. Only an explicit operator-entered price is a usable cost.
export async function POST(req: NextRequest) {
  const auth = await requireSuperadmin(req)
  if ('error' in auth) return auth.error
  const body = await req.json().catch(() => null)
  if (!Number.isSafeInteger(body?.variantId) || body.variantId < 1 || !Number.isFinite(body.baseCost) || body.baseCost <= 0) {
    return NextResponse.json({ error: 'Chọn biến thể và nhập giá phôi USD' }, { status: 400 })
  }
  const supplier = await findPressifySupplier()
  if (!supplier) return NextResponse.json({ error: 'Chưa có xưởng Pressify hoạt động' }, { status: 404 })
  try {
    const [v] = await catalog(body.variantId)
    if (!v?.sku || v.sku !== body.sku) return NextResponse.json({ error: 'SKU đã thay đổi. Tải lại catalog.' }, { status: 409 })
    const product = await prisma.supplierProduct.create({
      data: {
        supplierId: supplier.id, sku: v.sku, apiSku: String(v.variant_id), productName: v.product_name,
        variant1Name: 'Size', variant1Value: v.size, variant2Name: 'Color', variant2Value: v.color,
        baseCost: body.baseCost, currency: 'USD', requiresDesign: true, apiFileFormat: 'PNG',
      },
      select: { id: true, sku: true, apiSku: true },
    })
    return NextResponse.json(product, { status: 201 })
  } catch (e: any) {
    if (e?.code === 'P2002') return NextResponse.json({ error: 'SKU đã có trong Ecom Manager. Dùng bảng ghép SKU bên dưới.' }, { status: 409 })
    return NextResponse.json({ error: e instanceof PressifyError ? e.message : 'Không thêm được SKU Pressify' }, { status: 502 })
  }
}
