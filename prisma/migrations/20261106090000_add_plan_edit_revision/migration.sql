CREATE TABLE "PlanEditRevision" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "planVersionId" TEXT NOT NULL,
  "revision" INTEGER NOT NULL,
  "schemaVersion" INTEGER NOT NULL DEFAULT 1,
  "operation" TEXT NOT NULL,
  "requestIdentity" TEXT NOT NULL,
  "beforeFingerprint" TEXT NOT NULL,
  "afterFingerprint" TEXT NOT NULL,
  "beforeSnapshot" TEXT NOT NULL,
  "snapshot" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PlanEditRevision_planVersionId_fkey" FOREIGN KEY ("planVersionId") REFERENCES "PlanVersion" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PlanEditRevision_planVersionId_revision_key" ON "PlanEditRevision"("planVersionId", "revision");
ALTER TABLE "EvidenceFact" ADD COLUMN "targetSignature" TEXT;
ALTER TABLE "EvidenceFact" ADD COLUMN "editRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "EvidenceFact" ADD COLUMN "evidenceRevision" INTEGER NOT NULL DEFAULT 0;
DROP INDEX "EvidenceFact_planVersionId_targetType_targetId_field_key";
CREATE UNIQUE INDEX "EvidenceFact_planVersionId_targetType_targetId_field_evidenceRevision_key" ON "EvidenceFact"("planVersionId", "targetType", "targetId", "field", "evidenceRevision");
