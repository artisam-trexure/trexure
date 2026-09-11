-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "sppPayoutLockedAt" TIMESTAMP(3),
ADD COLUMN     "sppPayoutState" TEXT,
ADD COLUMN     "sppPayoutTxHash" TEXT;
