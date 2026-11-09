-- Old evidence remains byte-for-byte intact; null means no recorded choice or
-- full-page trace. A new evaluation appends a new EvidenceFact revision.
ALTER TABLE "EvidenceFact" ADD COLUMN "sourceTrace" TEXT;
