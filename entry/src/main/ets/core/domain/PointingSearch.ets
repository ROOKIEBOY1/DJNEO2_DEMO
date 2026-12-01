import { matchingPointingCandidate } from './SpatialPointing';
import { SubjectBox } from './SubjectObservation';

export function newPointingCandidates(initialIds: Set<number>, current: SubjectBox[]): SubjectBox[] {
  return current.filter((candidate: SubjectBox): boolean => !initialIds.has(candidate.id));
}

// Compare two fresh observations taken without another turn in between.
export function stableNewPointingCandidates(initialIds: Set<number>, previous: SubjectBox[],
  current: SubjectBox[]): SubjectBox[] {
  return newPointingCandidates(initialIds, current).filter((candidate: SubjectBox): boolean =>
    matchingPointingCandidate(candidate, previous) !== undefined);
}
