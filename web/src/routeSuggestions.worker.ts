import { detectRouteSuggestions } from './detectRouteSuggestions';
import { withStreetPreviews } from './segmentStreets';
import type { RouteEvidence, SavedRoute } from './routeRecordsApi';

self.onmessage = ({ data }: MessageEvent<{ evidence: RouteEvidence[]; saved: SavedRoute[] }>) => {
  const items = detectRouteSuggestions(data.evidence, data.saved);
  void withStreetPreviews(items).then(previews => self.postMessage(previews), () => self.postMessage(items));
};
