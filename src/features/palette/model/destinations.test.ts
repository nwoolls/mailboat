import { expect, it } from "vitest";
import type { Account, Label } from "../../../platform/tauri/bindings";
import { destinations } from "./destinations";

const account = (id: number, email: string): Account => ({
  id,
  email,
  displayName: null,
  avatarUrl: null,
  color: "#000",
  oauthClient: "default",
  missingPermissions: [],
  writingStyle: "",
  moving: false,
  notifications: true,
  notifyAbout: "inbox",
  inAll: true,
  active: true,
});
const label = (id: number, accountId: number, name: string): Label => ({
  id,
  accountId,
  gmailLabelId: `Label_${id}`,
  name,
  kind: "user",
  colorBg: null,
  colorFg: null,
  sidebar: "show",
  onConversations: true,
});

it("lists unified views only with several accounts, then each account's views and labels", () => {
  const one = destinations([account(1, "a@x.example")], [label(5, 1, "Work/Acme")]);
  expect(one[0]).toMatchObject({ title: "Inbox", detail: null });
  expect(one.at(-1)).toMatchObject({ title: "Work/Acme" });

  const two = destinations(
    [account(1, "a@x.example"), account(2, "b@y.example")],
    [label(5, 2, "Bills")],
  );
  expect(two[0]).toMatchObject({ title: "Inbox", detail: "All accounts" });
  expect(two.find((d) => d.title === "Bills")?.detail).toBe("b@y.example");
  expect(new Set(two.map((d) => d.key)).size).toBe(two.length);
});

it("lists To Reply and Waiting only where something is in them", () => {
  const accounts = [account(1, "a@x.example"), account(2, "b@y.example")];
  const named = (nudges: Parameters<typeof destinations>[2]) =>
    destinations(accounts, [], nudges)
      .filter((d) => d.title === "To Reply" || d.title === "Waiting")
      .map((d) => `${d.title}, ${d.detail}`);
  expect(named([])).toEqual([]);
  expect(named([{ accountId: 2, reply: 1, waiting: 0 }])).toEqual([
    "To Reply, All accounts",
    "To Reply, b@y.example",
  ]);
});
