import { QueryClient } from '@tanstack/react-query';

/** The app's one query cache; shared so actions outside React (like mark as read) can refresh it */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 2,
      refetchOnWindowFocus: false,
    },
  },
});
