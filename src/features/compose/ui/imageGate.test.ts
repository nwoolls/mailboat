import { beforeEach, describe, expect, it, vi } from "vitest";

const editorImages = vi.fn();
vi.mock("../../../platform/tauri/bindings", () => ({
  commands: { editorImages: (...args: unknown[]) => editorImages(...args) },
}));

const { ImageGate } = await import("./imageGate");

const map = { src: "http://img.x.example/map.png", width: null, height: null };
const loads = { policy: "loadedByDefault", sender: null } as const;

/** Lets the gate's queued requests and their answers run. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** One image's node view: re-renders as the gate says, as the editor's does. */
function mount(gate: InstanceType<typeof ImageGate>) {
  const token = {};
  const views: string[] = [];
  const render = () => views.push(gate.view(map, "Trail map", token).kind);
  gate.watch(render, token);
  render();
  return views;
}

describe("ImageGate", () => {
  beforeEach(() => {
    editorImages.mockReset();
  });

  it("shows a remote image once Rust has sorted it and the rule allows it", async () => {
    editorImages.mockResolvedValue([{ kind: "remote", url: "https://img.x.example/map.png" }]);
    const gate = new ImageGate();
    const views = mount(gate);
    gate.setRule(loads);
    await settle();
    expect(views.at(-1)).toBe("show");
    expect(editorImages).toHaveBeenCalledTimes(1);
  });

  it("asks once about an image re-rendered while its answer is on the way", async () => {
    let answer!: (kinds: unknown[]) => void;
    editorImages.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const gate = new ImageGate();
    mount(gate);
    await settle();
    // The rule arrives first: the view renders again, still unsorted.
    gate.setRule(loads);
    await settle();
    answer([{ kind: "remote", url: "https://img.x.example/map.png" }]);
    await settle();
    expect(editorImages).toHaveBeenCalledTimes(1);
  });

  it("keeps an image it couldn't sort as a placeholder, without asking again and again", async () => {
    editorImages.mockImplementation(async () => {
      throw new Error("no answer");
    });
    const gate = new ImageGate();
    const views = mount(gate);
    gate.setRule(loads);
    await settle();
    gate.setRule(loads);
    await settle();
    expect(editorImages).toHaveBeenCalledTimes(1);
    expect(views.at(-1)).toBe("placeholder");
  });

  it("treats an answer that leaves an image out as a failure", async () => {
    editorImages.mockResolvedValue([]);
    const gate = new ImageGate();
    const views = mount(gate);
    gate.setRule(loads);
    await settle();
    gate.setRule(loads);
    await settle();
    expect(editorImages).toHaveBeenCalledTimes(1);
    expect(views.at(-1)).toBe("placeholder");
  });

  it("while the rule is read again, keeps what's shown and shows nothing new under the old rule", async () => {
    editorImages.mockImplementation(async (images: { src: string }[]) =>
      images.map(({ src }) => ({ kind: "remote", url: src.replace("http:", "https:") })),
    );
    const gate = new ImageGate();
    const views = mount(gate);
    gate.setRule(loads);
    await settle();
    expect(views.at(-1)).toBe("show");
    gate.hold();
    // A second image, sorted while the rule is being read again.
    const token = {};
    const other = { src: "http://img.x.example/b.png", width: null, height: null };
    const later: string[] = [];
    gate.watch(() => later.push(gate.view(other, null, token).kind), token);
    later.push(gate.view(other, null, token).kind);
    await settle();
    expect(later.at(-1)).toBe("placeholder");
    expect(views.at(-1)).toBe("show");
    // The new rule blocks: both are hidden.
    gate.setRule({ policy: "blockedInSpam", sender: null });
    expect(views.at(-1)).toBe("placeholder");
    expect(later.at(-1)).toBe("placeholder");
    // Had it still allowed them, the new one would show.
    gate.setRule(loads);
    expect(later.at(-1)).toBe("show");
  });

  it("undoes Show here once a rule about the draft's email arrives", async () => {
    editorImages.mockResolvedValue([{ kind: "remote", url: "https://img.x.example/map.png" }]);
    const gate = new ImageGate();
    const views = mount(gate);
    gate.setRule({ policy: "blockedUntilShown", sender: null });
    await settle();
    expect(views.at(-1)).toBe("placeholder");
    gate.showHere();
    expect(views.at(-1)).toBe("show");
    // The email synced, in Spam: its rule decides now.
    gate.setRule({ policy: "blockedInSpam", sender: null });
    expect(gate.shownHere).toBe(false);
    expect(views.at(-1)).toBe("placeholder");
    // And Show here does nothing under a rule about an email.
    gate.showHere();
    expect(views.at(-1)).toBe("placeholder");
  });
});
