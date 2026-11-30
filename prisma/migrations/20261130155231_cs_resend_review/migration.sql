-- AlterTable
ALTER TABLE "CsTicket" ADD COLUMN "autoHandledAt" DATETIME;
ALTER TABLE "CsTicket" ADD COLUMN "overdueClaimedAt" DATETIME;
ALTER TABLE "CsTicket" ADD COLUMN "overdueNotifiedFor" TEXT;

-- CreateTable
CREATE TABLE "CsResendOrder" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sourceOrderId" TEXT NOT NULL,
    "sourceNumber" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "snapshotJson" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "selectedJson" TEXT,
    "reviewedById" TEXT,
    "reviewedAt" DATETIME,
    "shopifyId" TEXT,
    "shopifyNumber" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "CsResendOrder_sourceOrderId_key" ON "CsResendOrder"("sourceOrderId");
