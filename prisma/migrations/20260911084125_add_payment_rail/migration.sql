-- CreateEnum
CREATE TYPE "PayoutRail" AS ENUM ('TREXURE_POOL', 'SPP');

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "rail" "PayoutRail" NOT NULL DEFAULT 'TREXURE_POOL',
ADD COLUMN     "sppCommitment" TEXT,
ADD COLUMN     "sppDepositTxHash" TEXT;
