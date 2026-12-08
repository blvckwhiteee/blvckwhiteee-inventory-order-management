-- CreateIndex
-- IF NOT EXISTS on purpose: on populated databases the index is built beforehand with
-- `npm run db:migrate:indexes` (CREATE INDEX CONCURRENTLY, no write lock), so this step
-- is a no-op there. On fresh or small databases it simply creates the index (adr/06).
CREATE INDEX IF NOT EXISTS "OrderItem_inventoryId_idx" ON "OrderItem"("inventoryId");
