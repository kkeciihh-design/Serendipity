// The version picker only needs this metadata. Full historical plans are read
// when selected so a long planning history does not enlarge every page load.
export type PlanVersionSummaryClient = {
  id: string;
  versionNumber: number;
  editRevision?: number;
  isCurrent: boolean;
  createdAt: string;
};
