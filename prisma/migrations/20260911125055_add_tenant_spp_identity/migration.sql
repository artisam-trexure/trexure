-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "sppIdentityId" TEXT;

-- CreateTable
CREATE TABLE "TenantSppIdentity" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "alias" TEXT NOT NULL,
    "publicKey" TEXT NOT NULL,
    "encryptedSecret" BYTEA NOT NULL,
    "secretNonce" BYTEA NOT NULL,
    "onboardedAt" TIMESTAMP(3),
    "registrationTxHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TenantSppIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TenantSppIdentity_tenantId_key" ON "TenantSppIdentity"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "TenantSppIdentity_alias_key" ON "TenantSppIdentity"("alias");

-- CreateIndex
CREATE UNIQUE INDEX "TenantSppIdentity_publicKey_key" ON "TenantSppIdentity"("publicKey");

-- AddForeignKey
ALTER TABLE "TenantSppIdentity" ADD CONSTRAINT "TenantSppIdentity_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_sppIdentityId_fkey" FOREIGN KEY ("sppIdentityId") REFERENCES "TenantSppIdentity"("id") ON DELETE SET NULL ON UPDATE CASCADE;
