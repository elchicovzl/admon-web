-- Wrong login-code guesses; the code is invalidated after OTP_MAX_ATTEMPTS (5).
ALTER TABLE "verification_tokens" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0;
