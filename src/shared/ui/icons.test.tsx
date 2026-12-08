import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ForwardIcon, ReplyAllIcon, ReplyIcon } from "./icons";

afterEach(cleanup);

function paths(Icon: typeof ReplyIcon) {
  const { container } = render(<Icon />);
  return [...container.querySelectorAll("path")];
}

describe("reply and forward icons", () => {
  it("draws Forward as Reply turned to face right", () => {
    const reply = paths(ReplyIcon);
    const forward = paths(ForwardIcon);
    expect(forward.map((p) => p.getAttribute("d"))).toEqual(reply.map((p) => p.getAttribute("d")));
    expect(reply.every((p) => !p.hasAttribute("transform"))).toBe(true);
    expect(forward.every((p) => p.getAttribute("transform") === "matrix(-1 0 0 1 24 0)")).toBe(
      true,
    );
  });

  it("gives Reply all one more arrowhead than Reply", () => {
    expect(paths(ReplyAllIcon)).toHaveLength(paths(ReplyIcon).length + 1);
  });
});
