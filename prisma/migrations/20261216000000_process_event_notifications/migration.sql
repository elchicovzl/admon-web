-- CreateEnum
CREATE TYPE "ProcessEventType" AS ENUM ('SUBPROCESS_RETURNED');

-- CreateTable
CREATE TABLE "process_event_notifications" (
    "id" TEXT NOT NULL,
    "type" "ProcessEventType" NOT NULL,
    "userId" TEXT NOT NULL,
    "subProcessId" TEXT NOT NULL,
    "actorId" TEXT,
    "reason" TEXT,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "process_event_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "process_event_notifications_userId_readAt_createdAt_idx" ON "process_event_notifications"("userId", "readAt", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "process_event_notifications_subProcessId_idx" ON "process_event_notifications"("subProcessId");

-- AddForeignKey
ALTER TABLE "process_event_notifications" ADD CONSTRAINT "process_event_notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "process_event_notifications" ADD CONSTRAINT "process_event_notifications_subProcessId_fkey" FOREIGN KEY ("subProcessId") REFERENCES "affiliation_subprocesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "process_event_notifications" ADD CONSTRAINT "process_event_notifications_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Row level security (hand-appended; every new public table enables RLS, see schema-rls.test.ts)
ALTER TABLE public.process_event_notifications ENABLE ROW LEVEL SECURITY;
