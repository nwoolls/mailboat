import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "./queryClient";
import { readAgainOnline } from "./readAgainOnline";
import { Shell } from "./Shell";

const queryClient = createQueryClient();
readAgainOnline(queryClient);

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <Shell />
    </QueryClientProvider>
  );
}
