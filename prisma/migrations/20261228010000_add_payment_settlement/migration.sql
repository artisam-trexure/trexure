-- CreateEnum
CREATE TYPE "SettlementStatus" AS ENUM ('PENDING', 'CONFIRMED', 'FAILED');

-- CreateTable
CREATE TABLE "PaymentSettlement" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "status" "SettlementStatus" NOT NULL DEFAULT 'PENDING',
    "sendAsset" TEXT NOT NULL,
    "receiveAsset" TEXT NOT NULL,
    "amountSent" DECIMAL(38,8) NOT NULL,
    "amountExpected" DECIMAL(38,8) NOT NULL,
    "minReceived" DECIMAL(38,8) NOT NULL,
    "amountReceived" DECIMAL(38,8),
    "maxSlippageBps" INTEGER NOT NULL,
    "path" JSONB NOT NULL,
    "txHash" TEXT,
    "ledger" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentSettlement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PaymentSettlement_paymentId_key" ON "PaymentSettlement"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentSettlement_txHash_key" ON "PaymentSettlement"("txHash");

-- AddForeignKey
ALTER TABLE "PaymentSettlement" ADD CONSTRAINT "PaymentSettlement_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

