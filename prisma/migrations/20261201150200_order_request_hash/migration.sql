-- AlterTable: existing orders get an empty fingerprint, new ones always store the real hash
ALTER TABLE "Order" ADD COLUMN "requestHash" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Order" ALTER COLUMN "requestHash" DROP DEFAULT;
