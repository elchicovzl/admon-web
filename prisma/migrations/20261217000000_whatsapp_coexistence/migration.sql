-- AlterTable
ALTER TABLE "whatsapp_contacts" ADD COLUMN     "phoneBookName" TEXT;

-- AlterTable
ALTER TABLE "whatsapp_settings" ADD COLUMN     "coexistenceBusinessId" TEXT,
ADD COLUMN     "coexistenceOnboardedAt" TIMESTAMP(3),
ADD COLUMN     "coexistenceOnboardedById" TEXT,
ADD COLUMN     "coexistencePhoneNumberId" TEXT,
ADD COLUMN     "coexistenceWabaId" TEXT,
ADD COLUMN     "contactsSyncRequestId" TEXT,
ADD COLUMN     "contactsSyncRequestedAt" TIMESTAMP(3),
ADD COLUMN     "historySyncRequestId" TEXT,
ADD COLUMN     "historySyncRequestedAt" TIMESTAMP(3);
