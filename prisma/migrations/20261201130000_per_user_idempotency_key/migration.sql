-- DropIndex
DROP INDEX "Order_idempotencyKey_key";

-- CreateIndex
CREATE UNIQUE INDEX "Order_userId_idempotencyKey_key" ON "Order"("userId", "idempotencyKey");

