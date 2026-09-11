-- DropForeignKey
ALTER TABLE "Payment" DROP CONSTRAINT "Payment_sppIdentityId_fkey";

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_sppIdentityId_fkey" FOREIGN KEY ("sppIdentityId") REFERENCES "TenantSppIdentity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
