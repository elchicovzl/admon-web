-- Customers with a WhatsApp username: Meta may hide the phone and send only a business-scoped user id.
-- AlterTable
ALTER TABLE "whatsapp_contacts" ADD COLUMN     "userId" TEXT,
ADD COLUMN     "username" TEXT,
ALTER COLUMN "waId" DROP NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_contacts_userId_key" ON "whatsapp_contacts"("userId");
