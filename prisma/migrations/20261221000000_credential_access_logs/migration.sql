-- Who revealed a client's portal password, and when (kept after credential/user deletion).
CREATE TABLE "credential_access_logs" (
    "id" TEXT NOT NULL,
    "credentialId" TEXT,
    "clientId" TEXT NOT NULL,
    "administratorName" TEXT NOT NULL,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credential_access_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "credential_access_logs_credentialId_createdAt_idx" ON "credential_access_logs"("credentialId", "createdAt" DESC);
CREATE INDEX "credential_access_logs_clientId_createdAt_idx" ON "credential_access_logs"("clientId", "createdAt" DESC);
CREATE INDEX "credential_access_logs_userId_createdAt_idx" ON "credential_access_logs"("userId", "createdAt" DESC);

ALTER TABLE "credential_access_logs" ADD CONSTRAINT "credential_access_logs_credentialId_fkey" FOREIGN KEY ("credentialId") REFERENCES "client_credentials"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "credential_access_logs" ADD CONSTRAINT "credential_access_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE public.credential_access_logs ENABLE ROW LEVEL SECURITY;
