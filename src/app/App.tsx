import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "./queryClient";
import { Shell } from "./Shell";

const queryClient = createQueryClient();

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <Shell />
    </QueryClientProvider>
  );
}
