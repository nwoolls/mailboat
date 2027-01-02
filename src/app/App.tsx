import { QueryClientProvider } from "@tanstack/react-query";
import { conversationOf, windowLabel } from "../platform/tauri/thisWindow";
import { ConversationWindow } from "./ConversationWindow";
import { createQueryClient } from "./queryClient";
import { readAgainOnline } from "./readAgainOnline";
import { Shell } from "./Shell";

const queryClient = createQueryClient();
readAgainOnline(queryClient);

/** The main window, or a conversation's own, as the window's name says. */
export function App() {
  const conversation = conversationOf(windowLabel());
  return (
    <QueryClientProvider client={queryClient}>
      {conversation === null ? <Shell /> : <ConversationWindow threadId={conversation} />}
    </QueryClientProvider>
  );
}
