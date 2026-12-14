import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getTrelloConfig, getCardsByList } from '@/lib/trello'
import { isNonProductLine } from '@/lib/order-lines'
import { getTrelloMode, TRELLO_OFF_MESSAGE } from '@/lib/design-settings'

function cardMatchesOrder(cardName: string, orderNumber: string, skus: string[]): boolean {
  const normalizedCardName = cardName.toLowerCase()
  if (!normalizedCardName.startsWith(orderNumber.toLowerCase())) return false
  const realSkus = skus.filter(Boolean)
  return realSkus.length > 0 && realSkus.some(sku => normalizedCardName.includes(sku.toLowerCase()))
}

export async function POST() {
  if ((await getTrelloMode()) === 'OFF') {
    return NextResponse.json({ updated: 0, cardsChecked: 0, skipped: true, message: TRELLO_OFF_MESSAGE })
  }
  const cfg = await getTrelloConfig()
  if (!cfg) {
    return NextResponse.json({ error: 'Trello chưa được cấu hình. Vào Setup để nhập API key.' }, { status: 400 })
  }

  let cards
  try {
    cards = await getCardsByList(cfg, cfg.doneListId)
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 502 })
  }

  // A card is only tied to its order here. Print files and their approval come from Design Studio alone (owner 12/14/2026):
  // a Drive attachment of a card no longer becomes the design of a line.
  let updated = 0

  for (const card of cards) {
    if (!card.attachments?.some(a => a.url.includes('drive.google.com'))) continue

    const customOrdersMatchedByName = await prisma.order.findMany({
      where: {
        orderType: 'CUSTOM',
        trelloCardId: null,
        designReady: false,
      },
      select: {
        id: true,
        shopifyOrderNumber: true,
        lines: { orderBy: { linePosition: 'asc' }, select: { sku: true, productTitle: true, shopifyProductType: true, resolvedSupplierId: true } },
      },
    })
    const matchedCustomOrderIds = customOrdersMatchedByName
      .filter(o => {
        const skuLines = o.lines.filter(l => l.sku && !isNonProductLine(l))
        return skuLines.length > 0 &&
          skuLines.every(l => l.resolvedSupplierId) &&
          cardMatchesOrder(card.name, o.shopifyOrderNumber, skuLines.map(l => l.sku).filter(Boolean) as string[])
      })
      .map(o => o.id)

    const orderResult = await prisma.order.updateMany({
      where: {
        OR: [
          { trelloCardId: card.id, designReady: false },
          ...(matchedCustomOrderIds.length > 0 ? [{ id: { in: matchedCustomOrderIds } }] : []),
        ],
      },
      data: {
        trelloCardId: card.id,
        trelloCardUrl: card.url,
      },
    })
    updated += orderResult.count
  }

  return NextResponse.json({ updated, cardsChecked: cards.length })
}
