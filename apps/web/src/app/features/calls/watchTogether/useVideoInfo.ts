import { useQuery } from '@tanstack/react-query';
import { useAtomValue } from 'jotai';
import { fetchVideoInfo } from './youtube';
import { trackInfo, youtubeConsentAtom } from './watchTogether';

// Reading a video's title means asking YouTube, which sees this person's IP address. Nothing is
// asked until they have agreed to load YouTube content (the same consent the player needs).
export function useVideoInfo(videoId: string) {
  const consent = useAtomValue(youtubeConsentAtom);
  return useQuery({
    queryKey: ['youtubeVideoInfo', videoId],
    queryFn: () => fetchVideoInfo(videoId),
    enabled: !!videoId && consent,
    staleTime: Infinity,
    gcTime: 60 * 60_000,
    retry: 1,
  });
}

export function useTrack(videoId: string) {
  const { data } = useVideoInfo(videoId);
  return data ? trackInfo(data.title, data.author) : null;
}
