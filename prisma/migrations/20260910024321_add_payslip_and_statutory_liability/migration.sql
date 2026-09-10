-- CreateEnum
CREATE TYPE "PayslipLineKind" AS ENUM ('EARNING', 'STATUTORY_EE', 'STATUTORY_ER', 'TAX', 'POST_TAX');

-- CreateEnum
CREATE TYPE "LiabilityStatus" AS ENUM ('ACCRUED', 'REMITTED');

-- CreateTable
CREATE TABLE "Payslip" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "runLineId" TEXT,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "grossPhp" DECIMAL(38,8) NOT NULL,
    "deductionsPhp" DECIMAL(38,8) NOT NULL,
    "netPhp" DECIMAL(38,8) NOT NULL,
    "employerCostPhp" DECIMAL(38,8) NOT NULL,
    "paidAsset" TEXT,
    "paidAmount" DECIMAL(38,8),
    "fxRate" DECIMAL(38,8),
    "fxAsOf" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Payslip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayslipLine" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "payslipId" TEXT NOT NULL,
    "kind" "PayslipLineKind" NOT NULL,
    "label" TEXT NOT NULL,
    "amountPhp" DECIMAL(38,8) NOT NULL,
    "employerAmountPhp" DECIMAL(38,8),
    "ruleSetVersion" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "PayslipLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StatutoryLiability" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "kind" "StatutoryKind" NOT NULL,
    "amountPhp" DECIMAL(38,8) NOT NULL,
    "heldAsset" TEXT NOT NULL,
    "heldAmount" DECIMAL(38,8) NOT NULL,
    "fxRate" DECIMAL(38,8) NOT NULL,
    "fxAsOf" TIMESTAMP(3) NOT NULL,
    "status" "LiabilityStatus" NOT NULL DEFAULT 'ACCRUED',
    "remittedAt" TIMESTAMP(3),
    "settlementSeq" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StatutoryLiability_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Payslip_runLineId_key" ON "Payslip"("runLineId");

-- CreateIndex
CREATE INDEX "Payslip_tenantId_employeeId_periodStart_idx" ON "Payslip"("tenantId", "employeeId", "periodStart");

-- CreateIndex
CREATE INDEX "Payslip_tenantId_periodStart_idx" ON "Payslip"("tenantId", "periodStart");

-- CreateIndex
CREATE INDEX "PayslipLine_tenantId_payslipId_idx" ON "PayslipLine"("tenantId", "payslipId");

-- CreateIndex
CREATE INDEX "PayslipLine_payslipId_idx" ON "PayslipLine"("payslipId");

-- CreateIndex
CREATE INDEX "StatutoryLiability_tenantId_status_idx" ON "StatutoryLiability"("tenantId", "status");

-- CreateIndex
CREATE INDEX "StatutoryLiability_tenantId_period_kind_status_idx" ON "StatutoryLiability"("tenantId", "period", "kind", "status");

-- CreateIndex
CREATE UNIQUE INDEX "StatutoryLiability_tenantId_period_kind_settlementSeq_key" ON "StatutoryLiability"("tenantId", "period", "kind", "settlementSeq");

-- AddForeignKey
ALTER TABLE "PayslipLine" ADD CONSTRAINT "PayslipLine_payslipId_fkey" FOREIGN KEY ("payslipId") REFERENCES "Payslip"("id") ON DELETE CASCADE ON UPDATE CASCADE;
