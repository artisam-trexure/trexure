-- CreateEnum
CREATE TYPE "StatutoryKind" AS ENUM ('SSS', 'PHILHEALTH', 'PAGIBIG', 'WITHHOLDING_TAX');

-- CreateEnum
CREATE TYPE "RuleShape" AS ENUM ('BRACKET_TABLE', 'PERCENTAGE_BOUNDED', 'PROGRESSIVE');

-- CreateTable
CREATE TABLE "StatutoryRuleSet" (
    "id" TEXT NOT NULL,
    "jurisdiction" TEXT NOT NULL,
    "kind" "StatutoryKind" NOT NULL,
    "shape" "RuleShape" NOT NULL,
    "version" TEXT NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "source" TEXT NOT NULL,
    "rules" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StatutoryRuleSet_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StatutoryRuleSet_jurisdiction_kind_effectiveFrom_effectiveT_idx" ON "StatutoryRuleSet"("jurisdiction", "kind", "effectiveFrom", "effectiveTo");

-- CreateIndex
CREATE UNIQUE INDEX "StatutoryRuleSet_jurisdiction_kind_effectiveFrom_key" ON "StatutoryRuleSet"("jurisdiction", "kind", "effectiveFrom");
