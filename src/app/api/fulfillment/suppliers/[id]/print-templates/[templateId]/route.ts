import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireAdmin } from '@/lib/api-auth'
import {
  assertSupplierProducts, fieldsOf, loadSupplierTemplate, parseIdList, readTemplateRequest, removeStoredFile, removeTemplateDir,
  resyncOpenOrdersForSkus, setTemplateLinks, storeTemplateFiles, templateDto, validateTemplateFields,
} from '@/lib/print-templates'

type Ctx = { params: { id: string; templateId: string } }

const truthy = (v: unknown) => v === true || v === '1' || v === 'true'

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const auth = await requireAdmin(req)
  if ('error' in auth) return auth.error
  const existing = await loadSupplierTemplate(params.id, params.templateId)
  if (!existing) return NextResponse.json({ error: 'Không tìm thấy template' }, { status: 404 })

  const parsed = await readTemplateRequest(req)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status })
  const { fields } = parsed.value
  if ('supplierSku' in fields) {
    const sku = fields.supplierSku
    if (Object.keys(fields).length !== 1 || parsed.value.source || parsed.value.guide ||
        typeof sku !== 'string' || !sku.trim() || sku !== sku.trim()) {
      return NextResponse.json({ error: 'Chỉ gửi supplierSku chính xác của biến thể đang liên kết' }, { status: 400 })
    }
    const linked = { supplierId: params.id, sku }
    try {
      // The link and previous scope are checked in the same statement as the update.
      const row = await prisma.printTemplate.update({
        where: { id: existing.id, supplierId: params.id, OR: [{ supplierSku: null }, { supplierSku: sku }],
          supplierProducts: { some: linked, every: linked } },
        data: { supplierSku: sku },
        include: { supplierProducts: { select: { id: true } } },
      })
      return NextResponse.json({ template: templateDto(row), tasksTouched: 0 })
    } catch (error) {
      const code = (error as { code?: string }).code
      if (code === 'P2025' || code === 'P2002') {
        return NextResponse.json({ error: 'SKU không khớp với liên kết hiện tại hoặc đã có rập riêng' }, { status: 409 })
      }
      throw error
    }
  }
  const v = validateTemplateFields(fields, fieldsOf(existing))
  if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 })
  const productIds = parseIdList(fields.supplierProductIds)
  if (productIds === 'invalid') return NextResponse.json({ error: 'supplierProductIds không hợp lệ' }, { status: 400 })
  if (productIds && !(await assertSupplierProducts(params.id, productIds))) return NextResponse.json({ error: 'Variant không thuộc xưởng này' }, { status: 400 })

  let stored
  try {
    stored = await storeTemplateFiles(existing.id, parsed.value)
  } catch (e: any) {
    stored = { ok: false as const, error: e?.message ?? 'Không lưu được file' }
  }
  if (!stored.ok) return NextResponse.json({ error: stored.error }, { status: 400 })
  const data: Record<string, unknown> = { ...v.fields, areas: JSON.stringify(v.fields.areas), ...stored.data }
  if (truthy(fields.removeGuide) && !('guideImagePath' in stored.data)) {
    await removeStoredFile(existing.guideImagePath)
    data.guideImagePath = null
  }
  if (truthy(fields.removeSource) && !('sourceFilePath' in stored.data)) {
    await removeStoredFile(existing.sourceFilePath)
    data.sourceFilePath = null
    data.sourceFileName = null
  }
  await prisma.printTemplate.update({ where: { id: existing.id }, data })
  const sync = productIds
    ? await setTemplateLinks(params.id, existing.id, productIds)
    : await resyncOpenOrdersForSkus(params.id, (await prisma.supplierProduct.findMany({ where: { printTemplateId: existing.id }, select: { sku: true } })).map(p => p.sku))
  const fresh = await prisma.printTemplate.findUniqueOrThrow({ where: { id: existing.id }, include: { supplierProducts: { select: { id: true } } } })
  return NextResponse.json({ template: templateDto(fresh), tasksTouched: sync.tasksTouched })
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  const auth = await requireAdmin(req)
  if ('error' in auth) return auth.error
  const existing = await loadSupplierTemplate(params.id, params.templateId)
  if (!existing) return NextResponse.json({ error: 'Không tìm thấy template' }, { status: 404 })
  const skus = (await prisma.supplierProduct.findMany({ where: { printTemplateId: existing.id }, select: { sku: true } })).map(p => p.sku)
  await prisma.printTemplate.delete({ where: { id: existing.id } })
  await removeTemplateDir(existing.id)
  const sync = await resyncOpenOrdersForSkus(params.id, skus)
  return NextResponse.json({ ok: true, unlinked: skus.length, tasksTouched: sync.tasksTouched })
}
