-- AI test mode: while on (default), the AI only answers the listed test numbers.
ALTER TABLE "whatsapp_settings" ADD COLUMN "aiTestMode" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "whatsapp_settings" ADD COLUMN "aiTestNumbers" TEXT[] DEFAULT ARRAY[]::TEXT[];
