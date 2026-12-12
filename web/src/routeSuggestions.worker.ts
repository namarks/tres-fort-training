import { detectRouteSuggestions } from './detectRouteSuggestions';
import type { RouteEvidence, SavedRoute } from './routeRecordsApi';

self.onmessage = ({ data }: MessageEvent<{ evidence: RouteEvidence[]; saved: SavedRoute[] }>) => {
  self.postMessage(detectRouteSuggestions(data.evidence, data.saved));
};
